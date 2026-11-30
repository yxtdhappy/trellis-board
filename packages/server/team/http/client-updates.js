import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { securityHeaders } from '../../http-common.js'
import { ERROR_CODES } from '../errors.js'
import { sendJson } from './common.js'

const PREFIX = '/client-updates/'
const ZIP_NAME_PATTERN = /^[A-Za-z0-9._-]+\.zip$/i
const MAX_MANIFEST_BYTES = 64 * 1024
const DEFAULT_MANIFEST_TIMEOUT_MS = 15_000
const DEFAULT_HEADERS_TIMEOUT_MS = 30_000

function resolveUpdateFileSpec(name) {
  if (name === 'latest.json') {
    return {
      kind: 'manifest',
      contentType: 'application/json; charset=utf-8',
      cacheControl: 'no-store, no-cache, must-revalidate',
      disposition: null,
    }
  }
  if (ZIP_NAME_PATTERN.test(name)) {
    return {
      kind: 'package',
      contentType: 'application/zip',
      cacheControl: 'public, max-age=86400',
      disposition: `attachment; filename="${name}"`,
    }
  }
  return null
}

function isValidSingleSegment(name) {
  if (!name || name.length > 255) return false
  if (name === '.' || name === '..') return false
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return false
  return !/[\u0000-\u001f\u007f]/.test(name)
}

function parseContentLength(raw) {
  if (raw == null || raw === '') return null
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : null
}

function serveLocalFile(request, response, rootDir, fileName, spec) {
  const candidatePath = path.resolve(rootDir, fileName)
  if (!candidatePath.startsWith(`${rootDir}${path.sep}`)) {
    sendJson(response, 403, { error: '更新文件路径越界', code: ERROR_CODES.FORBIDDEN })
    return
  }

  let realRoot
  let realPath
  let stat
  try {
    realRoot = fs.realpathSync(rootDir)
    realPath = fs.realpathSync(candidatePath)
    stat = fs.statSync(realPath)
  } catch {
    sendJson(response, 404, { error: '更新文件不存在', code: ERROR_CODES.NOT_FOUND })
    return
  }

  if (realPath === realRoot || !realPath.startsWith(`${realRoot}${path.sep}`)) {
    sendJson(response, 403, { error: '更新文件路径越界', code: ERROR_CODES.FORBIDDEN })
    return
  }

  if (!stat.isFile()) {
    sendJson(response, 404, { error: '更新文件不存在', code: ERROR_CODES.NOT_FOUND })
    return
  }

  response.writeHead(200, {
    ...securityHeaders(),
    'content-type': spec.contentType,
    'content-length': stat.size,
    'cache-control': spec.cacheControl,
    ...(spec.disposition ? { 'content-disposition': spec.disposition } : {}),
  })

  if (request.method === 'HEAD') {
    response.end()
    return
  }

  fs.createReadStream(realPath)
    .on('error', () => response.destroy())
    .pipe(response)
}

async function readManifestWithLimit(upstream, maxBytes) {
  if (!upstream.body) {
    return Buffer.alloc(0)
  }
  const chunks = []
  let total = 0
  for await (const chunk of upstream.body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > maxBytes) {
      await upstream.body.cancel?.().catch(() => {})
      throw Object.assign(new Error('上游更新清单超过 64 KiB'), { code: 'MANIFEST_TOO_LARGE' })
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks, total)
}

async function serveRemoteFile(
  request,
  response,
  upstreamBaseUrl,
  fileName,
  spec,
  { fetchImpl, manifestTimeoutMs, headersTimeoutMs },
) {
  const upstreamUrl = `${upstreamBaseUrl.replace(/\/+$/, '')}/${encodeURIComponent(fileName)}`
  const controller = new AbortController()
  let timedOut = false
  let clientClosed = false

  const onClose = () => {
    if (!response.writableEnded) {
      clientClosed = true
      controller.abort()
    }
  }
  request.on('aborted', onClose)
  response.on('close', onClose)

  const timeoutMs = spec.kind === 'manifest' ? manifestTimeoutMs : headersTimeoutMs
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const upstream = await fetchImpl(upstreamUrl, {
      method: request.method,
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'TrellisBoard-Server-UpdaterProxy' },
    })

    if (spec.kind === 'package') {
      clearTimeout(timer)
    }

    if (upstream.status === 404) {
      await upstream.body?.cancel?.().catch(() => {})
      if (!response.headersSent) {
        sendJson(response, 404, { error: '更新文件不存在', code: ERROR_CODES.NOT_FOUND })
      }
      return
    }

    if (!upstream.ok) {
      await upstream.body?.cancel?.().catch(() => {})
      if (!response.headersSent) {
        sendJson(response, 502, {
          error: `上游更新源返回 HTTP ${upstream.status}`,
          code: ERROR_CODES.INTERNAL,
        })
      }
      return
    }

    if (spec.kind === 'manifest') {
      if (request.method === 'HEAD') {
        await upstream.body?.cancel?.().catch(() => {})
        const contentLength = parseContentLength(upstream.headers.get('content-length'))
        response.writeHead(200, {
          ...securityHeaders(),
          'content-type': spec.contentType,
          'cache-control': spec.cacheControl,
          ...(contentLength != null ? { 'content-length': contentLength } : {}),
        })
        response.end()
        return
      }

      const payload = await readManifestWithLimit(upstream, MAX_MANIFEST_BYTES)
      if (clientClosed || response.writableEnded) return
      response.writeHead(200, {
        ...securityHeaders(),
        'content-type': spec.contentType,
        'content-length': payload.length,
        'cache-control': spec.cacheControl,
      })
      response.end(payload)
      return
    }

    const contentLength = parseContentLength(upstream.headers.get('content-length'))
    response.writeHead(200, {
      ...securityHeaders(),
      'content-type': spec.contentType,
      'cache-control': spec.cacheControl,
      'content-disposition': spec.disposition,
      ...(contentLength != null ? { 'content-length': contentLength } : {}),
    })

    if (request.method === 'HEAD' || !upstream.body) {
      await upstream.body?.cancel?.().catch(() => {})
      response.end()
      return
    }

    const nodeStream = Readable.fromWeb(upstream.body)
    await new Promise((resolve) => {
      const finish = () => resolve()
      nodeStream.on('error', () => {
        if (!response.destroyed) response.destroy()
        resolve()
      })
      response.on('error', () => {
        nodeStream.destroy()
        resolve()
      })
      response.on('finish', finish)
      response.on('close', finish)
      nodeStream.pipe(response)
    })
  } catch (error) {
    if (clientClosed || response.destroyed) return
    if (response.headersSent) {
      response.destroy()
      return
    }
    if (error?.code === 'MANIFEST_TOO_LARGE') {
      sendJson(response, 502, { error: error.message, code: ERROR_CODES.INTERNAL })
      return
    }
    if (timedOut || error?.name === 'AbortError') {
      sendJson(response, 504, { error: '连接上游更新源超时', code: ERROR_CODES.INTERNAL })
      return
    }
    sendJson(response, 502, { error: '无法连接上游更新源', code: ERROR_CODES.INTERNAL })
  } finally {
    clearTimeout(timer)
    request.off('aborted', onClose)
    response.off('close', onClose)
  }
}

export function createClientUpdatesHandler({
  clientUpdatesDir,
  getUpstreamUrl = () => '',
  fetchImpl = globalThis.fetch,
  manifestTimeoutMs = DEFAULT_MANIFEST_TIMEOUT_MS,
  headersTimeoutMs = DEFAULT_HEADERS_TIMEOUT_MS,
}) {
  const rootDir = path.resolve(clientUpdatesDir)

  return async function serveClientUpdates(request, response, url) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(
        response,
        405,
        { error: '客户端更新资源只支持 GET 或 HEAD', code: ERROR_CODES.INVALID_INPUT },
        { allow: 'GET, HEAD' },
      )
      return
    }

    if (url.pathname === '/client-updates' || url.pathname === '/client-updates/') {
      sendJson(response, 404, { error: '更新文件不存在', code: ERROR_CODES.NOT_FOUND })
      return
    }

    let fileName
    try {
      fileName = decodeURIComponent(url.pathname.slice(PREFIX.length))
    } catch {
      sendJson(response, 400, { error: '更新文件路径编码无效', code: ERROR_CODES.INVALID_INPUT })
      return
    }

    if (!isValidSingleSegment(fileName)) {
      sendJson(response, 400, { error: '更新文件名无效', code: ERROR_CODES.INVALID_INPUT })
      return
    }

    const spec = resolveUpdateFileSpec(fileName)
    if (!spec) {
      sendJson(response, 404, { error: '更新文件不存在', code: ERROR_CODES.NOT_FOUND })
      return
    }

    const upstreamBaseUrl = String(getUpstreamUrl?.() || '').trim()
    if (upstreamBaseUrl) {
      await serveRemoteFile(request, response, upstreamBaseUrl, fileName, spec, {
        fetchImpl,
        manifestTimeoutMs,
        headersTimeoutMs,
      })
      return
    }

    serveLocalFile(request, response, rootDir, fileName, spec)
  }
}
