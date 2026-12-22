function stopPolling() {
  if (state.pollTimer) clearTimeout(state.pollTimer)
  state.pollTimer = null
}

function schedulePollIfBuilding() {
  stopPolling()
  if (!state.job?.lastBuild?.building) return
  state.pollTimer = setTimeout(async () => {
    if (!state.selected) return
    try {
      state.job = await bridge.get(`/job?name=${encodeURIComponent(state.selected)}`)
      renderJob()
    } catch {
      // 轮询失败不打断界面。
    }
    schedulePollIfBuilding()
  }, 4000)
}
