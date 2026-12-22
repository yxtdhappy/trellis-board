import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT_DIR } from './lib/proc.mjs'

export const DEFAULT_TAURI_CONFIG_PATH = path.join(
  ROOT_DIR,
  'packages',
  'desktop',
  'src-tauri',
  'tauri.conf.json',
)
export const DEFAULT_SOURCE_DIR = path.join(
  ROOT_DIR,
  'packages',
  'desktop',
  'src-tauri',
  'target',
  'release',
  'bundle',
  'portable',
)
export const DEFAULT_OUTPUT_DIR = path.join(ROOT_DIR, 'outputs')

const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/
const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const HASH_BUFFER_BYTES = 64 * 1024

export function stripBom(text) {
  const value = String(text ?? '')
  return value.startsWith('\uFEFF') ? value.slice(1) : value
}

export function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256')
  const buffer = Buffer.allocUnsafe(HASH_BUFFER_BYTES)
  const fd = fs.openSync(filePath, 'r')
  try {
    while (true) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      hash.update(buffer.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}

export function resolveExpectedVersion(tauriConfigPath = DEFAULT_TAURI_CONFIG_PATH) {
  let raw
  try {
    raw = stripBom(fs.readFileSync(tauriConfigPath, 'utf8'))
  } catch (error) {
    throw new Error(`无法读取 Tauri 配置文件 ${tauriConfigPath}：${error.message}`)
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`Tauri 配置文件不是合法 JSON（${tauriConfigPath}）：${error.message}`)
  }

  const version = typeof parsed?.version === 'string' ? parsed.version.trim() : ''
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error(`Tauri 配置中的 version 无效：${parsed?.version}`)
  }
  return version
}

function normalizePathCase(targetPath) {
  return process.platform === 'win32' ? targetPath.toLowerCase() : targetPath
}

function isSameOrAncestorPath(candidateDir, protectedPath) {
  const rel = path.relative(normalizePathCase(candidateDir), normalizePathCase(protectedPath))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

export function assertSafeOutputDir(outputDir, sourceDir) {
  if (typeof outputDir !== 'string' || !outputDir.trim()) {
    throw new Error('输出目录不能为空')
  }
  const resolvedOutput = path.resolve(outputDir.trim())
  if (path.parse(resolvedOutput).root === resolvedOutput) {
    throw new Error(`禁止使用文件系统根目录作为输出目录：${resolvedOutput}`)
  }
  if (isSameOrAncestorPath(resolvedOutput, path.resolve(ROOT_DIR))) {
    throw new Error(`禁止使用仓库根目录或其上级目录作为输出目录：${resolvedOutput}`)
  }
  if (sourceDir !== undefined && sourceDir !== null && String(sourceDir).trim() !== '') {
    const resolvedSource = path.resolve(String(sourceDir).trim())
    if (isSameOrAncestorPath(resolvedOutput, resolvedSource)) {
      throw new Error(`输出目录不能与源产物目录重叠：${resolvedOutput}`)
    }
  }
  return resolvedOutput
}

function ensureRegularFile(filePath, label) {
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    throw new Error(`缺少${label}：${filePath}`)
  }
  if (!stat.isFile()) {
    throw new Error(`${label}不是普通文件：${filePath}`)
  }
  return stat
}

export function cleanClientOutputs({ outputDir = DEFAULT_OUTPUT_DIR } = {}) {
  const resolvedOutput = assertSafeOutputDir(outputDir)
  if (!fs.existsSync(resolvedOutput)) {
    return { outputDir: resolvedOutput, removed: false }
  }
  fs.rmSync(resolvedOutput, { recursive: true, force: true })
  return { outputDir: resolvedOutput, removed: true }
}

export function exportClientOutputs({
  sourceDir = DEFAULT_SOURCE_DIR,
  outputDir = DEFAULT_OUTPUT_DIR,
  tauriConfigPath = DEFAULT_TAURI_CONFIG_PATH,
  expectedVersion,
} = {}) {
  if (typeof sourceDir !== 'string' || !sourceDir.trim()) {
    throw new Error('源产物目录不能为空')
  }
  const resolvedSource = path.resolve(sourceDir.trim())
  const resolvedOutput = assertSafeOutputDir(outputDir, resolvedSource)

  const version =
    expectedVersion === undefined
      ? resolveExpectedVersion(tauriConfigPath)
      : String(expectedVersion).trim()
  if (!SEMVER_PATTERN.test(version)) {
    throw new Error(`目标版本号无效：${version}`)
  }

  const zipName = `TrellisBoard_${version}_x64-portable.zip`
  const shaName = `${zipName}.sha256`
  const manifestName = 'latest.json'

  const srcZip = path.join(resolvedSource, zipName)
  const srcSha = path.join(resolvedSource, shaName)
  const srcLatest = path.join(resolvedSource, manifestName)

  const zipStat = ensureRegularFile(srcZip, '便携 ZIP 包')
  ensureRegularFile(srcSha, 'ZIP SHA-256 文件')
  ensureRegularFile(srcLatest, '更新清单 latest.json')

  if (zipStat.size <= 0) {
    throw new Error(`便携 ZIP 包为空文件：${srcZip}`)
  }

  const actualSize = zipStat.size
  const actualSha256 = computeFileSha256(srcZip)

  const rawLatest = stripBom(fs.readFileSync(srcLatest, 'utf8'))
  let latest
  try {
    latest = JSON.parse(rawLatest)
  } catch (error) {
    throw new Error(`latest.json 不是合法 JSON（${srcLatest}）：${error.message}`)
  }
  if (!latest || typeof latest !== 'object' || Array.isArray(latest)) {
    throw new Error(`latest.json 根节点必须是 JSON 对象：${srcLatest}`)
  }

  if (latest.version !== version) {
    throw new Error(`latest.json 版本（${latest.version}）与配置版本（${version}）不一致`)
  }
  if (latest.file !== zipName) {
    throw new Error(`latest.json file 字段（${latest.file}）与目标包（${zipName}）不一致`)
  }
  if (
    typeof latest.size !== 'number' ||
    !Number.isInteger(latest.size) ||
    latest.size !== actualSize
  ) {
    throw new Error(`latest.json size（${latest.size}）与实际 ZIP 大小（${actualSize}）不一致`)
  }
  const manifestSha = typeof latest.sha256 === 'string' ? latest.sha256.trim().toLowerCase() : ''
  if (!SHA256_PATTERN.test(manifestSha) || manifestSha !== actualSha256) {
    throw new Error(
      `latest.json sha256（${latest.sha256}）与实际 ZIP 哈希（${actualSha256}）不一致`,
    )
  }

  const rawSha = stripBom(fs.readFileSync(srcSha, 'utf8')).trim()
  const shaParts = rawSha ? rawSha.split(/\s+/) : []
  const shaFromFile = shaParts[0] ?? ''
  if (!SHA256_PATTERN.test(shaFromFile) || shaFromFile.toLowerCase() !== actualSha256) {
    throw new Error(`${shaName} 哈希（${shaFromFile}）与实际 ZIP 哈希（${actualSha256}）不一致`)
  }
  if (shaParts.length >= 2 && (shaParts.length !== 2 || shaParts[1] !== zipName)) {
    throw new Error(`${shaName} 中的文件名（${shaParts.slice(1).join(' ')}）与 ${zipName} 不一致`)
  }

  const normalizedLatest = `${rawLatest.replaceAll('\r\n', '\n').trimEnd()}\n`
  const normalizedSha = `${actualSha256}  ${zipName}\n`

  fs.mkdirSync(resolvedOutput, { recursive: true })
  for (const entry of fs.readdirSync(resolvedOutput)) {
    fs.rmSync(path.join(resolvedOutput, entry), { recursive: true, force: true })
  }

  fs.copyFileSync(srcZip, path.join(resolvedOutput, zipName))
  fs.writeFileSync(path.join(resolvedOutput, shaName), normalizedSha, 'utf8')
  fs.writeFileSync(path.join(resolvedOutput, manifestName), normalizedLatest, 'utf8')

  return {
    version,
    outputDir: resolvedOutput,
    files: [zipName, shaName, manifestName],
    sha256: actualSha256,
    size: actualSize,
  }
}

export function parseArgs(argv, env = process.env) {
  const parsed = {
    sourceDir: undefined,
    outputDir: undefined,
    tauriConfigPath: undefined,
    clean: false,
    help: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '-h' || token === '--help') {
      parsed.help = true
      continue
    }
    if (token === '--clean') {
      parsed.clean = true
      continue
    }

    const match = /^--(source-dir|output-dir|tauri-config)(?:=(.*))?$/.exec(token)
    if (!match) {
      throw new Error(`未知参数：${token}（使用 --help 查看用法）`)
    }

    const flag = match[1]
    let value = match[2]
    if (value === undefined) {
      if (index + 1 >= argv.length) {
        throw new Error(`参数 --${flag} 缺少值`)
      }
      index += 1
      value = argv[index]
    }
    if (!String(value).trim()) {
      throw new Error(`参数 --${flag} 不能为空`)
    }

    if (flag === 'source-dir') parsed.sourceDir = path.resolve(ROOT_DIR, value.trim())
    else if (flag === 'output-dir') parsed.outputDir = path.resolve(ROOT_DIR, value.trim())
    else if (flag === 'tauri-config') parsed.tauriConfigPath = path.resolve(ROOT_DIR, value.trim())
  }

  if (!parsed.outputDir) {
    const envOutput = typeof env?.OUTPUTS_DIR === 'string' ? env.OUTPUTS_DIR.trim() : ''
    parsed.outputDir = envOutput ? path.resolve(ROOT_DIR, envOutput) : DEFAULT_OUTPUT_DIR
  }
  if (!parsed.sourceDir) {
    parsed.sourceDir = DEFAULT_SOURCE_DIR
  }
  if (!parsed.tauriConfigPath) {
    parsed.tauriConfigPath = DEFAULT_TAURI_CONFIG_PATH
  }

  return parsed
}

function formatHelpText() {
  return [
    '用法: node scripts/export-client-outputs.mjs [选项]',
    '',
    '校验 Windows 客户端便携包产物并干净导出到 outputs 目录。',
    '',
    '选项:',
    '  --source-dir=<path>     便携构建产物目录（默认 portable bundle 目录）',
    '  --output-dir=<path>     导出目录（默认取 OUTPUTS_DIR 或根目录 outputs/）',
    '  --tauri-config=<path>   tauri.conf.json 路径',
    '  --clean                 清理输出目录后退出',
    '  -h, --help              显示帮助',
  ].join('\n')
}

export function runCli(argv = process.argv.slice(2), env = process.env) {
  const options = parseArgs(argv, env)
  if (options.help) {
    console.log(formatHelpText())
    return { help: true }
  }
  if (options.clean) {
    const cleaned = cleanClientOutputs({ outputDir: options.outputDir })
    console.log(
      cleaned.removed
        ? `[outputs] 已清理 ${cleaned.outputDir}`
        : `[outputs] 无需清理，目录不存在：${cleaned.outputDir}`,
    )
    return cleaned
  }
  const result = exportClientOutputs({
    sourceDir: options.sourceDir,
    outputDir: options.outputDir,
    tauriConfigPath: options.tauriConfigPath,
  })
  console.log(
    `[outputs] 已导出 v${result.version} 至 ${result.outputDir}：${result.files.join(', ')}`,
  )
  return result
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  try {
    runCli()
  } catch (error) {
    console.error(`[outputs] ${error.message}`)
    process.exit(1)
  }
}
