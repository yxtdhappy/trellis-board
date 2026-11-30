import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { TRELLIS_AGENT_SKILL_TARGETS } from '@trellis-board/shared/trellis-agent-tools.js'
import { invalidParams } from './protocol.js'

const MANAGED_MARKER = '.witops-managed.json'
const MAX_SKILL_FILES = 64
const MAX_SKILL_FILE_BYTES = 512 * 1024
const MAX_SKILL_TOTAL_BYTES = 2 * 1024 * 1024
const SKILL_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/

function hashText(content) {
  return `sha256:${createHash('sha256').update(content, 'utf8').digest('hex')}`
}

function pathExists(target) {
  try {
    fs.lstatSync(target)
    return true
  } catch {
    return false
  }
}

function normalizeRelativeFile(value) {
  const relative = String(value ?? '')
    .trim()
    .replaceAll('\\', '/')
  const parts = relative.split('/')
  if (
    !relative ||
    relative === MANAGED_MARKER ||
    relative.startsWith('/') ||
    relative.includes('\0') ||
    relative.includes(':') ||
    parts.some((part) => !part || part === '.' || part === '..')
  ) {
    throw invalidParams(`技能文件路径无效: ${relative || '(空)'}`)
  }
  return relative
}

function resolveInside(root, relative) {
  const target = path.resolve(root, ...relative.split('/'))
  const within = path.relative(root, target)
  if (!within || within.startsWith('..') || path.isAbsolute(within)) {
    throw invalidParams(`技能文件路径越界: ${relative}`)
  }
  return target
}

function assertNoSymlink(root, target) {
  const relative = path.relative(root, target)
  let current = root
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    if (!pathExists(current)) continue
    if (fs.lstatSync(current).isSymbolicLink()) {
      throw new Error(`拒绝通过符号链接写入技能文件: ${current}`)
    }
  }
}

function writeAtomic(root, relative, content) {
  const target = resolveInside(root, relative)
  assertNoSymlink(root, target)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(temporary, content, 'utf8')
    fs.renameSync(temporary, target)
  } catch (error) {
    try {
      fs.rmSync(temporary)
    } catch {
      // 临时文件可能尚未创建。
    }
    throw error
  }
}

function normalizeInput(params, state) {
  const skill = String(params?.skill ?? '').trim()
  if (!SKILL_NAME.test(skill)) throw invalidParams('agent-skills/reconcile 缺少合法 skill')
  const pluginId = String(state?.manifest?.id ?? state?.id ?? '').trim()
  const version = String(state?.manifest?.version ?? '').trim()
  if (!pluginId || !version) throw invalidParams('agent-skills/reconcile 缺少插件身份或版本')
  if (!Array.isArray(params?.files) || params.files.length < 1) {
    throw invalidParams('agent-skills/reconcile 缺少 files')
  }
  if (params.files.length > MAX_SKILL_FILES) {
    throw invalidParams(`技能文件不能超过 ${MAX_SKILL_FILES} 个`)
  }
  const files = new Map()
  let totalBytes = 0
  for (const entry of params.files) {
    const relative = normalizeRelativeFile(entry?.path)
    const key = relative.toLowerCase()
    if (files.has(key)) throw invalidParams(`技能文件重复: ${relative}`)
    if (typeof entry?.content !== 'string') {
      throw invalidParams(`技能文件内容必须是字符串: ${relative}`)
    }
    const bytes = Buffer.byteLength(entry.content, 'utf8')
    if (bytes > MAX_SKILL_FILE_BYTES) {
      throw invalidParams(`技能文件过大: ${relative}`)
    }
    totalBytes += bytes
    if (totalBytes > MAX_SKILL_TOTAL_BYTES) throw invalidParams('技能内容总大小超限')
    files.set(relative, { content: entry.content, hash: hashText(entry.content) })
  }
  return { pluginId, version, skill, files }
}

function readMarker(skillDir) {
  const file = path.join(skillDir, MANAGED_MARKER)
  if (!pathExists(file)) return null
  try {
    assertNoSymlink(skillDir, file)
    const marker = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (
      marker?.schemaVersion !== 1 ||
      typeof marker.pluginId !== 'string' ||
      typeof marker.skill !== 'string' ||
      typeof marker.version !== 'string' ||
      !marker.files ||
      typeof marker.files !== 'object' ||
      Array.isArray(marker.files)
    ) {
      return { invalid: true }
    }
    return marker
  } catch {
    return { invalid: true }
  }
}

function markerFilesMatch(skillDir, marker) {
  if (!marker || marker.invalid) return false
  try {
    for (const [relative, expectedHash] of Object.entries(marker.files)) {
      const safeRelative = normalizeRelativeFile(relative)
      const target = resolveInside(skillDir, safeRelative)
      assertNoSymlink(skillDir, target)
      if (!pathExists(target) || hashText(fs.readFileSync(target, 'utf8')) !== expectedHash) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

function sameContent(skillDir, file, desired) {
  const target = resolveInside(skillDir, file)
  try {
    assertNoSymlink(skillDir, target)
    return fs.readFileSync(target, 'utf8') === desired.content
  } catch {
    return false
  }
}

function cancelledError() {
  const error = new Error('Agent skill 同步已取消')
  error.code = 'SKILL_RECONCILE_CANCELLED'
  return error
}

function ensureActive(shouldStop) {
  if (shouldStop?.()) throw cancelledError()
}

function writeManagedSkill(skillDir, input, currentMarker, now, shouldStop) {
  ensureActive(shouldStop)
  fs.mkdirSync(skillDir, { recursive: true })
  const desiredFiles = Object.fromEntries(
    [...input.files.entries()].map(([relative, file]) => [relative, file.hash]),
  )
  for (const [relative, file] of input.files) {
    ensureActive(shouldStop)
    if (!sameContent(skillDir, relative, file)) {
      writeAtomic(skillDir, relative, file.content)
    }
  }
  for (const relative of Object.keys(currentMarker?.files ?? {})) {
    if (desiredFiles[relative]) continue
    ensureActive(shouldStop)
    const target = resolveInside(skillDir, normalizeRelativeFile(relative))
    assertNoSymlink(skillDir, target)
    if (pathExists(target)) fs.rmSync(target)
  }
  ensureActive(shouldStop)
  const marker = {
    schemaVersion: 1,
    pluginId: input.pluginId,
    skill: input.skill,
    version: input.version,
    updatedAt: now(),
    files: desiredFiles,
  }
  writeAtomic(skillDir, MANAGED_MARKER, `${JSON.stringify(marker, null, 2)}\n`)
  return marker
}

function reconcileTarget(projectPath, target, input, now, shouldStop) {
  ensureActive(shouldStop)
  if (!target.presencePaths.some((relative) => pathExists(path.join(projectPath, relative)))) {
    return { status: 'skipped', reason: 'agent-not-detected' }
  }
  const skillDir = resolveInside(projectPath, `${target.root.replaceAll('\\', '/')}/${input.skill}`)
  try {
    assertNoSymlink(projectPath, skillDir)
  } catch {
    return { status: 'conflict', reason: 'symbolic-link' }
  }
  const exists = pathExists(skillDir)
  const marker = exists ? readMarker(skillDir) : null
  if (exists && !marker) {
    return { status: 'conflict', reason: 'unmanaged-skill-directory' }
  }
  if (marker?.invalid) {
    return { status: 'conflict', reason: 'invalid-managed-marker' }
  }
  if (marker && (marker.pluginId !== input.pluginId || marker.skill !== input.skill)) {
    return { status: 'conflict', reason: 'managed-by-another-provider' }
  }
  if (marker && !markerFilesMatch(skillDir, marker)) {
    return { status: 'conflict', reason: 'user-modified' }
  }
  const sameVersion = marker?.version === input.version
  const sameFiles =
    marker &&
    Object.keys(marker.files).length === input.files.size &&
    [...input.files.entries()].every(([relative, file]) => marker.files[relative] === file.hash)
  if (sameVersion && sameFiles) return { status: 'unchanged' }
  writeManagedSkill(skillDir, input, marker, now, shouldStop)
  return { status: marker ? 'updated' : 'installed' }
}

export function createAgentSkillService({
  repositoriesProvider = () => [],
  now = () => new Date().toISOString(),
  logger = console,
} = {}) {
  async function reconcile(params, state, { shouldStop } = {}) {
    const input = normalizeInput(params, state)
    const projects = (repositoriesProvider() ?? []).filter(
      (repository) => repository?.path && pathExists(repository.path),
    )
    const results = []
    let cancelled = false
    for (const project of projects) {
      if (cancelled) break
      for (const target of TRELLIS_AGENT_SKILL_TARGETS) {
        if (cancelled) break
        try {
          results.push({
            repositoryId: project.id ?? null,
            repository: project.path,
            target: target.id,
            root: target.root,
            agents: [...target.agents],
            ...reconcileTarget(project.path, target, input, now, shouldStop),
          })
        } catch (error) {
          if (error?.code === 'SKILL_RECONCILE_CANCELLED') {
            results.push({
              repositoryId: project.id ?? null,
              repository: project.path,
              target: target.id,
              root: target.root,
              agents: [...target.agents],
              status: 'cancelled',
              reason: 'plugin-stopped',
            })
            cancelled = true
            break
          }
          const message = String(error?.message || error).slice(0, 240)
          logger.warn?.('安装 Agent skill 失败', {
            repositoryId: project.id ?? null,
            target: target.id,
            message,
          })
          results.push({
            repositoryId: project.id ?? null,
            repository: project.path,
            target: target.id,
            root: target.root,
            agents: [...target.agents],
            status: 'failed',
            reason: message,
          })
        }
      }
    }
    const summary = results.reduce((counts, result) => {
      counts[result.status] = (counts[result.status] ?? 0) + 1
      return counts
    }, {})
    return {
      skill: input.skill,
      pluginId: input.pluginId,
      version: input.version,
      repositories: projects.length,
      summary,
      results,
      cancelled,
    }
  }

  return { reconcile }
}

export { MANAGED_MARKER }
