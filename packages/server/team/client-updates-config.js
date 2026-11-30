import { withTransaction } from '../database-transaction.js'
import { appendAuditEvent } from './audit.js'
import { ERROR_CODES, teamError } from './errors.js'

const MAX_MANIFEST_BYTES = 64 * 1024
const DEFAULT_TEST_TIMEOUT_MS = 10_000
const ZIP_NAME_PATTERN = /^[A-Za-z0-9._-]+\.zip$/i
const VERSION_PATTERN = /^[vV]?\d+\.\d+\.\d+$/
const SHA256_PATTERN = /^[0-9a-fA-F]{64}$/

export function normalizeClientUpdatesUrl(raw) {
  if (raw == null) return ''
  if (typeof raw !== 'string') {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, '在线更新源地址必须是字符串')
  }
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, '在线更新源地址不能包含控制字符')
  }

  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, '在线更新源地址不是合法的 URL')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, '在线更新源地址只支持 http:// 或 https://')
  }
  if (parsed.username || parsed.password) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, '在线更新源地址不允许包含账号或密码')
  }
  if (parsed.search || parsed.hash) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, '在线更新源地址不允许包含查询参数或锚点')
  }

  const afterScheme = trimmed.slice(`${parsed.protocol}//`.length)
  const firstSlash = afterScheme.indexOf('/')
  const rawPath = firstSlash === -1 ? '' : afterScheme.slice(firstSlash)
  if (rawPath.includes('\\') || rawPath.includes('//')) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, '在线更新源路径包含非法斜杠')
  }
  const rawSegments = rawPath.replace(/\/+$/, '').split('/').filter(Boolean)
  if (rawSegments.some((segment) => segment === '.' || segment === '..')) {
    throw teamError(400, ERROR_CODES.INVALID_INPUT, '在线更新源路径不允许包含 . 或 ..')
  }

  const normalizedPath = rawSegments.length > 0 ? `/${rawSegments.join('/')}` : ''
  return `${parsed.origin}${normalizedPath}`
}

async function readLimitedBytes(response, maxBytes) {
  if (!response.body) {
    return Buffer.alloc(0)
  }
  const chunks = []
  let total = 0
  for await (const chunk of response.body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > maxBytes) {
      throw new Error('更新清单超过 64 KiB')
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks, total)
}

function validateManifestPayload(buffer) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '')
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, error: 'latest.json 不是合法的 JSON' }
  }
  if (!data || typeof data !== 'object') {
    return { ok: false, error: 'latest.json 内容格式无效' }
  }
  const version = typeof data.version === 'string' ? data.version.trim() : ''
  const file = typeof data.file === 'string' ? data.file.trim() : ''
  const sha256 = typeof data.sha256 === 'string' ? data.sha256.trim() : ''
  const size = Number(data.size)
  if (!VERSION_PATTERN.test(version)) {
    return { ok: false, error: 'latest.json 中的 version 格式无效（需为 x.y.z）' }
  }
  if (!ZIP_NAME_PATTERN.test(file) || file.includes('/') || file.includes('\\')) {
    return { ok: false, error: 'latest.json 中的 file 必须是单层 .zip 文件名' }
  }
  if (!SHA256_PATTERN.test(sha256)) {
    return { ok: false, error: 'latest.json 中的 sha256 格式无效' }
  }
  if (!Number.isInteger(size) || size <= 0) {
    return { ok: false, error: 'latest.json 中的 size 必须是正整数' }
  }
  return { ok: true, version, file }
}

export function createClientUpdatesConfigService({
  db,
  clientUpdatesDir,
  fetchImpl = globalThis.fetch,
  testTimeoutMs = DEFAULT_TEST_TIMEOUT_MS,
}) {
  function readRow() {
    return db
      .prepare(`
        SELECT
          cfg.upstream_url,
          cfg.updated_by_user_id,
          cfg.updated_at,
          u.username AS updated_by_username,
          u.display_name AS updated_by_display_name
        FROM system_client_updates_config cfg
        LEFT JOIN user_account u ON u.id = cfg.updated_by_user_id
        WHERE cfg.id = 1
      `)
      .get()
  }

  function getUpstreamUrl() {
    const row = db
      .prepare('SELECT upstream_url FROM system_client_updates_config WHERE id = 1')
      .get()
    return String(row?.upstream_url || '').trim()
  }

  function getConfig() {
    const row = readRow()
    const upstreamUrl = String(row?.upstream_url || '').trim()
    return {
      mode: upstreamUrl ? 'remote' : 'local',
      upstreamUrl,
      localDir: clientUpdatesDir,
      updatedAt: row?.updated_at || null,
      updatedBy: row?.updated_by_user_id
        ? {
            id: row.updated_by_user_id,
            username: row.updated_by_username || '',
            displayName: row.updated_by_display_name || row.updated_by_username || '',
          }
        : null,
    }
  }

  function updateConfig(actor, input = {}) {
    if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'upstreamUrl')) {
      throw teamError(400, ERROR_CODES.INVALID_INPUT, '缺少 upstreamUrl 字段')
    }
    const upstreamUrl = normalizeClientUpdatesUrl(input.upstreamUrl)
    const timestamp = new Date().toISOString()
    const mode = upstreamUrl ? 'remote' : 'local'
    withTransaction(db, () => {
      db.prepare(`
        INSERT INTO system_client_updates_config(id, upstream_url, updated_by_user_id, updated_at)
        VALUES (1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          upstream_url = excluded.upstream_url,
          updated_by_user_id = excluded.updated_by_user_id,
          updated_at = excluded.updated_at
      `).run(upstreamUrl, actor.userId, timestamp)
      appendAuditEvent(db, {
        actorUserId: actor.userId,
        action: 'client_updates_config_updated',
        targetType: 'client_updates_config',
        targetId: '1',
        detail: { mode, upstreamUrl },
      })
    })
    return getConfig()
  }

  async function testConnection(input = {}) {
    const rawTarget =
      input && typeof input === 'object' && Object.hasOwn(input, 'upstreamUrl')
        ? input.upstreamUrl
        : getUpstreamUrl()
    const upstreamUrl = normalizeClientUpdatesUrl(rawTarget)
    if (!upstreamUrl) {
      throw teamError(400, ERROR_CODES.INVALID_INPUT, '请先填写在线更新源地址后再测试连接')
    }

    const manifestUrl = `${upstreamUrl}/latest.json`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), testTimeoutMs)
    try {
      const response = await fetchImpl(manifestUrl, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'follow',
        headers: { 'user-agent': 'TrellisBoard-Server-UpdaterProxy' },
      })
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {})
        return {
          ok: false,
          upstreamUrl,
          manifestUrl,
          status: response.status,
          version: null,
          file: null,
          error:
            response.status === 404
              ? '已连通在线源，但未找到 latest.json（404），请确认已上传发版清单'
              : `在线源返回 HTTP ${response.status}`,
        }
      }
      const payload = await readLimitedBytes(response, MAX_MANIFEST_BYTES)
      const check = validateManifestPayload(payload)
      if (!check.ok) {
        return {
          ok: false,
          upstreamUrl,
          manifestUrl,
          status: response.status,
          version: null,
          file: null,
          error: check.error,
        }
      }
      return {
        ok: true,
        upstreamUrl,
        manifestUrl,
        status: response.status,
        version: check.version,
        file: check.file,
        error: null,
      }
    } catch (error) {
      const isTimeout = error?.name === 'AbortError'
      return {
        ok: false,
        upstreamUrl,
        manifestUrl,
        status: null,
        version: null,
        file: null,
        error: isTimeout
          ? '连接在线更新源超时'
          : error instanceof Error
            ? `连接失败：${error.message}`
            : '连接在线更新源失败',
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    getConfig,
    getUpstreamUrl,
    updateConfig,
    testConnection,
  }
}
