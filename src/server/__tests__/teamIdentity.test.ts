import { afterAll, beforeAll, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as gitCommand from '../git/gitCommand'
import { cleanGitEnv } from '../git/gitCommand'
import { clearTeamCache, recoverRepositoryTeam, resolveTeam } from '../team/teamIdentity'

// cleanGitEnv: under the pre-commit hook git exports GIT_DIR/GIT_INDEX_FILE,
// and a raw spawn would run these commands against the hook's repository.
function git(args: string[], cwd?: string) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
}

describe('resolveTeam', () => {
  let root: string
  let repo: string
  let worktree: string
  let other: string
  let plain: string

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-team-')))
    repo = path.join(root, 'repo')
    worktree = path.join(root, 'repo-feature')
    other = path.join(root, 'other')
    plain = path.join(root, 'plain')
    for (const dir of [repo, other]) {
      git(['init', '-q', dir])
      git(['-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init'], dir)
    }
    git(['worktree', 'add', '-q', '-b', 'feature', worktree], repo)
    fs.mkdirSync(path.join(repo, 'src'))
    fs.mkdirSync(plain)
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
  beforeEach(() => clearTeamCache())

  test('the main checkout, a subdirectory, and a linked worktree share one team', async () => {
    const main = await resolveTeam(repo)
    expect(main).toEqual({ teamId: path.join(repo, '.git'), groupsRoot: repo })
    expect(await resolveTeam(path.join(repo, 'src'))).toEqual(main)
    // Groups resolve from the main working tree, not the worktree.
    expect(await resolveTeam(worktree)).toEqual(main)
  })

  test('different repositories are different teams', async () => {
    expect((await resolveTeam(other)).teamId).not.toBe((await resolveTeam(repo)).teamId)
  })

  test('a directory outside any repository is a team of its own', async () => {
    expect(await resolveTeam(plain)).toEqual({ teamId: plain, groupsRoot: plain })
  })

  test('a bare repository reads groups from the worktree itself', async () => {
    const bare = path.join(root, 'bare.git')
    const linked = path.join(root, 'bare-wt')
    git(['clone', '-q', '--bare', repo, bare])
    git(['worktree', 'add', '-q', linked, 'feature'], bare)
    expect(await resolveTeam(linked)).toEqual({ teamId: bare, groupsRoot: linked })
  })

  test('repository answers are cached; plain directories are re-checked', async () => {
    const first = await resolveTeam(repo)
    expect(await resolveTeam(repo)).toBe(first)
    expect(await resolveTeam(plain)).not.toBe(await resolveTeam(plain))
  })
})

// A session whose project directory is gone recovers a team recorded for it
// only when git confirms the recorded id is a repository's common dir; its
// groups come from a main working tree git lists and the resolver confirms,
// else from its own missing directory (no roles). Never from a name's suffix.
describe('recoverRepositoryTeam', () => {
  let root: string
  let repo: string
  let separate: string
  let objects: string
  let bare: string
  let plainParent: string
  const commit = (dir: string) => git(['-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init'], dir)

  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-recover-')))
    repo = path.join(root, 'repo')
    git(['init', '-q', repo])
    commit(repo)
    // A separate git dir whose name does not end in /.git, and one that does not exist as a checkout's .git.
    separate = path.join(root, 'separate')
    objects = path.join(root, 'metadata', 'objects.git')
    fs.mkdirSync(path.dirname(objects))
    git(['init', '-q', `--separate-git-dir=${objects}`, separate])
    commit(separate)
    bare = path.join(root, 'bare.git')
    git(['clone', '-q', '--bare', repo, bare])
    // An ordinary directory named .git, inside a parent that carries a role.
    plainParent = path.join(root, 'plain-parent')
    fs.mkdirSync(path.join(plainParent, '.git'), { recursive: true })
    fs.mkdirSync(path.join(plainParent, '.kawai', 'groups'), { recursive: true })
    fs.writeFileSync(path.join(plainParent, '.kawai', 'groups', 'devs.md'), '---\nlabel: Developers\n---\nBuild.')
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
  beforeEach(() => clearTeamCache())

  test('a conventional repository recovers its team and its main working tree as the groups root', async () => {
    expect(await recoverRepositoryTeam(path.join(repo, '.git'), path.join(root, 'removed-worktree')))
      .toEqual({ teamId: path.join(repo, '.git'), groupsRoot: repo })
  })

  test('a separate git dir keeps its real identity; its checkouts read their own groups, so the missing one reads none', async () => {
    const gone = path.join(root, 'moved-away')
    expect(await recoverRepositoryTeam(objects, gone)).toEqual({ teamId: objects, groupsRoot: gone })
    // The resolver agrees for a live checkout: its own toplevel, not a shared root.
    expect(await resolveTeam(separate)).toEqual({ teamId: objects, groupsRoot: separate })
  })

  test('a bare repository keeps its identity and reads groups from the session\'s own directory', async () => {
    const gone = path.join(root, 'bare-wt-gone')
    expect(await recoverRepositoryTeam(bare, gone)).toEqual({ teamId: bare, groupsRoot: gone })
  })

  test('an ordinary directory named .git, a plain path team, a vanished path and a linked worktree\'s own git dir are no repository', async () => {
    const gone = path.join(root, 'gone')
    expect(await recoverRepositoryTeam(path.join(plainParent, '.git'), gone)).toBeNull()
    expect(await recoverRepositoryTeam(plainParent, gone)).toBeNull()
    expect(await recoverRepositoryTeam(path.join(root, 'vanished', '.git'), gone)).toBeNull()
    const linked = path.join(root, 'repo-linked')
    git(['worktree', 'add', '-q', '-b', 'linked', linked], repo)
    expect(await recoverRepositoryTeam(path.join(repo, '.git', 'worktrees', 'repo-linked'), gone)).toBeNull()
  })

  test('a deleted child of a live separate-git-dir checkout keeps that checkout\'s groups, on git\'s answer in the checkout', async () => {
    const child = path.join(separate, 'child-project')
    fs.mkdirSync(child)
    expect(await resolveTeam(child)).toEqual({ teamId: objects, groupsRoot: separate })
    fs.rmSync(child, { recursive: true })
    clearTeamCache()
    expect(await recoverRepositoryTeam(objects, child)).toEqual({ teamId: objects, groupsRoot: separate })
    // A surviving ancestor in another repository lends nothing: the recorded team is checked on its own.
    expect(await recoverRepositoryTeam(objects, path.join(repo, 'gone-child'))).toEqual({ teamId: objects, groupsRoot: path.join(repo, 'gone-child') })
  })

  test('overlapping recoveries share git\'s answers; a later recovery asks git again', async () => {
    const spawns = spyOn(gitCommand, 'runGitAsync')
    try {
      const recoveries = await Promise.all(Array.from({ length: 50 }, (_, index) =>
        recoverRepositoryTeam(path.join(repo, '.git'), path.join(root, `removed-${index}`))))
      expect(new Set(recoveries.map(identity => JSON.stringify(identity)))).toEqual(new Set([JSON.stringify({ teamId: path.join(repo, '.git'), groupsRoot: repo })]))
      // The surviving ancestor's rev-parse, the common-dir check, the worktree list, and the main tree's rev-parse: once each.
      expect(spawns).toHaveBeenCalledTimes(4)
      spawns.mockClear()
      await recoverRepositoryTeam(path.join(repo, '.git'), path.join(root, 'removed-later'))
      expect(spawns).toHaveBeenCalledTimes(4)
    } finally {
      spawns.mockRestore()
    }
  })

  test('a check that settled is never reused, even while unrelated recoveries are still pending', async () => {
    const elsewhere = path.join(root, 'elsewhere')
    fs.mkdirSync(elsewhere, { recursive: true })
    const realGit = gitCommand.runGitAsync
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const spawns = spyOn(gitCommand, 'runGitAsync').mockImplementation(async (args, options) => {
      if (options?.cwd === elsewhere) await held
      return realGit(args, options)
    })
    try {
      const unrelated = recoverRepositoryTeam(objects, path.join(elsewhere, 'gone'))
      const staying = path.join(root, 'staying')
      git(['init', '-q', staying])
      const stayingGit = path.join(staying, '.git')
      expect(await recoverRepositoryTeam(stayingGit, path.join(root, 'staying-wt'))).toEqual({ teamId: stayingGit, groupsRoot: staying })
      fs.renameSync(stayingGit, path.join(root, 'staying-moved.git'))
      fs.mkdirSync(stayingGit)
      expect(await recoverRepositoryTeam(stayingGit, path.join(root, 'staying-wt-2'))).toBeNull()
      release()
      expect(await unrelated).toEqual({ teamId: objects, groupsRoot: path.join(elsewhere, 'gone') })
    } finally {
      release()
      spawns.mockRestore()
    }
  })

  test('after a warm recovery, moving the repository\'s metadata away leaves its old tree no team and no roles', async () => {
    const moving = path.join(root, 'moving')
    git(['init', '-q', moving])
    commit(moving)
    const movingGit = path.join(moving, '.git')
    expect(await recoverRepositoryTeam(movingGit, path.join(root, 'moving-wt'))).toEqual({ teamId: movingGit, groupsRoot: moving })
    // The common dir moves away; an ordinary directory takes its place under the same tree.
    fs.renameSync(movingGit, path.join(root, 'moved-metadata.git'))
    fs.mkdirSync(movingGit)
    expect(await recoverRepositoryTeam(movingGit, path.join(root, 'moving-wt-2'))).toBeNull()
  })

})
