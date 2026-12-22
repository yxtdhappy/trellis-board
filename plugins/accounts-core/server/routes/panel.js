import fs from 'node:fs'
import path from 'node:path'
import { respond } from '../http.js'

export function registerPanelRoutes(ctx, baseDir) {
  function asset(name, type) {
    try {
      return {
        status: 200,
        headers: { 'content-type': type },
        body: fs.readFileSync(path.join(baseDir, 'panel', name), 'utf8'),
      }
    } catch {
      return respond(404, { error: `面板资源缺失: ${name}` })
    }
  }

  ctx.http.route('GET', '/panel', () => asset('index.html', 'text/html; charset=utf-8'))
  ctx.http.route('GET', '/panel/app.js', () => asset('app.js', 'text/javascript; charset=utf-8'))
  ctx.http.route('GET', '/panel/app.css', () => asset('app.css', 'text/css; charset=utf-8'))
  ctx.http.route('GET', '/panel/widget/credentials-widget.js', () =>
    asset('widget/credentials-widget.js', 'text/javascript; charset=utf-8'),
  )
  ctx.http.route('GET', '/panel/widget/credentials-widget.css', () =>
    asset('widget/credentials-widget.css', 'text/css; charset=utf-8'),
  )

  for (const name of [
    'core/dom.js',
    'core/format.js',
    'core/store.js',
    'core/bridge-api.js',
    'dialogs/account.js',
    'dialogs/system.js',
    'views/accounts.js',
    'views/systems.js',
  ]) {
    ctx.http.route('GET', `/panel/${name}`, () =>
      asset(name, 'text/javascript; charset=utf-8'),
    )
  }
}
