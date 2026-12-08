// Retain successful Git status flags outside a warm refresh's checkout scope.
import { constants, type BigIntStats } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { deepestPathMatch } from '../../shared/workspace'
import { ConcurrencyPool } from '../workspace/openspecPool'
import type { GitWorktreeInfo } from './worktreeList'
import { probeWorktreeDirty } from './worktreeStatus'

interface WorktreeObservation {
  identity: string | null
  dirty: boolean | null
}

export interface WorktreeStatusState {
  listing: string
  worktrees: Map<string, WorktreeObservation>
}

export interface WorktreeStatusRefresh {
  /** Null selects all worktrees. */
  selected: ReadonlySet<string> | null
  previous: WorktreeStatusState | undefined
  current?: WorktreeStatusState
}

const MAX_GITFILE_BYTES = 4096
const statusPool = new ConcurrencyPool(4)

function inode(stats: BigIntStats): string {
  return `${stats.dev}:${stats.ino}`
}

async function readGitfile(file: string): Promise<{ name: string; identity: string } | null> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stats = await handle.stat({ bigint: true })
    if (!stats.isFile() || stats.size > MAX_GITFILE_BYTES) return null
    const bytes = Buffer.alloc(MAX_GITFILE_BYTES + 1)
    const { bytesRead } = await handle.read(bytes)
    if (bytesRead !== Number(stats.size)) return null
    const contents = bytes.toString('utf8', 0, bytesRead)
    if (contents.includes('\0')) return null
    const name = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(contents)?.[1]
    return name ? { name, identity: `${inode(stats)}:${stats.ctimeNs}` } : null
  } finally {
    await handle.close()
  }
}

async function checkoutIdentity(commonDir: string, worktree: GitWorktreeInfo): Promise<string | null> {
  if (worktree.prunable) return null
  try {
    const root = await fs.lstat(worktree.path, { bigint: true })
    if (!root.isDirectory()) return null
    const marker = path.join(worktree.path, '.git')
    if (worktree.isMain) {
      const entry = await fs.lstat(marker, { bigint: true })
      return marker === commonDir && entry.isDirectory() ? JSON.stringify([inode(root), inode(entry)]) : null
    }
    const gitfile = await readGitfile(marker)
    if (!gitfile) return null
    const gitDir = await fs.realpath(path.resolve(worktree.path, gitfile.name))
    if (!deepestPathMatch(gitDir, [path.join(commonDir, 'worktrees')])) return null
    const admin = await fs.lstat(gitDir, { bigint: true })
    return admin.isDirectory() ? JSON.stringify([inode(root), gitfile.identity, gitDir, inode(admin)]) : null
  } catch {
    return null
  }
}

export async function observeWorktreeStatuses(
  commonDir: string,
  worktrees: GitWorktreeInfo[],
  refresh?: WorktreeStatusRefresh,
): Promise<Map<string, WorktreeObservation>> {
  const listing = JSON.stringify(worktrees)
  const identities = refresh
    ? await Promise.all(worktrees.map((worktree) => checkoutIdentity(commonDir, worktree)))
    : []
  const previous = refresh?.previous
  const selected = refresh?.selected
  const sameWorktrees = previous?.listing === listing && worktrees.every(
    (worktree, index) => previous.worktrees.get(worktree.path)?.identity === identities[index],
  )
  const results = new Map(await Promise.all(worktrees.map(async (worktree, index) => {
    const identity = identities[index] ?? null
    const observed = previous?.worktrees.get(worktree.path)
    if (selected && sameWorktrees && identity !== null && observed && observed.dirty !== null && !selected.has(worktree.path)) {
      return [worktree.path, observed] as const
    }
    const dirty = await statusPool.run(() => probeWorktreeDirty(worktree.path))
    return [worktree.path, { identity, dirty }] as const
  })))
  if (refresh) refresh.current = { listing, worktrees: results }
  return results
}
