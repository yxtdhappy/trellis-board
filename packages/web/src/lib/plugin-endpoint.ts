/**
 * 插件面板的 HTTP 端点计算。
 *
 * 面板里的 `trellis:request` 由宿主页面代发：
 * - 服务端页面（role=server）：走 `/api/plugins/<id>`，由服务端 Cookie 鉴权。
 * - 浏览器客户端（role=client）：走本机插件宿主的 `/local-plugin/s/<secret>/<id>`，
 *   secret 前缀就是宿主的访问凭据；用 `/api/plugins` 会落到服务端并返回 401。
 *
 * 这里只做纯字符串计算，方便单测；读取 `import.meta.env` 由调用方负责。
 */

export type PluginEndpointOptions = {
  pluginId: string
  /** 是否为本机插件宿主模式（浏览器客户端）。 */
  clientMode: boolean
  /** 宿主访问密钥，客户端模式下必填。 */
  secret?: string
  /** `/local-plugin` 前缀，可被 VITE_LOCAL_PLUGIN_BASE 覆盖。 */
  localBase?: string
}

const DEFAULT_LOCAL_BASE = '/local-plugin'

export function pluginHttpBase({
  pluginId,
  clientMode,
  secret = '',
  localBase = DEFAULT_LOCAL_BASE,
}: PluginEndpointOptions): string {
  const id = encodeURIComponent(pluginId)
  const token = String(secret || '').trim()
  if (clientMode && token) {
    return `${localBase.replace(/\/+$/, '')}/s/${token}/${id}`
  }
  return `/api/plugins/${id}`
}

/** 面板事件流（SSE）：桌面自带 eventsSrc，客户端模式走宿主的 `__events` 通道。 */
export function pluginEventsPath({
  pluginId,
  clientMode,
  secret = '',
  localBase = DEFAULT_LOCAL_BASE,
}: PluginEndpointOptions): string {
  const id = encodeURIComponent(pluginId)
  const token = String(secret || '').trim()
  if (clientMode && token) {
    return `${localBase.replace(/\/+$/, '')}/s/${token}/${id}/__events`
  }
  return `/api/events?topics=${encodeURIComponent(pluginId)}`
}
