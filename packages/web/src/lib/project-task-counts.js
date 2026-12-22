export function normalizeTaskCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function taskCountView(value, visible) {
  if (!visible) return null
  const count = normalizeTaskCount(value)
  if (count === 0) return null
  return count == null
    ? { label: '—', description: '进行中任务数暂不可用' }
    : { label: String(count), description: `进行中 ${count} 个任务（未归档）` }
}
