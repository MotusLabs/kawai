// Team scope (agent-teams design D6): every chat session whose project
// directory belongs to one git repository — main checkout or any linked
// worktree — is one team, identified by the canonical common git directory.
// Group files resolve from the main working tree (the common dir's parent),
// so every worktree reads the same roles. A directory outside any repository
// is a team of its own, keyed by its realpath. Repository answers are cached
// per directory; a non-repository answer is not, since `git init` may follow.
// A session whose directory is gone recovers a recorded repository team only
// through `recoverRepositoryTeam`, which asks git, never a path's spelling.
import fs from 'node:fs'
import path from 'node:path'
import { runGitAsync } from '../git/gitCommand'
import { canonicalizePath, resolveGitDirs } from '../git/repositoryResolution'

export interface TeamIdentity {
  /** Stable team key: canonical common git dir, or the plain directory. */
  teamId: string
  /** Where `.kawai/groups/` is read: the main working tree. */
  groupsRoot: string
}

const cache = new Map<string, TeamIdentity>()

export async function resolveTeam(projectPath: string): Promise<TeamIdentity> {
  const directory = canonicalizePath(projectPath)
  const cached = cache.get(directory)
  if (cached) return cached
  const dirs = await resolveGitDirs(directory)
  if (!dirs) return { teamId: directory, groupsRoot: directory }
  // A non-bare repository keeps its common dir at `<main tree>/.git`; a bare
  // one has no main tree, so the worktree itself carries the group files.
  const groupsRoot = path.basename(dirs.commonDir) === '.git'
    ? path.dirname(dirs.commonDir)
    : dirs.toplevel
  const identity = { teamId: dirs.commonDir, groupsRoot }
  cache.set(directory, identity)
  return identity
}

/**
 * A validated repository: `teamId` is a common git dir git itself confirms;
 * `sharedRoot` is the main working tree every checkout of it reads groups
 * from, or null when its checkouts read their own (a separate git dir, a bare
 * repository) or the main tree is gone.
 */
interface RecoveredRepository { teamId: string; sharedRoot: string | null }

const recovered = new Map<string, Promise<RecoveredRepository | null>>()

/**
 * The team of a session whose project directory no longer exists, from a team
 * id recorded for it while it existed. The id counts only if git confirms it
 * is a repository's common dir — a plain directory named `.git`, a path team,
 * or a vanished directory is not. Groups come from the repository's main
 * working tree only when git lists one and the normal resolver gives that
 * checkout this team and that root; otherwise the session reads them from its
 * own (missing) directory, as the resolver gives each checkout of a separate
 * git dir or bare repository, so a missing checkout gains no roles. Answers
 * are kept per recorded id for the process, so a restore of many sessions
 * spawns git once per repository; a rejection is not kept.
 */
export async function recoverRepositoryTeam(recordedTeamId: string, projectPath: string): Promise<TeamIdentity | null> {
  let pending = recovered.get(recordedTeamId)
  if (!pending) {
    pending = validateRepository(recordedTeamId)
    recovered.set(recordedTeamId, pending)
  }
  const repository = await pending
  if (!repository) {
    if (recovered.get(recordedTeamId) === pending) recovered.delete(recordedTeamId)
    return null
  }
  return { teamId: repository.teamId, groupsRoot: repository.sharedRoot ?? canonicalizePath(projectPath) }
}

async function validateRepository(candidate: string): Promise<RecoveredRepository | null> {
  if (!isDirectory(candidate)) return null
  const teamId = canonicalizePath(candidate)
  const common = await runGitAsync(['--git-dir', teamId, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: teamId })
  if (!common.ok || canonicalizePath(common.stdout.trim()) !== teamId) return null
  return { teamId, sharedRoot: await sharedRootOf(teamId) }
}

/** The main working tree, when git lists one that resolves to this team with itself as the groups root. */
async function sharedRootOf(teamId: string): Promise<string | null> {
  const listed = await runGitAsync(['--git-dir', teamId, 'worktree', 'list', '--porcelain'], { cwd: teamId })
  if (!listed.ok) return null
  const main = listed.stdout.split('\n\n')[0]?.split('\n') ?? []
  const worktree = main.find(line => line.startsWith('worktree '))?.slice('worktree '.length)
  if (!worktree || main.includes('bare') || !isDirectory(worktree)) return null
  const root = canonicalizePath(worktree)
  if (root === teamId) return null
  const identity = await resolveTeam(root)
  return identity.teamId === teamId && identity.groupsRoot === root ? root : null
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

/** Forget cached answers (tests; a repository moved on disk). */
export function clearTeamCache(): void {
  cache.clear()
  recovered.clear()
}
