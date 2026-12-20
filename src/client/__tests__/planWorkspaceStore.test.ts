// The plan workspace store (plan-workspace §5): authoritative snapshots
// keyed by team and plan, composed checklists and documents by their
// subscription keys, keyed command results, and the client-local view state
// that survives tab switches.
// Fixture paths name repository shapes as data, never runtime reads —
// declared for the reads guard.
// @reads: docs/**, openspec/**
import { beforeEach, describe, expect, test } from 'bun:test'
import {
  useTeamPlanWorkspaceStore, documentKey, workspacePending,
} from '../stores/teamPlanWorkspaceStore'
import type { WorkspaceSnapshot } from '@shared/planWorkspace'

const snapshot = (extra: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot => ({
  plan: { id: 'p1', title: 'Wave', lifecycle: 'open' },
  displayedVersion: null,
  bindings: [],
  references: [],
  ...extra,
} as WorkspaceSnapshot)

const snapshotMessage = (extra: { teamPath?: string; planId?: string } = {}) => ({
  type: 'team-plan-workspace-snapshot' as const,
  teamPath: '/repo',
  teamId: 't',
  planId: 'p1',
  workspace: snapshot(),
  ...extra,
})

beforeEach(() => {
  useTeamPlanWorkspaceStore.setState({ views: {} })
})

describe('open and close', () => {
  test('open creates the plan view and resets it when another plan is selected', () => {
    const store = useTeamPlanWorkspaceStore.getState()
    store.open('/repo', 'p1')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.planId).toBe('p1')
    // State survives a same-plan re-open (tab switches).
    useTeamPlanWorkspaceStore.getState().selectChange('/repo', 'a')
    useTeamPlanWorkspaceStore.getState().open('/repo', 'p1')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.selectedChange).toBe('a')
    // Another plan resets the view whole.
    useTeamPlanWorkspaceStore.getState().open('/repo', 'p2')
    const view = useTeamPlanWorkspaceStore.getState().views['/repo']!
    expect(view.planId).toBe('p2')
    expect(view.selectedChange).toBeNull()
  })

  test('close drops the view; unmount keeps it (no close call)', () => {
    useTeamPlanWorkspaceStore.getState().open('/repo', 'p1')
    useTeamPlanWorkspaceStore.getState().close('/repo')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']).toBeUndefined()
  })

  test('rekey moves the view when the repository moved', () => {
    useTeamPlanWorkspaceStore.getState().open('/old', 'p1')
    useTeamPlanWorkspaceStore.getState().rekey('/old', '/new')
    expect(useTeamPlanWorkspaceStore.getState().views['/new']?.planId).toBe('p1')
    expect(useTeamPlanWorkspaceStore.getState().views['/old']).toBeUndefined()
  })
})

describe('pushes', () => {
  test('a snapshot for the open plan replaces state whole; another plan is dropped', () => {
    useTeamPlanWorkspaceStore.getState().open('/repo', 'p1')
    useTeamPlanWorkspaceStore.getState().applySnapshot(snapshotMessage())
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.snapshot?.plan.id).toBe('p1')
    // Another plan's push is dropped whole — even with different content.
    useTeamPlanWorkspaceStore.getState().applySnapshot({
      ...snapshotMessage(), planId: 'other',
      workspace: snapshot({ plan: { id: 'other', title: 'X', lifecycle: 'open' } }),
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.snapshot?.plan.id).toBe('p1')
    // A closed or moved team's push is dropped.
    useTeamPlanWorkspaceStore.getState().applySnapshot({ ...snapshotMessage(), teamPath: '/elsewhere' })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.snapshot?.plan.id).toBe('p1')
  })

  test('a checklist lands by change name; a document by worktree and path', () => {
    useTeamPlanWorkspaceStore.getState().open('/repo', 'p1')
    useTeamPlanWorkspaceStore.getState().applyChecklist({
      type: 'team-plan-workspace-checklist', teamPath: '/repo', planId: 'p1', changeName: 'api',
      checklist: { sourceHash: 'h', sections: [] }, unavailable: null,
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.checklists.api?.checklist?.sourceHash).toBe('h')
    const view = {
      worktreeId: '/repo', relativePath: 'docs/architecture.md', kind: 'markdown' as const,
      availability: 'current' as const, stale: false, reason: null, executionMatch: 'unknown' as const,
      executionId: null, contentHash: 'abc', size: 10, mtimeMs: 1, text: '# hi',
    }
    useTeamPlanWorkspaceStore.getState().applyDocument({
      type: 'team-plan-workspace-document', teamPath: '/repo', planId: 'p1',
      worktreeId: '/repo', relativePath: 'docs/architecture.md', view,
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.documents[documentKey({ worktreeId: '/repo', relativePath: 'docs/architecture.md' })]?.text).toBe('# hi')
  })

  test('an artifact enumeration lands by change name; other plans and teams are dropped', () => {
    const store = useTeamPlanWorkspaceStore.getState()
    store.open('/repo', 'p1')
    store.applyArtifacts({
      type: 'team-plan-workspace-artifacts', teamPath: '/repo', planId: 'p1', changeName: 'api',
      view: {
        ok: true, changeName: 'api', source: { kind: 'main', worktreeId: '/repo' },
        artifacts: [{ kind: 'proposal', relativePath: 'openspec/changes/api/proposal.md' }],
      },
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.artifacts.api).toMatchObject({ ok: true })
    // A late push for another change lands under its own key and never
    // overwrites the selected change's enumeration.
    store.applyArtifacts({
      type: 'team-plan-workspace-artifacts', teamPath: '/repo', planId: 'p1', changeName: 'web',
      view: { ok: false, state: 'missing', message: 'stale' },
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.artifacts.api).toMatchObject({ ok: true })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.artifacts.web).toMatchObject({ ok: false })
    // Another plan's enumeration is dropped; so is another team's.
    store.applyArtifacts({
      type: 'team-plan-workspace-artifacts', teamPath: '/repo', planId: 'other', changeName: 'api',
      view: { ok: false, state: 'missing', message: 'x' },
    })
    store.applyArtifacts({
      type: 'team-plan-workspace-artifacts', teamPath: '/elsewhere', planId: 'p1', changeName: 'api',
      view: { ok: false, state: 'missing', message: 'x' },
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.artifacts.api).toMatchObject({ ok: true })
    // Selecting another plan resets the view, enumerations included.
    store.open('/repo', 'p2')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.artifacts).toEqual({})
  })
})

describe('commands', () => {
  test('a result settles its request; a refusal names the error and the command that earned it; unknown requests are dropped', () => {
    const store = useTeamPlanWorkspaceStore.getState()
    store.open('/repo', 'p1')
    store.begin('/repo', 'r1', 'ref-add')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.pending).toEqual({ r1: { command: 'ref-add', target: null } })
    useTeamPlanWorkspaceStore.getState().applyResult({
      type: 'team-plan-workspace-result', teamPath: '/repo', requestId: 'r1', replayed: false,
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.pending).toEqual({})
    // A Remove names the reference it removes: the pending value carries it (table P row P10).
    store.begin('/repo', 'r2', 'ref-remove', 'x')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.pending).toEqual({ r2: { command: 'ref-remove', target: 'x' } })
    useTeamPlanWorkspaceStore.getState().applyResult({
      type: 'team-plan-workspace-result', teamPath: '/repo', requestId: 'r2', error: 'Reference not found: nope',
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.error).toContain('not found')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.errorCommand).toBe('ref-remove')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.pending).toEqual({})
    // A late duplicate settles nothing.
    useTeamPlanWorkspaceStore.getState().applyResult({
      type: 'team-plan-workspace-result', teamPath: '/repo', requestId: 'ghost', error: 'late',
    })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.error).not.toContain('late')
  })

  test('reconnect clears pending commands without inventing results', () => {
    useTeamPlanWorkspaceStore.getState().open('/repo', 'p1')
    useTeamPlanWorkspaceStore.getState().begin('/repo', 'r1', 'ref-remove', 'x')
    useTeamPlanWorkspaceStore.getState().reconnected('/repo')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.pending).toEqual({})
  })

  test('the Add form arms one command id on open, reuses it for an unchanged payload, and mints one after an edit or a reopen', () => {
    const store = useTeamPlanWorkspaceStore.getState()
    store.open('/repo', 'p1')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.refAdd).toBeNull()
    store.armRefAdd('/repo')
    const armed = useTeamPlanWorkspaceStore.getState().views['/repo']?.refAdd
    expect(armed).toMatchObject({ payload: null, requestId: null })
    const first = useTeamPlanWorkspaceStore.getState().refAddCommand('/repo', '{"label":"a"}', 'r1')
    expect({ first, armed: armed?.commandId }).toEqual({ first: armed!.commandId, armed: armed!.commandId })
    // The same payload again (a retry after a refusal) reuses the id.
    const again = useTeamPlanWorkspaceStore.getState().refAddCommand('/repo', '{"label":"a"}', 'r2')
    expect(again).toBe(armed!.commandId)
    // An edit is a new command: the server refuses a reused id whose payload differs.
    const edited = useTeamPlanWorkspaceStore.getState().refAddCommand('/repo', '{"label":"b"}', 'r3')
    expect(edited).not.toBe(armed!.commandId)
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.refAdd).toEqual({ commandId: edited, payload: '{"label":"b"}', requestId: 'r3' })
    // A reopen arms a command of its own, and takes the form's own refusal with it.
    useTeamPlanWorkspaceStore.getState().begin('/repo', 'r4', 'ref-add')
    useTeamPlanWorkspaceStore.getState().applyResult({ type: 'team-plan-workspace-result', teamPath: '/repo', requestId: 'r4', error: 'Nope' })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.errorCommand).toBe('ref-add')
    useTeamPlanWorkspaceStore.getState().disarmRefAdd('/repo')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']).toMatchObject({ refAdd: null, error: null, errorCommand: null })
    store.armRefAdd('/repo')
    const reopened = useTeamPlanWorkspaceStore.getState().views['/repo']?.refAdd
    expect(reopened).toMatchObject({ payload: null, requestId: null })
    expect(reopened!.commandId).not.toBe(armed!.commandId)
    expect(reopened!.commandId).not.toBe(edited)
    // Another command's refusal is not the form's: closing the form leaves it.
    useTeamPlanWorkspaceStore.getState().begin('/repo', 'r5', 'ref-remove', 'x')
    useTeamPlanWorkspaceStore.getState().applyResult({ type: 'team-plan-workspace-result', teamPath: '/repo', requestId: 'r5', error: 'Gone' })
    useTeamPlanWorkspaceStore.getState().disarmRefAdd('/repo')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']).toMatchObject({ refAdd: null, error: 'Gone', errorCommand: 'ref-remove' })
  })

  test('a successful Add retires the armed command; one sent from a form closed meanwhile leaves the reopened form its own', () => {
    const store = useTeamPlanWorkspaceStore.getState()
    store.open('/repo', 'p1')
    store.armRefAdd('/repo')
    const first = useTeamPlanWorkspaceStore.getState().refAddCommand('/repo', '{"label":"a"}', 'r1')
    store.begin('/repo', 'r1', 'ref-add')
    // The form closes while its Add is in flight, then opens again.
    store.disarmRefAdd('/repo')
    store.armRefAdd('/repo')
    const second = useTeamPlanWorkspaceStore.getState().views['/repo']?.refAdd?.commandId
    store.applyResult({ type: 'team-plan-workspace-result', teamPath: '/repo', requestId: 'r1', replayed: false })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.refAdd?.commandId).toBe(second)
    // The reopened form's own Add succeeds: its armed command goes.
    useTeamPlanWorkspaceStore.getState().refAddCommand('/repo', '{"label":"b"}', 'r2')
    store.begin('/repo', 'r2', 'ref-add')
    store.applyResult({ type: 'team-plan-workspace-result', teamPath: '/repo', requestId: 'r2', replayed: false })
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.refAdd).toBeNull()
    expect(first).not.toBe(second)
  })

  test('workspacePending reads only the command asked for — for Remove, only the request naming that reference', () => {
    const store = useTeamPlanWorkspaceStore.getState()
    store.open('/repo', 'p1')
    store.begin('/repo', 'r1', 'ref-add')
    store.begin('/repo', 'r2', 'ref-remove', 'x')
    const view = useTeamPlanWorkspaceStore.getState().views['/repo']!
    expect({
      add: workspacePending(view, 'ref-add'), removeX: workspacePending(view, 'ref-remove', 'x'), removeY: workspacePending(view, 'ref-remove', 'y'),
    }).toEqual({ add: true, removeX: true, removeY: false })
  })
})

describe('view state', () => {
  test('expansion toggles, selection, document, and filter live client-side', () => {
    useTeamPlanWorkspaceStore.getState().open('/repo', 'p1')
    const store = useTeamPlanWorkspaceStore.getState()
    store.toggleExpanded('/repo', 'api')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.expanded).toEqual(['api'])
    store.toggleExpanded('/repo', 'api')
    expect(useTeamPlanWorkspaceStore.getState().views['/repo']?.expanded).toEqual([])
    store.selectChange('/repo', 'api')
    store.openDocument('/repo', { worktreeId: '/repo', relativePath: 'docs/architecture.md' })
    store.setFilter('/repo', 'blocked')
    const view = useTeamPlanWorkspaceStore.getState().views['/repo']!
    expect(view.selectedChange).toBe('api')
    expect(view.selectedDocument).toEqual({ worktreeId: '/repo', relativePath: 'docs/architecture.md' })
    expect(view.filter).toBe('blocked')
  })
})
