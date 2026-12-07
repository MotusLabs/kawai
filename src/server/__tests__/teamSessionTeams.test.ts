import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import * as gitCommand from '../git/gitCommand'
import { cleanGitEnv } from '../git/gitCommand'
import { outboundFile } from '../outbound/destinations'
import { SessionTeams } from '../team/sessionTeams'
import { clearTeamCache } from '../team/teamIdentity'

function git(args: string[], cwd?: string) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
}

describe('SessionTeams', () => {
  let root: string
  let a: string
  let b: string
  let home: string

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-session-teams-')))
    a = path.join(root, 'a')
    b = path.join(root, 'b')
    home = path.join(root, 'home')
    fs.mkdirSync(path.join(a, '.kawai', 'groups'), { recursive: true })
    fs.mkdirSync(b)
    fs.writeFileSync(path.join(a, '.kawai', 'groups', 'devs.md'), '---\nlabel: Developers\n---\nBuild.')
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  test('tracks teams, lists members, and reports group display state', async () => {
    const resolved: string[] = []
    const teams = new SessionTeams({ homeDir: home, onResolved: id => resolved.push(id) })
    expect(teams.groupInfo('s1', 'devs')).toBeUndefined()
    await Promise.all([teams.track('s1', a), teams.track('s2', a), teams.track('s3', b)])
    expect(resolved.sort()).toEqual(['s1', 's2', 's3'])
    expect(teams.membersOf(a).sort()).toEqual(['s1', 's2'])
    expect(teams.groupInfo('s1', 'devs')).toEqual({ label: 'Developers', missing: false })
    expect(teams.groupInfo('s1', 'qa')).toEqual({ label: 'qa', missing: true })

    // Same path again: no re-resolution, no callback.
    await teams.track('s1', a)
    expect(resolved).toHaveLength(3)
    // Moving to another team re-resolves and notifies.
    await teams.track('s1', b)
    expect(resolved).toHaveLength(4)
    expect(teams.membersOf(b).sort()).toEqual(['s1', 's3'])

    teams.forget('s3')
    expect(teams.teamOf('s3')).toBeUndefined()
  })

  test('promptFor reads the role at call time and degrades without a team or group', async () => {
    const teams = new SessionTeams({ homeDir: home })
    expect(teams.promptFor('s1', 'devs')).toContain('(this team defines no groups yet)')
    await teams.track('s1', a)
    expect(teams.promptFor('s1', 'devs')).toContain('# Your role: Developers')
    fs.writeFileSync(path.join(a, '.kawai', 'groups', 'devs.md'), '---\nlabel: Builders\n---\nShip it.')
    expect(teams.promptFor('s1', 'devs')).toContain('# Your role: Builders\n\nShip it.')
    expect(teams.promptFor('s1', 'gone')).not.toContain('# Your role')
    expect(teams.promptFor('s1', null)).toContain('You belong to no group')
  })

  test('promptFor carries the outbound facts read from the loader at call time', async () => {
    fs.mkdirSync(path.join(home, '.kawai'), { recursive: true })
    fs.writeFileSync(outboundFile(home), JSON.stringify({ internal: ['example.internal'] }))
    const teams = new SessionTeams({ homeDir: home })
    await teams.track('s1', a)
    // With and without a group: the section and the configured entry ride along.
    expect(teams.promptFor('s1', 'devs')).toContain('Internal destinations the owner configured: example.internal.')
    expect(teams.promptFor('s1', null)).toContain('Internal destinations the owner configured: example.internal.')
    expect(teams.promptFor('s1', 'devs')).toContain('# Outbound actions')
    // The empty configuration renders the none line instead.
    fs.rmSync(outboundFile(home))
    expect(teams.promptFor('s1', 'devs')).toContain(
      'Internal destinations the owner configured: none beyond loopback and private network addresses.'
    )
  })

  test('effortFor reads the group effort at call time and is unset otherwise', async () => {
    const teams = new SessionTeams({ homeDir: home })
    const devs = path.join(a, '.kawai', 'groups', 'devs.md')
    fs.writeFileSync(devs, '---\neffort: medium\n---\nBuild.')
    expect(teams.effortFor('s1', 'devs', 'default')).toBeUndefined()
    await teams.track('s1', a)
    expect(teams.effortFor('s1', 'devs', 'default')).toBe('medium')
    fs.writeFileSync(devs, '---\nlabel: Developers\neffort: max\n---\nBuild it.')
    expect(teams.effortFor('s1', 'devs', 'default')).toBe('max')
    fs.writeFileSync(devs, '---\nlabel: Developers\n---\nBuild it.')
    expect(teams.effortFor('s1', 'devs', 'default')).toBeUndefined()
    expect(teams.effortFor('s1', 'gone', 'default')).toBeUndefined()
    expect(teams.effortFor('s1', null, 'default')).toBeUndefined()
    expect(teams.effortFor('s1', undefined, 'default')).toBeUndefined()
  })

  test('effortFor: a profile entry wins, else the group effort, else none (group-profile-effort D2)', async () => {
    const teams = new SessionTeams({ homeDir: home })
    const devs = path.join(a, '.kawai', 'groups', 'devs.md')
    fs.writeFileSync(devs, '---\neffort: low\nprofileEffort: { haiku: xhigh, default: high }\n---\nBuild.')
    await teams.track('s1', a)
    expect(teams.effortFor('s1', 'devs', 'haiku')).toBe('xhigh')
    expect(teams.effortFor('s1', 'devs', 'default')).toBe('high')
    expect(teams.effortFor('s1', 'devs', 'glm-flash')).toBe('low')
    // Without a group effort, only the listed profile gets one.
    fs.writeFileSync(devs, '---\nprofileEffort: { haiku: xhigh }\n---\nBuild.')
    expect(teams.effortFor('s1', 'devs', 'haiku')).toBe('xhigh')
    expect(teams.effortFor('s1', 'devs', 'sonnet')).toBeUndefined()
    expect(teams.effortFor('s1', null, 'haiku')).toBeUndefined()
  })

  // A removed worktree is not a directory outside any repository: a session
  // whose recorded team git confirms is a repository keeps it, never becoming
  // a team of its own keyed by the vanished path (hundreds of archived
  // sessions of removed worktrees each became a phantom team on every restart).
  describe('a missing project directory', () => {
    let repo: string
    let gitDir: string
    beforeEach(() => {
      clearTeamCache()
      repo = path.join(root, 'repo')
      gitDir = path.join(repo, '.git')
      git(['init', '-q', repo])
      fs.mkdirSync(path.join(repo, '.kawai', 'groups'), { recursive: true })
      fs.writeFileSync(path.join(repo, '.kawai', 'groups', 'devs.md'), '---\nlabel: Repo devs\n---\nBuild.')
    })

    test('keeps the newest recorded team git confirms, with its main tree\'s groups', async () => {
      const gone = path.join(root, 'removed-worktree')
      const resolved: string[] = []
      const asked: string[] = []
      const teams = new SessionTeams({
        homeDir: home, onResolved: id => resolved.push(id),
        // Newest first: the session's own phantom path row, then a vanished repository, then the live one.
        recordedTeams: id => { asked.push(id); return [gone, path.join(root, 'vanished', '.git'), gitDir] },
      })
      await teams.track('s1', gone)
      expect(teams.teamOf('s1')).toEqual({ teamId: gitDir, groupsRoot: repo })
      expect(teams.membersOf(gitDir)).toEqual(['s1'])
      expect(teams.membersOf(gone)).toEqual([])
      expect(teams.groupInfo('s1', 'devs')).toEqual({ label: 'Repo devs', missing: false })
      expect(resolved).toEqual(['s1'])
      expect(asked).toEqual(['s1'])
    })

    test('a later session recovering the same team after its metadata moved away gets no team and no roles from the old tree', async () => {
      const teams = new SessionTeams({ homeDir: home, recordedTeams: () => [gitDir] })
      await teams.track('s1', path.join(root, 'removed-1'))
      expect(teams.groupInfo('s1', 'devs')).toEqual({ label: 'Repo devs', missing: false })
      // The common dir moves away; the old tree stays, now an ordinary directory with an ordinary .git and a role.
      fs.renameSync(gitDir, path.join(root, 'moved-metadata.git'))
      fs.mkdirSync(gitDir)
      fs.writeFileSync(path.join(repo, '.kawai', 'groups', 'devs.md'), '---\nlabel: Plain directory\n---\nBuild.')
      const gone = path.join(root, 'removed-2')
      await teams.track('s2', gone)
      expect(teams.teamOf('s2')).toEqual({ teamId: gone, groupsRoot: gone })
      expect(teams.groupInfo('s2', 'devs')).toEqual({ label: 'devs', missing: true })
    })

    test('an unrelated recovery still pending never lets a later session reuse a settled check after the metadata moved away', async () => {
      const other = path.join(root, 'other')
      git(['init', '-q', other])
      const elsewhere = path.join(root, 'elsewhere')
      fs.mkdirSync(elsewhere)
      // Hold every git call the unrelated recovery makes (it runs in `elsewhere`) until released.
      const realGit = gitCommand.runGitAsync
      let release!: () => void
      const held = new Promise<void>(resolve => { release = resolve })
      const spawns = spyOn(gitCommand, 'runGitAsync').mockImplementation(async (args, options) => {
        if (options?.cwd === elsewhere) await held
        return realGit(args, options)
      })
      try {
        const recorded: Record<string, string[]> = { unrelated: [path.join(other, '.git')], s1: [gitDir], s2: [gitDir] }
        const teams = new SessionTeams({ homeDir: home, recordedTeams: id => recorded[id] ?? [] })
        const unrelated = teams.track('unrelated', path.join(elsewhere, 'gone'))
        await teams.track('s1', path.join(root, 'removed-1'))
        expect(teams.groupInfo('s1', 'devs')).toEqual({ label: 'Repo devs', missing: false })
        // The repository's metadata moves away while the unrelated recovery is still pending.
        fs.renameSync(gitDir, path.join(root, 'moved-metadata.git'))
        fs.mkdirSync(gitDir)
        fs.writeFileSync(path.join(repo, '.kawai', 'groups', 'devs.md'), '---\nlabel: Plain directory\n---\nBuild.')
        const gone = path.join(root, 'removed-2')
        await teams.track('s2', gone)
        expect(teams.teamOf('s2')).toEqual({ teamId: gone, groupsRoot: gone })
        expect(teams.membersOf(gitDir)).toEqual(['s1'])
        expect(teams.groupInfo('s2', 'devs')).toEqual({ label: 'devs', missing: true })
        release()
        await unrelated
        expect(teams.teamOf('unrelated')).toEqual({ teamId: path.join(other, '.git'), groupsRoot: other })
      } finally {
        release()
        spawns.mockRestore()
      }
    })

    test('with no recorded team git confirms, the path resolves as before', async () => {
      const gone = path.join(root, 'removed-worktree')
      const plainGit = path.join(root, 'plain-parent', '.git')
      fs.mkdirSync(plainGit, { recursive: true })
      for (const recorded of [[], [gone], ['/repo/.git'], [plainGit]]) {
        clearTeamCache()
        const teams = new SessionTeams({ homeDir: home, recordedTeams: () => recorded })
        await teams.track('s1', gone)
        expect(teams.teamOf('s1'), JSON.stringify(recorded)).toEqual({ teamId: gone, groupsRoot: gone })
      }
      const bare = new SessionTeams({ homeDir: home })
      await bare.track('s2', gone)
      expect(bare.teamOf('s2')).toEqual({ teamId: gone, groupsRoot: gone })
    })

    test('an existing directory resolves normally; the recorded teams are not consulted', async () => {
      const asked: string[] = []
      const teams = new SessionTeams({ homeDir: home, recordedTeams: id => { asked.push(id); return [gitDir] } })
      await teams.track('s3', b)
      expect(teams.teamOf('s3')).toEqual({ teamId: b, groupsRoot: b })
      expect(asked).toEqual([])
    })

    test('a directory that disappears and is tracked again moves from its path team to its recorded repository team', async () => {
      const dir = path.join(root, 'soon-removed')
      fs.mkdirSync(dir)
      const resolved: string[] = []
      const teams = new SessionTeams({ homeDir: home, onResolved: id => resolved.push(id), recordedTeams: () => [gitDir] })
      await teams.track('s4', dir)
      expect(teams.teamOf('s4')?.teamId).toBe(dir)
      fs.rmSync(dir, { recursive: true })
      teams.forget('s4')
      await teams.track('s4', dir)
      expect(teams.teamOf('s4')).toEqual({ teamId: gitDir, groupsRoot: repo })
      expect(teams.membersOf(dir)).toEqual([])
      expect(resolved).toEqual(['s4', 's4'])
    })
  })

  test('a superseded resolution is dropped', async () => {
    const resolved: string[] = []
    const teams = new SessionTeams({ homeDir: home, onResolved: id => resolved.push(id) })
    const first = teams.track('s1', a)
    teams.forget('s1')
    await first
    expect(resolved).toEqual([])
    expect(teams.teamOf('s1')).toBeUndefined()
  })

  test('the catalog is reused while its files are unchanged and re-read once they move', async () => {
    const teams = new SessionTeams({ homeDir: home })
    await teams.track('s1', a)
    expect(teams.groupInfo('s1', 'devs')).toEqual({ label: 'Developers', missing: false })
    // Unchanged files serve the same parsed catalog (a per-cycle map sees it too).
    const warm = teams.catalogOf('s1')
    expect(teams.catalogOf('s1')).toBe(warm)
    const cycle = new Map()
    expect(teams.catalogOf('s1', cycle)).toBe(warm)
    // An edit changes the stamp: the next read re-reads and sees it.
    fs.writeFileSync(path.join(a, '.kawai', 'groups', 'devs.md'), '---\nlabel: Builders\n---\nShip it.')
    expect(teams.catalogOf('s1')).not.toBe(warm)
    expect(teams.groupInfo('s1', 'devs')).toEqual({ label: 'Builders', missing: false })
    // Files joining and leaving the listing are equally visible.
    fs.writeFileSync(path.join(a, '.kawai', 'groups', 'qa.md'), '---\nlabel: QA\n---\nTest.')
    expect(teams.groupInfo('s1', 'qa')).toEqual({ label: 'QA', missing: false })
    fs.rmSync(path.join(a, '.kawai', 'groups', 'qa.md'))
    expect(teams.groupInfo('s1', 'qa')).toEqual({ label: 'qa', missing: true })
  })
})
