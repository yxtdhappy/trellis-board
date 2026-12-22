import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  cleanClientOutputs,
  computeFileSha256,
  exportClientOutputs,
  stripBom,
} from '../export-client-outputs.mjs'
import { ROOT_DIR, resolveTauriCommand } from '../lib/proc.mjs'

const SCRIPT_PATH = path.join(ROOT_DIR, 'scripts', 'export-client-outputs.mjs')

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-export-outputs-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function seedPortableFixture(
  rootDir,
  {
    version = '0.5.29',
    zipContent = Buffer.from('PK\x03\x04mock-portable-zip-bytes'),
    latestBom = false,
    latestCrlf = false,
    manifestOverrides = {},
    shaTextOverride,
    omitFiles = [],
  } = {},
) {
  const sourceDir = path.join(rootDir, 'portable')
  const outputDir = path.join(rootDir, 'outputs')
  const tauriConfigPath = path.join(rootDir, 'tauri.conf.json')

  fs.mkdirSync(sourceDir, { recursive: true })
  fs.writeFileSync(tauriConfigPath, JSON.stringify({ version }, null, 2), 'utf8')

  const zipName = `TrellisBoard_${version}_x64-portable.zip`
  const shaName = `${zipName}.sha256`
  const actualSha = sha256Hex(zipContent)

  if (!omitFiles.includes('zip')) {
    fs.writeFileSync(path.join(sourceDir, zipName), zipContent)
  }

  if (!omitFiles.includes('sha')) {
    const shaContent = shaTextOverride ?? `${actualSha}  ${zipName}\n`
    fs.writeFileSync(path.join(sourceDir, shaName), shaContent, 'utf8')
  }

  if (!omitFiles.includes('latest')) {
    const latestPayload = {
      version,
      file: zipName,
      sha256: actualSha,
      size: zipContent.length,
      notes: `Board ${version}`,
      publishedAt: '2026-12-18T00:00:00.0000000Z',
      ...manifestOverrides,
    }
    let latestText = JSON.stringify(latestPayload, null, 2)
    if (latestCrlf) latestText = latestText.replaceAll('\n', '\r\n')
    if (latestBom) latestText = `\uFEFF${latestText}`
    fs.writeFileSync(path.join(sourceDir, 'latest.json'), latestText, 'utf8')
  }

  return {
    sourceDir,
    outputDir,
    tauriConfigPath,
    version,
    zipName,
    shaName,
    actualSha,
    zipContent,
  }
}

test('exportClientOutputs exports exact three update artifacts and cleans stale outputs', () => {
  withTempDir((dir) => {
    const fixture = seedPortableFixture(dir, { version: '0.5.29' })

    fs.mkdirSync(path.join(fixture.outputDir, 'legacy-dir'), { recursive: true })
    fs.writeFileSync(
      path.join(fixture.outputDir, 'TrellisBoard_0.4.0_x64-portable.zip'),
      'stale-zip',
    )
    fs.writeFileSync(
      path.join(fixture.outputDir, 'TrellisBoard_0.4.0_x64-portable.zip.sha256'),
      'stale-sha',
    )
    fs.writeFileSync(path.join(fixture.outputDir, 'trellis-board-client.exe'), 'stale-exe')

    const result = exportClientOutputs({
      sourceDir: fixture.sourceDir,
      outputDir: fixture.outputDir,
      tauriConfigPath: fixture.tauriConfigPath,
    })

    assert.equal(result.version, '0.5.29')
    assert.equal(result.sha256, fixture.actualSha)
    assert.equal(result.size, fixture.zipContent.length)
    assert.deepEqual(
      fs.readdirSync(fixture.outputDir).sort(),
      [fixture.zipName, fixture.shaName, 'latest.json'].sort(),
    )

    const exportedZip = fs.readFileSync(path.join(fixture.outputDir, fixture.zipName))
    assert.deepEqual(exportedZip, fixture.zipContent)
    assert.equal(
      computeFileSha256(path.join(fixture.outputDir, fixture.zipName)),
      fixture.actualSha,
    )

    const exportedSha = fs.readFileSync(path.join(fixture.outputDir, fixture.shaName), 'utf8')
    assert.equal(exportedSha, `${fixture.actualSha}  ${fixture.zipName}\n`)

    const exportedLatest = JSON.parse(
      fs.readFileSync(path.join(fixture.outputDir, 'latest.json'), 'utf8'),
    )
    assert.equal(exportedLatest.version, '0.5.29')
    assert.equal(exportedLatest.file, fixture.zipName)
    assert.equal(exportedLatest.sha256, fixture.actualSha)
    assert.equal(exportedLatest.size, fixture.zipContent.length)
  })
})

test('exportClientOutputs strips UTF-8 BOM and CRLF from latest.json', () => {
  withTempDir((dir) => {
    const fixture = seedPortableFixture(dir, {
      latestBom: true,
      latestCrlf: true,
    })

    exportClientOutputs({
      sourceDir: fixture.sourceDir,
      outputDir: fixture.outputDir,
      tauriConfigPath: fixture.tauriConfigPath,
    })

    const rawBytes = fs.readFileSync(path.join(fixture.outputDir, 'latest.json'))
    assert.notDeepEqual(Array.from(rawBytes.subarray(0, 3)), [0xef, 0xbb, 0xbf])
    assert.equal(rawBytes.includes(13), false)

    const parsed = JSON.parse(rawBytes.toString('utf8'))
    assert.equal(parsed.file, fixture.zipName)
    assert.equal(stripBom('\uFEFFhello'), 'hello')
  })
})

test('exportClientOutputs fails on missing source files without modifying existing outputDir', () => {
  for (const missing of ['latest', 'zip', 'sha']) {
    withTempDir((dir) => {
      const fixture = seedPortableFixture(dir, { omitFiles: [missing] })
      fs.mkdirSync(fixture.outputDir, { recursive: true })
      const sentinelPath = path.join(fixture.outputDir, 'keep.txt')
      fs.writeFileSync(sentinelPath, 'intact', 'utf8')

      assert.throws(() =>
        exportClientOutputs({
          sourceDir: fixture.sourceDir,
          outputDir: fixture.outputDir,
          tauriConfigPath: fixture.tauriConfigPath,
        }),
      )
      assert.equal(fs.readFileSync(sentinelPath, 'utf8'), 'intact')
    })
  }
})

test('exportClientOutputs rejects version, file, size, sha256, and directory mismatches', () => {
  const invalidCases = [
    { name: 'version mismatch', manifestOverrides: { version: '0.5.30' } },
    {
      name: 'file mismatch',
      manifestOverrides: { file: 'TrellisBoard_0.5.29_x64-portable-other.zip' },
    },
    { name: 'size mismatch', manifestOverrides: { size: 999999 } },
    { name: 'manifest sha256 mismatch', manifestOverrides: { sha256: '0'.repeat(64) } },
    {
      name: 'sha file hash mismatch',
      shaTextOverride: `${'f'.repeat(64)}  TrellisBoard_0.5.29_x64-portable.zip\n`,
    },
    {
      name: 'sha file name mismatch',
      shaTextOverride: undefined,
      overrideZipNameInSha: true,
    },
  ]

  for (const testCase of invalidCases) {
    withTempDir((dir) => {
      const fixture = seedPortableFixture(dir, {
        manifestOverrides: testCase.manifestOverrides,
        shaTextOverride: testCase.shaTextOverride,
      })
      if (testCase.overrideZipNameInSha) {
        fs.writeFileSync(
          path.join(fixture.sourceDir, fixture.shaName),
          `${fixture.actualSha}  wrong.zip\n`,
          'utf8',
        )
      }

      assert.throws(
        () =>
          exportClientOutputs({
            sourceDir: fixture.sourceDir,
            outputDir: fixture.outputDir,
            tauriConfigPath: fixture.tauriConfigPath,
          }),
        testCase.name,
      )
      assert.equal(fs.existsSync(fixture.outputDir), false)
    })
  }

  withTempDir((dir) => {
    const fixture = seedPortableFixture(dir)
    assert.throws(() =>
      exportClientOutputs({
        sourceDir: fixture.sourceDir,
        outputDir: fixture.sourceDir,
        tauriConfigPath: fixture.tauriConfigPath,
      }),
    )
    assert.throws(() =>
      exportClientOutputs({
        sourceDir: fixture.sourceDir,
        outputDir: ROOT_DIR,
        tauriConfigPath: fixture.tauriConfigPath,
      }),
    )
  })
})

test('cleanClientOutputs removes existing directory and is idempotent when absent', () => {
  withTempDir((dir) => {
    const outputDir = path.join(dir, 'outputs')
    fs.mkdirSync(outputDir, { recursive: true })
    fs.writeFileSync(path.join(outputDir, 'latest.json'), '{}', 'utf8')

    const first = cleanClientOutputs({ outputDir })
    assert.equal(first.removed, true)
    assert.equal(fs.existsSync(outputDir), false)

    const second = cleanClientOutputs({ outputDir })
    assert.equal(second.removed, false)
  })
})

test('export-client-outputs CLI supports OUTPUTS_DIR, --clean, and non-zero failure exit', () => {
  withTempDir((dir) => {
    const fixture = seedPortableFixture(dir)
    const envOutputDir = path.join(dir, 'custom-outputs')

    const exportRun = spawnSync(
      process.execPath,
      [
        SCRIPT_PATH,
        `--source-dir=${fixture.sourceDir}`,
        `--tauri-config=${fixture.tauriConfigPath}`,
      ],
      {
        cwd: ROOT_DIR,
        env: { ...process.env, OUTPUTS_DIR: envOutputDir },
        encoding: 'utf8',
      },
    )
    assert.equal(exportRun.status, 0, exportRun.stderr)
    assert.deepEqual(
      fs.readdirSync(envOutputDir).sort(),
      [fixture.zipName, fixture.shaName, 'latest.json'].sort(),
    )

    const cleanRun = spawnSync(process.execPath, [SCRIPT_PATH, '--clean'], {
      cwd: ROOT_DIR,
      env: { ...process.env, OUTPUTS_DIR: envOutputDir },
      encoding: 'utf8',
    })
    assert.equal(cleanRun.status, 0, cleanRun.stderr)
    assert.equal(fs.existsSync(envOutputDir), false)

    fs.rmSync(path.join(fixture.sourceDir, 'latest.json'))
    const failRun = spawnSync(
      process.execPath,
      [
        SCRIPT_PATH,
        `--source-dir=${fixture.sourceDir}`,
        `--output-dir=${envOutputDir}`,
        `--tauri-config=${fixture.tauriConfigPath}`,
      ],
      {
        cwd: ROOT_DIR,
        encoding: 'utf8',
      },
    )
    assert.notEqual(failRun.status, 0)
  })
})

test('root Makefile uses LF endings, tab-indented recipes, and defines required targets', () => {
  const makefilePath = path.join(ROOT_DIR, 'Makefile')
  const rawBytes = fs.readFileSync(makefilePath)
  assert.equal(rawBytes.includes(13), false, 'Makefile must use LF line endings')

  const text = rawBytes.toString('utf8')
  const requiredTargets = [
    'all',
    'build',
    'install',
    'desktop-ui',
    'desktop',
    'portable',
    'outputs',
    'test-rust',
    'test',
    'clean',
    'help',
  ]
  for (const target of requiredTargets) {
    assert.match(text, new RegExp(`^${target}:`, 'm'), `Makefile missing target ${target}`)
  }

  let inTarget = false
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) {
      if (!line.trim()) inTarget = false
      continue
    }
    if (/^[A-Za-z0-9_.-]+\s*(?:\?=|:=|=)/.test(line)) {
      inTarget = false
      continue
    }
    if (/^[.A-Za-z0-9_-]+:/.test(line)) {
      inTarget = true
      continue
    }
    if (inTarget) {
      assert.equal(line.startsWith('\t'), true, `Recipe line must start with tab: ${line}`)
    }
  }
})

test('resolveTauriCommand checks tauri, cargo tauri, and npx fallback in order', () => {
  assert.deepEqual(
    resolveTauriCommand({
      platform: 'win32',
      isAvailable: (cmd) => cmd === 'tauri',
    }),
    { command: 'tauri', prefixArgs: [], shell: true },
  )

  assert.deepEqual(
    resolveTauriCommand({
      platform: 'win32',
      isAvailable: (cmd, args) => cmd === 'cargo' && args[0] === 'tauri',
    }),
    { command: 'cargo', prefixArgs: ['tauri'], shell: false },
  )

  assert.deepEqual(
    resolveTauriCommand({
      platform: 'win32',
      isAvailable: (cmd) => cmd === 'npx',
    }),
    { command: 'npx', prefixArgs: ['--yes', '@tauri-apps/cli@2'], shell: true },
  )

  assert.deepEqual(
    resolveTauriCommand({
      platform: 'linux',
      isAvailable: () => false,
    }),
    { command: 'cargo', prefixArgs: ['tauri'], shell: false },
  )
})
