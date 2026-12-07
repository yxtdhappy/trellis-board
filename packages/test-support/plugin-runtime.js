import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { openDatabase } from '@trellis-board/server/database.js'
import { createPluginStore } from '@trellis-board/server/plugins/store.js'
import { createTaskService } from '@trellis-board/server/plugins/task-service.js'
import { createPluginRuntime } from '@trellis-board/server/plugins/runtime.js'
import { createActorContext } from '@trellis-board/server/plugins/actor-context.js'

export const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export function makeWorkspace({ withRepository = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trellis-plugin-'))
  const dataDir = path.join(root, 'data')
  const pluginsDir = path.join(root, 'plugins')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(pluginsDir, { recursive: true })
  const repositoryPath = path.join(root, 'repo')
  const repositories = []
  if (withRepository) {
    fs.mkdirSync(path.join(repositoryPath, '.trellis', 'tasks'), { recursive: true })
    fs.mkdirSync(path.join(repositoryPath, '.trellis', 'workspace', 'alice'), { recursive: true })
    fs.mkdirSync(path.join(repositoryPath, '.trellis', 'scripts'), { recursive: true })
    fs.writeFileSync(
      path.join(repositoryPath, '.trellis', 'scripts', 'task.py'),
      "import sys\nprint('fake task.py')\n",
    )
    repositories.push({ id: 'repo', name: 'Repo', path: repositoryPath })
  }
  return {
    root,
    dataDir,
    pluginsDir,
    repositoryPath,
    repositories,
    databaseFile: path.join(dataDir, 'board.sqlite'),
    configFile: path.join(pluginsDir, 'plugins.json'),
    secretsFile: path.join(pluginsDir, 'plugins.secrets.json'),
    logsDir: path.join(pluginsDir, 'logs'),
    legacyFiles: {
      repositoriesFile: path.join(dataDir, 'repos.json'),
      metadataFile: path.join(dataDir, 'task-metadata.json'),
      scanCacheFile: path.join(dataDir, 'scan-cache.json'),
      stateFile: path.join(dataDir, 'board-state.json'),
    },
  }
}

export function openPluginDatabase(workspace) {
  return openDatabase({
    databaseFile: workspace.databaseFile,
    legacyFiles: workspace.legacyFiles,
    fallbackRepositories: [],
    logger: { warn() {} },
    legacyJsonImport: false,
  })
}

export function writePluginConfig(workspace, plugins) {
  fs.mkdirSync(workspace.pluginsDir, { recursive: true })
  fs.writeFileSync(workspace.configFile, JSON.stringify({ plugins }, null, 2))
}

export function fixtureModule(name) {
  return `./packages/test-support/fixtures/plugins/${name}/index.js`
}

/** 测试用本机宿主上下文：默认注入一个有效 WitOps token，可显式置空。 */
export function createHostTestContext({ token = 'fixture-token', account = 'alice' } = {}) {
  let credential = token
    ? {
        token,
        account,
        witopsUserId: 900,
        expiresAt: Date.now() + 60 * 60 * 1000,
      }
    : null
  const actorContext = createActorContext({ db: null })
  const localActor = {
    userId: null,
    user: { displayName: '测试用户' },
    systemAdmin: true,
    teams: [],
    projects: [],
    activeTeamId: null,
  }
  return {
    actorContext,
    localActor,
    sessionResolver: () => credential,
    setCredential(value) {
      credential = value
    },
  }
}

export async function createHarness({
  plugins = [],
  hostVersion = '0.1.0',
  env = {},
  restartDelaysMs,
  autoDisableLimit,
  healthIntervalMs = 0,
  timeoutOverrides,
  withRepository = false,
  repositories = null,
  secrets = null,
  userProvider = null,
  actorContext = null,
  localActor = null,
  sessionResolver = null,
  start = true,
} = {}) {
  const workspace = makeWorkspace({ withRepository: repositories ? false : withRepository })
  if (repositories) workspace.repositories = repositories
  writePluginConfig(workspace, plugins)
  if (secrets) {
    const secretsFile = workspace.secretsFile
    fs.mkdirSync(workspace.pluginsDir, { recursive: true })
    fs.writeFileSync(secretsFile, JSON.stringify(secrets, null, 2), { mode: 0o600 })
    if (process.platform !== 'win32') fs.chmodSync(secretsFile, 0o600)
  }
  const db = openPluginDatabase(workspace)
  const store = createPluginStore({ db })
  const tasks = createTaskService({
    repositories: workspace.repositories,
    db,
    boardProvider: () => null,
  })
  const runtime = createPluginRuntime({
    db,
    appDir,
    dataDir: workspace.dataDir,
    pluginsDir: workspace.pluginsDir,
    hostVersion,
    repositories: workspace.repositories,
    boardProvider: () => null,
    store,
    tasks,
    configFile: workspace.configFile,
    env,
    logger: { error() {}, warn() {}, log() {} },
    restartDelaysMs,
    autoDisableLimit,
    healthIntervalMs,
    timeoutOverrides,
    userProvider,
    actorContext,
    localActor,
    sessionResolver,
  })
  await runtime.load()
  if (start) await runtime.start()
  return {
    workspace,
    db,
    store,
    tasks,
    runtime,
    supervisor: runtime.supervisor,
    async cleanup() {
      await runtime.stop().catch(() => {})
      actorContext?.stop?.()
      try {
        db.close()
      } catch {
        // 可能已关闭。
      }
      fs.rmSync(workspace.root, { recursive: true, force: true })
    },
  }
}

export function startHttpServer(runtime) {
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (url.pathname.startsWith('/api/plugins')) {
      const handled = await runtime.handleHttp({
        request,
        response,
        url,
        sendJson: (target, status, payload) => {
          target.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
          target.end(JSON.stringify(payload))
        },
      })
      if (handled) return
    }
    const handled = await runtime.handleHttp({
      request,
      response,
      url,
      sendJson: (target, status, payload) => {
        target.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
        target.end(JSON.stringify(payload))
      },
    })
    if (!handled) {
      response.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: 'not found' }))
    }
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        server,
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })
}

export async function waitFor(predicate, { timeoutMs = 3000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return false
}
