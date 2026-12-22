import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHarness, startHttpServer } from './plugin-runtime.js'

function manifestPath(pluginDir) {
  return path.join(pluginDir, 'plugin.json')
}

/**
 * 读取插件 manifest。pluginDir 必须是包含 plugin.json 的目录。
 */
export function readPluginManifest(pluginDir) {
  const file = manifestPath(pluginDir)
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`读取插件清单失败: ${file}: ${error.message}`)
  }
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new Error(`插件清单不是合法 JSON: ${file}: ${error.message}`)
  }
}

/**
 * 校验插件清单的基础身份、版本、权限与面板约束。
 * expected 用于追加插件自己的差异化断言。
 */
export function assertPluginManifest(
  manifest,
  { pluginDir, expected = {} } = {},
) {
  assert.ok(manifest && typeof manifest === 'object', '插件清单必须是对象')
  assert.equal(typeof manifest.id, 'string', '插件清单缺少 id')
  if (pluginDir) {
    const dir = path.basename(path.resolve(pluginDir))
    assert.equal(manifest.id, dir, `manifest.id 与目录名不一致: ${manifest.id} != ${dir}`)
  }
  assert.match(manifest.id, /^[a-z][a-z0-9-]{1,31}$/, `插件 id 不合法: ${manifest.id}`)
  assert.equal(manifest.apiVersion, 1, `apiVersion 必须为 1: ${manifest.apiVersion}`)
  assert.match(String(manifest.version ?? ''), /^\d+\.\d+\.\d+/, 'version 必须是以 semver 开头')
  assert.ok(String(manifest.name ?? '').trim(), '插件清单缺少 name')
  assert.ok(String(manifest.description ?? '').trim(), '插件清单缺少 description')
  if (Array.isArray(manifest.panels) && manifest.panels.length > 0) {
    assert.ok(
      Array.isArray(manifest.permissions) && manifest.permissions.includes('panels'),
      '声明 panels 时必须包含 panels 权限',
    )
  }
  for (const permission of expected.permissions ?? []) {
    assert.ok(
      Array.isArray(manifest.permissions) && manifest.permissions.includes(permission),
      `缺少权限: ${permission}`,
    )
  }
  for (const name of expected.provides ?? []) {
    assert.ok(
      Array.isArray(manifest.provides) && manifest.provides.some((item) => item.name === name),
      `缺少 capability: ${name}`,
    )
  }
  for (const name of expected.requires ?? []) {
    assert.ok(
      Array.isArray(manifest.requires) && manifest.requires.some((item) => item.name === name),
      `缺少 requires: ${name}`,
    )
  }
  return manifest
}

/**
 * 校验 capability 及其方法。methods 的值可以是 access 字符串，
 * 也可以是 { access, timeoutMs } 形状的期望对象。
 */
export function assertManifestCapability(manifest, name, methods = {}) {
  const capability = (manifest.provides ?? []).find((item) => item.name === name)
  assert.ok(capability, `未声明 capability: ${name}`)
  assert.ok(String(capability.version ?? '').trim(), `capability ${name} 缺少 version`)
  for (const [method, expected] of Object.entries(methods)) {
    const actual = capability.methods?.[method]
    assert.ok(actual, `capability ${name} 缺少方法: ${method}`)
    if (typeof expected === 'string') {
      assert.equal(actual.access, expected, `capability ${name}.${method} access 不匹配`)
      continue
    }
    for (const [key, value] of Object.entries(expected ?? {})) {
      assert.equal(actual[key], value, `capability ${name}.${method}.${key} 不匹配`)
    }
  }
  return capability
}

/**
 * 启动单插件测试上下文，返回 harness/http/state/plugin/panels 与常用请求方法。
 * 调用方必须在 finally 中 await cleanup()。
 */
export async function startPluginTestContext({
  id,
  module,
  config = {},
  hostVersion = '0.4.24',
  plugins = [],
  ...harnessOptions
} = {}) {
  assert.ok(id, 'startPluginTestContext 需要 id')
  assert.ok(module, 'startPluginTestContext 需要 module')
  const harness = await createHarness({
    ...harnessOptions,
    plugins: [{ id, module, enabled: true, config }, ...plugins],
    hostVersion,
  })
  const http = await startHttpServer(harness.runtime)
  const state = harness.supervisor.plugins.get(id)
  try {
    assert.equal(state?.status, 'running', `${id} 未运行: ${state?.lastError ?? 'unknown'}`)
  } catch (error) {
    await http.close()
    await harness.cleanup()
    throw error
  }

  const getJson = async (route) => {
    const response = await fetch(`${http.baseUrl}${route}`)
    const text = await response.text()
    return {
      status: response.status,
      headers: response.headers,
      body: text ? JSON.parse(text) : null,
    }
  }
  const getText = async (route) => {
    const response = await fetch(`${http.baseUrl}${route}`)
    return {
      status: response.status,
      headers: response.headers,
      body: await response.text(),
    }
  }

  const listed = await getJson('/api/plugins')
  const plugin = listed.body.plugins.find((item) => item.id === id) ?? null
  const panelsResponse = await getJson('/api/panels')
  const panels = (panelsResponse.body.panels ?? []).filter((item) => item.pluginId === id)

  return {
    harness,
    http,
    state,
    manifest: state.manifest,
    plugin,
    panels,
    getJson,
    getText,
    async cleanup() {
      await http.close()
      await harness.cleanup()
    },
  }
}

export async function assertPluginHandshake({ id, module, config = {}, hostVersion = '0.2.0' }) {
  const context = await startPluginTestContext({ id, module, config, hostVersion })
  try {
    assert.equal(context.state.manifest.id, id)
    assert.equal(context.state.manifest.apiVersion, 1)
    assert.match(context.state.manifest.version, /^\d+\.\d+\.\d+/)
    assert.ok(context.plugin, `${id} 不在插件列表`)
    assert.equal(context.plugin.compatible, true)
    assert.equal(context.plugin.status, 'running')
    assert.equal(context.plugin.apiVersion, 1)
    assert.match(context.plugin.version, /^\d+\.\d+\.\d+/)
  } finally {
    await context.cleanup()
  }
}
