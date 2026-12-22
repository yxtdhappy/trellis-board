window.AccountsPanel = window.AccountsPanel || {}
window.AccountsPanel.format = {
  timeText(timestamp) {
    if (!Number.isFinite(timestamp)) return '—'
    const diff = Date.now() - timestamp
    if (diff < 60_000) return '刚刚'
    const minutes = Math.round(diff / 60_000)
    if (minutes < 60) return `${minutes} 分钟前`
    const hours = Math.round(minutes / 60)
    if (hours < 24) return `${hours} 小时前`
    return `${Math.round(hours / 24)} 天前`
  },
  accountName(accounts, id) {
    if (!id) return '—'
    const account = accounts.find((item) => item.id === id)
    return account ? account.username : `${id}（缺失）`
  },
}
