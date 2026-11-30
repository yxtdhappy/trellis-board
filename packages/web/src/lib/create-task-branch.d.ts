export interface ChooseCreateTaskBranchInput {
  taskSpaces?: unknown
  currentBranch?: unknown
  preferredTaskSpaceId?: unknown
}

export type CreateTaskBranchSelection =
  | {
      taskSpaceId: string
      source: 'current-branch'
      currentBranch: string
      currentBranchOnBoard: true
    }
  | {
      taskSpaceId: string
      source: 'preferred' | 'single-branch'
      currentBranch: null
      currentBranchOnBoard: false
    }
  | {
      taskSpaceId: ''
      source: 'manual'
      currentBranch: string | null
      currentBranchOnBoard: boolean
    }

export function chooseCreateTaskBranch(
  input?: ChooseCreateTaskBranchInput,
): CreateTaskBranchSelection
