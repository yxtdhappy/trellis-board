import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import {
  decryptSecretValue,
  defaultSecretsKeyFile,
  loadSecretsFile,
} from '@trellis-board/server/plugins/secrets.js'

export function createDesktopSecrets({
  dataDir,
  input = process.stdin,
  output = process.stdout,
  timeoutMs = 4000,
}) {
  const pending = new Map()
  let sequence = 0
  let closed = false
  let queue = Promise.resolve()
  let expected = null
  const lines = createInterface({ input })
  const fail = () => {
    closed = true
    for (const item of pending.values()) item.reject(new Error('桌面凭据通道已关闭'))
    pending.clear()
  }
  lines.on('close', fail)
  input.on('error', fail)
  output.on('error', fail)
  lines.on('line', (line) => {
    let reply
    try {
      reply = JSON.parse(line)
    } catch {
      return
    }
    if (reply.event !== 'secrets-result') return
    const item = pending.get(reply.id)
    if (!item) return
    pending.delete(reply.id)
    if (reply.error) item.reject(new Error('桌面凭据读取或保存失败'))
    else item.resolve(reply.value)
  })
  function request(operation, document) {
    if (closed) return Promise.reject(new Error('桌面凭据通道已关闭'))
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error('桌面凭据操作超时'))
        fail()
      }, timeoutMs)
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: (error) => {
          clearTimeout(timer)
          reject(error)
        },
      })
      output.write(
        `${JSON.stringify({ event: 'secrets', id, operation, document, expected })}\n`,
        (error) => {
          if (error) fail()
        },
      )
    })
  }
  function serial(action) {
    const next = queue.then(action)
    queue = next.catch(() => {})
    return next
  }
  const legacy = path.join(dataDir, 'secrets.json')
  async function read() {
    let document = await request('load')
    expected = document
    if (document === null) {
      const { refs } = loadSecretsFile(legacy)
      document = { version: 1, encoding: 'plain', refs: Object.fromEntries(refs) }
      await request('save', document)
      expected = document
    }
    if (
      document?.version !== 1 ||
      !document.refs ||
      Array.isArray(document.refs) ||
      typeof document.refs !== 'object'
    ) {
      throw new Error('桌面凭据格式无效')
    }
    const refs = new Map()
    for (const [key, value] of Object.entries(document.refs)) {
      if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(key) || typeof value !== 'string' || !value)
        throw new Error('桌面凭据格式无效')
      refs.set(
        key,
        document.encoding === 'plain'
          ? value
          : decryptSecretValue(value, defaultSecretsKeyFile(legacy)),
      )
    }
    // 仅在持久副本已成功读取/创建后清理旧副本。
    if (fs.existsSync(legacy)) fs.unlinkSync(legacy)
    return refs
  }
  return {
    snapshot: () => serial(read),
    set: (key, value) =>
      serial(async () => {
        const refs = await read()
        refs.set(key, value)
        await request('save', { version: 1, encoding: 'plain', refs: Object.fromEntries(refs) })
      }),
    delete: (key) =>
      serial(async () => {
        const refs = await read()
        const deleted = refs.delete(key)
        if (deleted)
          await request('save', { version: 1, encoding: 'plain', refs: Object.fromEntries(refs) })
        return { key, deleted }
      }),
    close: () => {
      lines.close()
      input.off('error', fail)
      output.off('error', fail)
    },
  }
}
