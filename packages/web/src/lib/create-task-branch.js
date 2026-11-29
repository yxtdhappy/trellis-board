function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeTaskSpaces(values) {
  const seen = new Set()
  const spaces = []
  for (const value of Array.isArray(values) ? values : []) {
    const id = text(value?.id)
    const branchName = text(value?.branchName)
    if (!id || !branchName || seen.has(id)) continue
    seen.add(id)
    spaces.push({ id, branchName })
  }
  return spaces
}

export function chooseCreateTaskBranch({ taskSpaces, currentBranch, preferredTaskSpaceId } = {}) {
  const spaces = normalizeTaskSpaces(taskSpaces)
  const branch = text(currentBranch)
  if (branch) {
    const matches = spaces.filter((taskSpace) => taskSpace.branchName === branch)
    if (matches.length === 1) {
      return {
        taskSpaceId: matches[0].id,
        source: 'current-branch',
        currentBranch: branch,
        currentBranchOnBoard: true,
      }
    }
    return {
      taskSpaceId: '',
      source: 'manual',
      currentBranch: branch,
      currentBranchOnBoard: matches.length > 1,
    }
  }

  const preferredId = text(preferredTaskSpaceId)
  const preferred = spaces.find((taskSpace) => taskSpace.id === preferredId)
  if (preferred) {
    return {
      taskSpaceId: preferred.id,
      source: 'preferred',
      currentBranch: null,
      currentBranchOnBoard: false,
    }
  }
  if (spaces.length === 1) {
    return {
      taskSpaceId: spaces[0].id,
      source: 'single-branch',
      currentBranch: null,
      currentBranchOnBoard: false,
    }
  }
  return {
    taskSpaceId: '',
    source: 'manual',
    currentBranch: null,
    currentBranchOnBoard: false,
  }
}
