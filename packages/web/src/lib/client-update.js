export const EMPTY_CLIENT_UPDATE = Object.freeze({
  available: false,
  latestVersion: null,
})

function trimText(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed || null
}

export function readClientUpdateIndicator(value) {
  if (!value || typeof value !== 'object') return null
  const enabled = value.enabled === true
  const updateAvailable = value.updateAvailable === true
  if (!enabled || !updateAvailable) {
    return { available: false, latestVersion: null }
  }
  const latest = value.latest && typeof value.latest === 'object' ? value.latest : null
  return {
    available: true,
    latestVersion: trimText(latest?.version),
  }
}

export function clientVersionUpdateLabel({ version, updateAvailable, latestVersion }) {
  const nextVersion = trimText(latestVersion)
  if (updateAvailable) {
    const detail = nextVersion ? `发现新版本 v${nextVersion}` : '发现新版本'
    return {
      ariaLabel: `客户端版本 v${version}，${detail}，点击更新`,
      tooltip: `${detail}，点击更新`,
    }
  }
  return {
    ariaLabel: `客户端版本 v${version}，检查更新`,
    tooltip: '检查客户端更新',
  }
}
