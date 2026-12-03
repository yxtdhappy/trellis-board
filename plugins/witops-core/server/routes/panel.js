export function registerPanelRoutes(ctx, { asset, teamMode }) {
  ctx.http.route('GET', '/panel', () =>
    asset(teamMode ? 'team.html' : 'index.html', 'text/html; charset=utf-8'),
  )
  // 面板资源白名单：新增文件必须登记，asset() 只读 panel/ 目录内的固定文件名。
  const panelAssets = {
    'app.js': 'text/javascript; charset=utf-8',
    'app.css': 'text/css; charset=utf-8',
    'views/detail.js': 'text/javascript; charset=utf-8',
    'detail.css': 'text/css; charset=utf-8',
    'sanitize-html.js': 'text/javascript; charset=utf-8',
    'link-badge.js': 'text/javascript; charset=utf-8',
    'core/state.js': 'text/javascript; charset=utf-8',
    'core/helpers.js': 'text/javascript; charset=utf-8',
    'core/events.js': 'text/javascript; charset=utf-8',
    'views/board.js': 'text/javascript; charset=utf-8',
    'views/projects.js': 'text/javascript; charset=utf-8',
    'views/dispatch.js': 'text/javascript; charset=utf-8',
    'dialogs/preview.js': 'text/javascript; charset=utf-8',
    'dialogs/link.js': 'text/javascript; charset=utf-8',
  }
  if (teamMode) panelAssets['views/team.js'] = 'text/javascript; charset=utf-8'
  for (const [name, type] of Object.entries(panelAssets)) {
    ctx.http.route('GET', `/panel/${name}`, () => asset(name, type))
  }
}
