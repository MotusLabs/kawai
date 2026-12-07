// Team scope (agent-teams design D6): every chat session whose project
// directory belongs to one git repository — main checkout or any linked
// worktree — is one team, identified by the canonical common git directory.
// Group files resolve from the main working tree (the common dir's parent),
// so every worktree reads the same roles. A directory outside any repository
// is a team of its own, keyed by its realpath. Repository answers are cached
// per directory; a non-repository answer is not, since `git init` may follow.
// A session whose directory is gone recovers a recorded repository team only
// through `recoverRepositoryTeam`, which asks git afresh, never a path's
// spelling or this cache.
import fs from 'node:fs'
import path from 'node:path'
import { runGitAsync } from '../git/gitCommand'
import { canonicalizePath, resolveGitDirs, type ResolvedGitDirs } from '../git/repositoryResolution'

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
  const identity = identityOf(dirs)
  cache.set(directory, identity)
  return identity
}

/**
 * The team git's answer for a checkout names. A non-bare repository keeps
 * its common dir at `<main tree>/.git`; a bare one or a separate git dir has
 * no main tree there, so the checkout itself carries the group files.
 */
function identityOf(dirs: ResolvedGitDirs): TeamIdentity {
  const groupsRoot = path.basename(dirs.commonDir) === '.git'
    ? path.dirname(dirs.commonDir)
    : dirs.toplevel
  return { teamId: dirs.commonDir, groupsRoot }
}

/**
 * Git checks still running, by evidence key. A caller joins a check of the
 * same key only while it runs; its entry is dropped by a handler registered
 * when it starts, so it settles before any caller resumes, and anyone who
 * asks afterwards — however much other git work is still pending — gets a
 * fresh check. No answer outlives its own check, so a repository moved or
 * deleted since can no longer lend its team or its roles. A restore tracks
 * its sessions back to back, so they wait on the same checks and share them.
 * Never `resolveTeam`'s cache.
 */
const running = new Map<string, Promise<unknown>>()

function shared<T>(key: string, work: () => Promise<T>): Promise<T> {
  const current = running.get(key) as Promise<T> | undefined
  if (current) return current
  const check = work()
  running.set(key, check)
  const drop = () => { if (running.get(key) === check) running.delete(key) }
  check.then(drop, drop)
  return check
}

/**
 * The team of a session whose project directory no longer exists, from a team
 * id recorded for it while it existed, on fresh git evidence only:
 * - the nearest surviving ancestor of the directory, if git says it belongs to
 *   the recorded repository, gives the team and groups root exactly as the
 *   resolver derives them there (a deleted child of a live checkout keeps
 *   that checkout's roles);
 * - else the id must be a common dir git confirms (`git --git-dir <id>
 *   rev-parse --git-common-dir`), so a plain directory named `.git`, a path
 *   team, or a vanished or moved repository never counts. Groups then come
 *   from the main working tree git lists, if git there derives this team with
 *   that tree as the root; otherwise from the session's own missing
 *   directory, as for each checkout of a separate git dir or bare repository,
 *   so a missing checkout gains no roles.
 * Null when neither holds.
 */
export async function recoverRepositoryTeam(recordedTeamId: string, projectPath: string): Promise<TeamIdentity | null> {
  const teamId = canonicalizePath(recordedTeamId)
  const missing = canonicalizePath(projectPath)
  const ancestor = nearestExisting(missing)
  const around = ancestor === null ? null : await shared(`dirs:${ancestor}`, () => resolveGitDirs(ancestor))
  if (around?.commonDir === teamId) return identityOf(around)
  if (!await shared(`common:${teamId}`, () => isCommonDir(teamId))) return null
  const root = await shared(`root:${teamId}`, () => sharedRootOf(teamId))
  return { teamId, groupsRoot: root ?? missing }
}

async function isCommonDir(teamId: string): Promise<boolean> {
  if (!isDirectory(teamId)) return false
  const common = await runGitAsync(['--git-dir', teamId, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: teamId })
  return common.ok && canonicalizePath(common.stdout.trim()) === teamId
}

/** The main working tree, when git lists one and git there derives this team with that tree as the groups root. */
async function sharedRootOf(teamId: string): Promise<string | null> {
  const listed = await runGitAsync(['--git-dir', teamId, 'worktree', 'list', '--porcelain'], { cwd: teamId })
  if (!listed.ok) return null
  const main = listed.stdout.split('\n\n')[0]?.split('\n') ?? []
  const worktree = main.find(line => line.startsWith('worktree '))?.slice('worktree '.length)
  if (!worktree || main.includes('bare') || !isDirectory(worktree)) return null
  const root = canonicalizePath(worktree)
  if (root === teamId) return null
  const dirs = await resolveGitDirs(root)
  if (!dirs) return null
  const identity = identityOf(dirs)
  return identity.teamId === teamId && identity.groupsRoot === root ? root : null
}

/** The deepest existing directory on the path's way to the root, or null. */
function nearestExisting(target: string): string | null {
  let current = target
  for (;;) {
    if (isDirectory(current)) return current
    const parent = path.dirname(current)
    if (parent === current) return null
    current = parent
  }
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
}
