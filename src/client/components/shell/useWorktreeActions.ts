// The navigator's worktree and branch-browser flows, moved out of App
// unchanged (team-workspace-redesign 1.3): seeded change worktrees (§7.2),
// the repository branch browser (§8.1), its create-worktree form (§8.2), and
// the task pickers' create-worktree link (task-assignment D8).
import { useCallback, useMemo, useState, type MutableRefObject } from 'react'
import type { SendClientMessage } from '@shared/types'
import type { WorkspaceBranch, WorkspaceSnapshot } from '@shared/workspace'

export function useWorktreeActions(input: {
  sendMessage: SendClientMessage
  workspaceSnapshot: WorkspaceSnapshot | null
  pendingWorktreeLaunchRef: MutableRefObject<{ repositoryId: string; branch: string } | null>
  pendingChangeLaunchRef: MutableRefObject<{ repositoryId: string; change: string } | null>
}) {
  const { sendMessage, workspaceSnapshot, pendingWorktreeLaunchRef, pendingChangeLaunchRef } = input
  const [branchBrowserRepositoryId, setBranchBrowserRepositoryId] = useState<string | null>(null)
  const [createWorktreeBranch, setCreateWorktreeBranch] = useState<WorkspaceBranch | null>(null)
  // Repository whose branches the branch browser is showing, when open.
  const branchBrowserRepository = useMemo(
    () =>
      branchBrowserRepositoryId === null
        ? null
        : workspaceSnapshot?.repositories.find(
            (repository) => repository.id === branchBrowserRepositoryId
          ) ?? null,
    [branchBrowserRepositoryId, workspaceSnapshot]
  )
  // Seeded creation from a worktree-less change section (§7.2): the server
  // creates `.worktrees/<change>`, and the result routing below opens the
  // prefilled session form (with auto-start offered) on success.
  const handleCreateChangeWorktree = useCallback(
    (repositoryId: string, change: string) => {
      pendingChangeLaunchRef.current = { repositoryId, change }
      sendMessage({ type: 'create-change-worktree', repositoryId, change })
    },
    [sendMessage, pendingChangeLaunchRef]
  )
  // Repository branch browser entry from a worktree header (§8.1).
  const handleBrowseBranches = useCallback((repositoryId: string) => {
    setBranchBrowserRepositoryId(repositoryId)
    setCreateWorktreeBranch(null)
  }, [])
  // The task pickers' create-worktree link (task-assignment D8): opens the
  // same branch-browser flow for the repository containing the project path;
  // the pickers refresh their lists when they regain focus on return.
  const handleBrowseBranchesForPath = useCallback((projectPath: string) => {
    const repository = workspaceSnapshot?.repositories.find(row =>
      row.worktrees.some(worktree => projectPath === worktree.path || projectPath.startsWith(`${worktree.path}/`)))
    if (repository) handleBrowseBranches(repository.id)
  }, [workspaceSnapshot, handleBrowseBranches])
  const handleCloseBranchBrowser = useCallback(() => {
    setBranchBrowserRepositoryId(null)
    setCreateWorktreeBranch(null)
  }, [])
  // Create-worktree form (§8.2): branch chosen in the browser.
  const handleCreateWorktreeFromBranch = useCallback((branch: WorkspaceBranch) => {
    setCreateWorktreeBranch(branch)
  }, [])
  const handleCancelCreateWorktree = useCallback(() => {
    setCreateWorktreeBranch(null)
  }, [])
  const handleConfirmCreateWorktree = useCallback(
    (destination: string, launchSession: boolean) => {
      const branch = createWorktreeBranch
      const repositoryId = branchBrowserRepositoryId
      setBranchBrowserRepositoryId(null)
      setCreateWorktreeBranch(null)
      if (!branch || repositoryId === null) return
      if (launchSession) {
        pendingWorktreeLaunchRef.current = {
          repositoryId,
          branch: branch.name,
        }
      }
      sendMessage({
        type: 'create-worktree',
        repositoryId,
        branch: branch.name,
        destination,
        ...(launchSession ? { launchSession: true } : {}),
      })
    },
    [createWorktreeBranch, branchBrowserRepositoryId, sendMessage, pendingWorktreeLaunchRef]
  )
  return {
    branchBrowserRepository, createWorktreeBranch, handleCreateChangeWorktree, handleBrowseBranches,
    handleBrowseBranchesForPath, handleCloseBranchBrowser, handleCreateWorktreeFromBranch,
    handleCancelCreateWorktree, handleConfirmCreateWorktree,
  }
}
