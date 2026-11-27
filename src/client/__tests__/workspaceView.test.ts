// workspaceView.test.ts - Task 5.2 coverage: pure selectors associating
// active sessions with the deepest worktree and producing change sections
// (with and without worktrees), unmatched-worktree sections including the
// main worktree, Workspace/remote/Archive fallbacks (closed sessions collect
// in Archive, newest first), attention counts, and the flattened visible
// navigation order.
import { describe, expect, test } from 'bun:test'
import type { AgentSession, Session } from '@shared/types'
import {
  changeSectionKey,
  FALLBACK_ARCHIVE_SECTION_KEY,
  FALLBACK_REMOTE_SECTION_KEY,
  FALLBACK_WORKSPACE_SECTION_KEY,
  type WorkspaceSnapshot,
} from '@shared/workspace'
import { buildWorkspaceView } from '../utils/workspaceView'

function liveSession(id: string, projectPath: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    name: id,
    tmuxWindow: `agentboard:${id}`,
    projectPath,
    status: 'working',
    lastActivity: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
    source: 'managed',
    remote: false,
    ...overrides,
  }
}

function agentSession(sessionId: string, projectPath: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    sessionId,
    logFilePath: `/logs/${sessionId}.jsonl`,
    projectPath,
    agentType: 'claude',
    displayName: sessionId,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
    isActive: false,
    ...overrides,
  }
}

const ADD_AUTH_WT = '/repo/.worktrees/add-auth'
const snapshot: WorkspaceSnapshot = {
  repositories: [
    {
      id: '/repo/.git',
      name: 'repo',
      commonDir: '/repo/.git',
      stale: false,
      worktrees: [
        {
          id: '/repo/.git::/repo',
          repositoryId: '/repo/.git',
          path: '/repo',
          branch: 'main',
          headRevision: 'aaaaaaa1',
          detached: false,
          isMain: true,
          dirty: false,
          openspec: { changes: [], stale: false },
        },
        {
          id: `/repo/.git::${ADD_AUTH_WT}`,
          repositoryId: '/repo/.git',
          path: ADD_AUTH_WT,
          branch: 'add-auth',
          headRevision: 'ddddddd4',
          detached: false,
          isMain: false,
          dirty: false,
          openspec: { changes: [], stale: false },
        },
        {
          id: '/repo/.git::/repo-linked',
          repositoryId: '/repo/.git',
          path: '/repo-linked',
          branch: 'feat/x',
          headRevision: 'bbbbbbb2',
          detached: false,
          isMain: false,
          dirty: true,
          openspec: { changes: [], stale: false },
        },
        {
          id: '/repo/.git::/repo-nested',
          repositoryId: '/repo/.git',
          path: '/repo/nested-wt',
          headRevision: 'ccccccc3',
          detached: true,
          isMain: false,
          dirty: false,
          openspec: { changes: [], stale: false },
        },
      ],
      branches: [],
      changeRegistry: [
        {
          name: 'add-auth',
          status: 'in-progress',
          completedTasks: 9,
          totalTasks: 11,
          source: 'worktree',
          worktreeId: `/repo/.git::${ADD_AUTH_WT}`,
          worktreePath: ADD_AUTH_WT,
        },
        { name: 'add-dark-mode', source: 'registry' },
      ],
    },
  ],
  generatedAt: '2026-01-01T00:00:00.000Z',
}

const changeKey = (name: string) => changeSectionKey('/repo/.git', name)
const MAIN_KEY = '/repo/.git::/repo'

function findSection(view: ReturnType<typeof buildWorkspaceView>, key: string) {
  return view.sections.find((section) => section.key === key)
}

describe('buildWorkspaceView sectioning', () => {
  test('change sections come first, unmatched worktrees (incl. main) after', () => {
    const view = buildWorkspaceView(snapshot, [], [], [])
    expect(view.sections.map((section) => section.key)).toEqual([
      changeKey('add-auth'),
      changeKey('add-dark-mode'),
      MAIN_KEY,
      '/repo/.git::/repo-linked',
      '/repo/.git::/repo-nested',
    ])
  })

  test('associates live sessions with the deepest worktree; dormant rows go to Archive', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        liveSession('s1', '/repo/src'), // deepest match: /repo (main)
        liveSession('s2', `${ADD_AUTH_WT}/src`), // deepest match: change worktree
        liveSession('s3', '/repo/nested-wt/sub'), // deepest match: /repo/nested-wt
      ],
      [agentSession('h1', '/repo-linked')], // hibernating in linked worktree
      [agentSession('y1', '/repo-linked/docs')] // history, nested path
    )

    expect(findSection(view, MAIN_KEY)?.entries.map((e) => e.key)).toEqual(['s1'])
    expect(findSection(view, changeKey('add-auth'))?.entries.map((e) => e.key)).toEqual(['s2'])
    expect(findSection(view, '/repo/.git::/repo-nested')?.entries.map((e) => e.key)).toEqual(['s3'])
    // Closed sessions leave their worktree sections entirely.
    expect(findSection(view, '/repo/.git::/repo-linked')?.entries).toHaveLength(0)
    expect(view.archive.entries.map((e) => e.kind)).toEqual(['hibernating', 'history'])
  })

  test('a spawned chat in a worktree subdirectory sits under that worktree (team-tasks)', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('spawned', `${ADD_AUTH_WT}/src/deep`, { kind: 'chat', spawned: true, taskId: 'task-1', taskTitle: 'Auth', status: 'permission' })],
      [],
      []
    )
    expect(findSection(view, changeKey('add-auth'))?.entries.map((e) => e.key)).toEqual(['spawned'])
  })

  test('a change section without a worktree exists with no sessions', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', `${ADD_AUTH_WT}/src`)],
      [],
      []
    )
    const dark = findSection(view, changeKey('add-dark-mode'))
    expect(dark?.kind).toBe('change')
    expect(dark?.entries).toHaveLength(0)
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['s1'])
  })

  test('session moving across worktrees regroups on the next snapshot', () => {
    const first = buildWorkspaceView(snapshot, [liveSession('s1', '/repo/src')], [], [])
    expect(findSection(first, MAIN_KEY)?.entries).toHaveLength(1)

    const second = buildWorkspaceView(snapshot, [liveSession('s1', `${ADD_AUTH_WT}/src`)], [], [])
    expect(findSection(second, MAIN_KEY)?.entries).toHaveLength(0)
    expect(findSection(second, changeKey('add-auth'))?.entries).toHaveLength(1)
  })

  test('an inconsistent registry anchor degrades to a registry-only section', () => {
    const inconsistent: WorkspaceSnapshot = {
      ...snapshot,
      repositories: [
        {
          ...snapshot.repositories[0],
          changeRegistry: [
            { name: 'add-auth', source: 'worktree', worktreeId: '/repo/.git::/missing' },
          ],
        },
      ],
    }
    const view = buildWorkspaceView(inconsistent, [liveSession('s1', `${ADD_AUTH_WT}/src`)], [], [])
    const section = findSection(view, changeKey('add-auth'))
    expect(section?.kind).toBe('change')
    if (section?.kind === 'change') {
      expect(section.change.worktreeId).toBeUndefined()
      expect(section.change.missingInWorktree).toBeUndefined()
    }
    // The real worktree is unmatched, so the session lands under it.
    expect(findSection(view, `/repo/.git::${ADD_AUTH_WT}`)?.entries.map((e) => e.key)).toEqual(['s1'])
  })

  test('a snapshot without a registry keeps plain worktree sections', () => {
    const legacy: WorkspaceSnapshot = {
      ...snapshot,
      repositories: [{ ...snapshot.repositories[0], changeRegistry: undefined }],
    }
    const view = buildWorkspaceView(legacy, [liveSession('s1', '/repo/src')], [], [])
    expect(view.sections.map((section) => section.kind)).toEqual([
      'worktree',
      'worktree',
      'worktree',
      'worktree',
    ])
  })

  test('local sessions outside Git fall into the Workspace section', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', '/repo'), liveSession('s2', '/plain/project')],
      [],
      []
    )
    expect(view.workspace.kind).toBe('workspace')
    expect(view.workspace.entries.map((e) => e.key)).toEqual(['s2'])
    expect(findSection(view, MAIN_KEY)?.entries.map((e) => e.key)).toEqual(['s1'])
  })

  test('remote sessions never receive local Git metadata', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('r1', '/some/remote/path', { remote: true, host: 'build-box' })],
      [],
      []
    )
    expect(view.remote.entries).toHaveLength(1)
    expect(view.workspace.entries).toHaveLength(0)
    for (const section of view.sections) {
      expect(section.entries).toHaveLength(0)
    }
  })

  test('remote-host agent sessions land in Archive, not Remote', () => {
    const view = buildWorkspaceView(
      snapshot,
      [],
      [agentSession('rh', '/home/user/repo', { host: 'build-box' })],
      []
    )
    expect(view.remote.entries).toHaveLength(0)
    expect(view.archive.entries.map((e) => e.key)).toEqual(['rh'])
  })

  test('path boundaries are respected (/repo does not capture /repo-x)', () => {
    const view = buildWorkspaceView(snapshot, [liveSession('s1', '/repo-x/src')], [], [])
    expect(view.workspace.entries).toHaveLength(1)
  })

  test('null snapshot groups everything into Workspace plus remote', () => {
    const view = buildWorkspaceView(
      null,
      [liveSession('s1', '/anywhere'), liveSession('r1', '/remote/path', { remote: true })],
      [],
      []
    )
    expect(view.sections).toHaveLength(0)
    expect(view.workspace.entries).toHaveLength(1)
    expect(view.remote.entries).toHaveLength(1)
  })
})

describe('buildWorkspaceView attention counts', () => {
  test('counts permission-waiting live sessions per section', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        liveSession('s1', '/repo', { status: 'permission' }),
        liveSession('s2', '/repo'),
        liveSession('s3', `${ADD_AUTH_WT}/src`, { status: 'permission' }),
      ],
      [],
      []
    )
    expect(findSection(view, MAIN_KEY)?.attentionCount).toBe(1)
    expect(findSection(view, changeKey('add-auth'))?.attentionCount).toBe(1)
  })

  test('collapsed sections still surface hidden permission counts', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', '/repo', { status: 'permission' })],
      [],
      [],
      { collapsedSectionIds: [MAIN_KEY] }
    )
    const main = findSection(view, MAIN_KEY)
    expect(main?.collapsed).toBe(true)
    expect(main?.attentionCount).toBe(1) // rows exist but are hidden
    expect(view.visibleEntries.map((e) => e.key)).toEqual([])
  })

  test('change sections collapse by their stable key', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', `${ADD_AUTH_WT}/src`, { status: 'permission' })],
      [],
      [],
      { collapsedSectionIds: [changeKey('add-auth')] }
    )
    const section = findSection(view, changeKey('add-auth'))
    expect(section?.collapsed).toBe(true)
    expect(section?.attentionCount).toBe(1)
    expect(view.visibleEntries).toHaveLength(0)
  })

  test('filtered-out permission sessions count as hidden attention', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        liveSession('s1', '/repo', { status: 'permission' }),
        liveSession('s2', '/repo'),
      ],
      [],
      [],
      { filter: { projectFilters: ['/other'], hostFilters: [] } }
    )
    const main = findSection(view, MAIN_KEY)
    expect(main?.entries).toHaveLength(0)
    expect(main?.hiddenAttentionCount).toBe(1)
    // Repository and change context remains despite the empty filtered rows.
    expect(view.sections).toHaveLength(5)
  })
})

describe('buildWorkspaceView fallback section collapse', () => {
  test('fallback sections carry their reserved keys and collapse state', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', '/plain'), liveSession('r1', '/remote/path', { remote: true })],
      [],
      [],
      { collapsedSectionIds: [FALLBACK_REMOTE_SECTION_KEY] }
    )
    expect(view.workspace.key).toBe(FALLBACK_WORKSPACE_SECTION_KEY)
    expect(view.workspace.collapsed).toBe(false)
    expect(view.remote.key).toBe(FALLBACK_REMOTE_SECTION_KEY)
    expect(view.remote.collapsed).toBe(true)
  })

  test('a collapsed Remote section hides its rows and reports hidden attention', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        liveSession('r1', '/remote/one', { remote: true, status: 'permission' }),
        liveSession('r2', '/remote/two', { remote: true }),
        liveSession('s1', '/repo'),
      ],
      [],
      [],
      { collapsedSectionIds: [FALLBACK_REMOTE_SECTION_KEY] }
    )
    // Rows stay counted on the section (header count), but the permission
    // waiting inside the collapsed pane is reported as hidden attention.
    expect(view.remote.entries.map((e) => e.key)).toEqual(['r1', 'r2'])
    expect(view.remote.attentionCount).toBe(0)
    expect(view.remote.hiddenAttentionCount).toBe(1)
    // Keyboard navigation order skips the collapsed pane's rows.
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['s1'])
  })

  test('a collapsed Workspace section drops its rows from the navigation order', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', '/repo'), liveSession('w1', '/plain')],
      [],
      [],
      { collapsedSectionIds: [FALLBACK_WORKSPACE_SECTION_KEY] }
    )
    expect(view.workspace.entries.map((e) => e.key)).toEqual(['w1'])
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['s1'])
  })

  test('expanded fallback sections keep attention in the visible count', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('r1', '/remote/one', { remote: true, status: 'permission' })],
      [],
      []
    )
    expect(view.remote.attentionCount).toBe(1)
    expect(view.remote.hiddenAttentionCount).toBe(0)
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['r1'])
  })
})

describe('buildWorkspaceView flattened navigation order', () => {
  test('visible entries follow section order then fallback sections', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        liveSession('s1', '/repo'),
        liveSession('s2', `${ADD_AUTH_WT}/src`),
        liveSession('s3', '/repo-linked'),
        liveSession('s4', '/plain'),
        liveSession('r1', '/remote', { remote: true }),
      ],
      [],
      []
    )
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['s2', 's1', 's3', 's4', 'r1'])
  })

  test('collapsed sections drop their rows from the flattened order', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', '/repo'), liveSession('s2', '/repo-linked'), liveSession('s3', '/plain')],
      [],
      [],
      { collapsedSectionIds: [MAIN_KEY] }
    )
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['s2', 's3'])
  })

  test('host filter applies to live and agent rows alike', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', '/repo', { host: 'box-a' })],
      [
        agentSession('h1', '/repo-linked', { host: 'box-b' }),
        agentSession('h2', '/repo-linked', { host: 'box-a' }),
      ],
      [],
      { filter: { projectFilters: [], hostFilters: ['box-a'] } }
    )
    expect(findSection(view, MAIN_KEY)?.entries).toHaveLength(1)
    expect(view.archive.entries.map((e) => e.key)).toEqual(['h2'])
  })

  test('empty worktrees (no sessions) remain visible as sections', () => {
    const view = buildWorkspaceView(snapshot, [liveSession('s1', '/repo')], [], [])
    expect(view.sections).toHaveLength(5)
    expect(findSection(view, '/repo/.git::/repo-nested')?.entries).toHaveLength(0)
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['s1'])
  })
})

describe('buildWorkspaceView archive section', () => {
  function chatSession(id: string, projectPath: string, overrides: Partial<Session> = {}): Session {
    return liveSession(id, projectPath, { kind: 'chat', tmuxWindow: undefined, ...overrides })
  }

  test('archived chats leave their worktree section and land in Archive', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        chatSession('c1', `${ADD_AUTH_WT}/src`, { archivedAt: '2026-02-01T00:00:00.000Z' }),
        chatSession('c2', `${ADD_AUTH_WT}/src`),
      ],
      [],
      []
    )
    expect(findSection(view, changeKey('add-auth'))?.entries.map((e) => e.key)).toEqual(['c2'])
    expect(view.archive.entries.map((e) => e.key)).toEqual(['c1'])
    expect(view.workspace.entries).toHaveLength(0)
  })

  test('a restored chat returns to the section derived from its project path', () => {
    const archived = buildWorkspaceView(
      snapshot,
      [chatSession('c1', `${ADD_AUTH_WT}/src`, { archivedAt: '2026-02-01T00:00:00.000Z' })],
      [],
      []
    )
    expect(archived.archive.entries).toHaveLength(1)

    const restored = buildWorkspaceView(
      snapshot,
      [chatSession('c1', `${ADD_AUTH_WT}/src`, { archivedAt: null })],
      [],
      []
    )
    expect(restored.archive.entries).toHaveLength(0)
    expect(findSection(restored, changeKey('add-auth'))?.entries.map((e) => e.key)).toEqual(['c1'])
  })

  test('archive rows sort newest first by archivedAt ?? lastActivity', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        // Sorts by archivedAt even though its lastActivity is newer.
        chatSession('c-new', '/repo', {
          archivedAt: '2026-03-01T00:00:00.000Z',
          lastActivity: '2025-12-01T00:00:00.000Z',
        }),
        chatSession('c-old', '/repo', {
          archivedAt: '2026-01-01T00:00:00.000Z',
          lastActivity: '2026-01-01T00:00:00.000Z',
        }),
      ],
      // Hibernating row newer than c-old's archive time but older than
      // c-new's.
      [agentSession('h-recent', '/repo', { lastActivityAt: '2026-02-01T00:00:00.000Z' })],
      [agentSession('y-older', '/repo', { lastActivityAt: '2025-10-01T00:00:00.000Z' })]
    )
    expect(view.archive.entries.map((e) => e.key)).toEqual([
      'c-new', // archivedAt 2026-03-01
      'h-recent', // lastActivityAt 2026-02-01
      'c-old', // archivedAt 2026-01-01
      'y-older', // history lastActivityAt 2025-10-01
    ])
  })

  test('filters hide archived rows and keep permission as hidden attention', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        chatSession('c-perm', '/plain/one', {
          archivedAt: '2026-02-01T00:00:00.000Z',
          status: 'permission',
        }),
        chatSession('c-other', '/plain/two', { archivedAt: '2026-02-02T00:00:00.000Z' }),
      ],
      [],
      [],
      { filter: { projectFilters: ['/plain/two'], hostFilters: [] } }
    )
    expect(view.archive.entries.map((e) => e.key)).toEqual(['c-other'])
    expect(view.archive.hiddenAttentionCount).toBe(1)
    expect(view.archive.attentionCount).toBe(0)
  })

  test('archive attention collapses into the hidden count and drops rows from navigation', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        chatSession('c-perm', '/repo', {
          archivedAt: '2026-02-01T00:00:00.000Z',
          status: 'permission',
        }),
        liveSession('s1', '/repo'),
      ],
      [],
      [],
      { collapsedSectionIds: [FALLBACK_ARCHIVE_SECTION_KEY] }
    )
    expect(view.archive.collapsed).toBe(true)
    expect(view.archive.attentionCount).toBe(0)
    expect(view.archive.hiddenAttentionCount).toBe(1)
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['s1'])
  })

  test('archive rows navigate after workspace and remote rows', () => {
    const view = buildWorkspaceView(
      snapshot,
      [
        chatSession('c1', '/plain/archive-chat', { archivedAt: '2026-02-01T00:00:00.000Z' }),
        liveSession('s1', '/repo'),
        liveSession('w1', '/plain'),
        liveSession('r1', '/remote', { remote: true }),
      ],
      [],
      []
    )
    expect(view.visibleEntries.map((e) => e.key)).toEqual(['s1', 'w1', 'r1', 'c1'])
  })
})

describe('buildWorkspaceView chat worktree placement', () => {
  // Worktree tracking: a chat session's projectPath follows the agent's cwd,
  // so placement is derived per snapshot from the path alone.
  function chatSession(id: string, projectPath: string, overrides: Partial<Session> = {}): Session {
    return liveSession(id, projectPath, { kind: 'chat', tmuxWindow: undefined, ...overrides })
  }

  test('a chat created in a worktree lands in that worktree section', () => {
    const view = buildWorkspaceView(snapshot, [chatSession('chat-1', ADD_AUTH_WT)], [], [])
    expect(findSection(view, changeKey('add-auth'))?.entries.map((e) => e.key)).toEqual(['chat-1'])
    expect(view.workspace.entries).toHaveLength(0)
  })

  test('a chat whose path moves to another worktree moves sections', () => {
    const before = buildWorkspaceView(snapshot, [chatSession('chat-1', ADD_AUTH_WT)], [], [])
    expect(findSection(before, changeKey('add-auth'))?.entries.map((e) => e.key)).toEqual(['chat-1'])

    // The agent's cwd moved to a different worktree: the row follows its new
    // path into that worktree's section on the next snapshot.
    const after = buildWorkspaceView(snapshot, [chatSession('chat-1', '/repo-linked')], [], [])
    expect(findSection(after, changeKey('add-auth'))?.entries).toHaveLength(0)
    expect(findSection(after, '/repo/.git::/repo-linked')?.entries.map((e) => e.key)).toEqual(['chat-1'])
  })

  test('a chat whose path leaves Git lands in Workspace', () => {
    const view = buildWorkspaceView(snapshot, [chatSession('chat-1', '/plain/project')], [], [])
    expect(view.workspace.entries.map((e) => e.key)).toEqual(['chat-1'])
    for (const section of view.sections) {
      expect(section.entries).toHaveLength(0)
    }
  })
})

describe('buildWorkspaceView team entries (team-workspace D10)', () => {
  // @covers: workspace-navigation › A Team entry opens the team workspace at repository level › One entry per repository
  test('one entry per repository across several worktrees, keyed by the main checkout', () => {
    const view = buildWorkspaceView(snapshot, [], [], [])
    // The fixture repository has four worktrees; still exactly one entry.
    expect(view.teams).toEqual([
      {
        kind: 'team',
        key: 'team:/repo/.git',
        repositoryId: '/repo/.git',
        repositoryName: 'repo',
        teamKey: '/repo',
      },
    ])
    expect(snapshot.repositories[0]!.worktrees).toHaveLength(4)
  })

  test('two repositories list two entries in snapshot order', () => {
    const second: WorkspaceSnapshot = {
      ...snapshot,
      repositories: [
        ...snapshot.repositories,
        {
          id: '/other/.git',
          name: 'other',
          commonDir: '/other/.git',
          stale: false,
          worktrees: [
            {
              id: '/other/.git::/other',
              repositoryId: '/other/.git',
              path: '/other',
              branch: 'main',
              headRevision: 'eeeeeee5',
              detached: false,
              isMain: true,
              dirty: false,
              openspec: { changes: [], stale: false },
            },
          ],
          branches: [],
        },
      ],
    }
    const view = buildWorkspaceView(second, [], [], [])
    expect(view.teams.map((team) => team.teamKey)).toEqual(['/repo', '/other'])
  })

  // @covers: workspace-navigation › A Team entry opens the team workspace at repository level › Session filters do not hide the entry (E14)
  test('the entry survives a filter that hides every session', () => {
    const view = buildWorkspaceView(
      snapshot,
      [liveSession('s1', '/repo')],
      [],
      [],
      { filter: { projectFilters: ['/nowhere'], hostFilters: [] } }
    )
    expect(view.visibleEntries).toHaveLength(0)
    expect(view.teams.map((team) => team.teamKey)).toEqual(['/repo'])
  })
})
