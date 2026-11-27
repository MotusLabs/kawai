// The morning summary's five E13 buckets (team-workspace, carried by
// team-workspace-redesign): one item each from a submitted result, a cap
// wait, an open approval, an uncertain delivery, and a result-less turn; an
// answered approval leaves on recompute; a restart keeps the durable buckets
// while capacity waits list only what the running server observes again.
import { describe, expect, test } from 'bun:test'
import type { ChatPendingRequest } from '../../shared/chat'
import type { TeamMessage, WaitingReason } from '../../shared/team'
import type { ChatSessionRecord } from '../db'
import { morningSummary } from '../team/workspaceSummary'

const record = (overrides: Partial<ChatSessionRecord> = {}): ChatSessionRecord => ({
  sessionId: 'chat-1',
  name: 'Dev one',
  projectPath: '/repo',
  sdkSessionId: null,
  status: 'waiting',
  createdAt: '2026-10-14T00:00:00Z',
  lastActivityAt: '2026-10-14T01:00:00Z',
  ...overrides,
})

const approval = (overrides: Partial<Extract<ChatPendingRequest, { kind: 'approval' }>> = {}): ChatPendingRequest => ({
  kind: 'approval',
  requestId: 'req-1',
  tool: 'Bash',
  input: { command: 'ls' },
  at: '2026-10-14T06:00:00Z',
  ...overrides,
})

const message = (overrides: Partial<TeamMessage> = {}): TeamMessage => ({
  id: 'msg-1',
  teamId: 'team',
  toKind: 'group',
  toId: 'devs',
  fromKind: 'agent',
  fromSession: 'chat-9',
  fromGroup: 'leads',
  originPath: '/repo',
  priority: 'normal',
  tags: [],
  threadId: 'th-1',
  inReplyTo: null,
  hop: 1,
  body: 'Please review',
  state: 'queued',
  claimedBy: null,
  claimedAt: null,
  deliverAt: null,
  createdAt: '2026-10-14T05:00:00Z',
  pushedAt: null,
  deliveredAt: null,
  reason: null,
  possibleDuplicate: false,
  attachThread: false,
  taskId: null,
  taskRevision: null,
  claimCommit: null,
  parkedUntil: null,
  parkCount: 0,
  resumeMessageId: null,
  handoff: null,
  excludedProfile: null,
  ...overrides,
})

const reason = (blocker: WaitingReason['blocker']): WaitingReason => ({ blocker, others: [] })

describe('morningSummary — the five E13 buckets', () => {
  const now = '2026-10-14T12:00:00Z'
  const input = () => ({
    now,
    sessions: [{ record: record({ name: 'Dev one' }), requests: [approval({ at: '2026-10-14T08:00:00Z' })] }],
    messages: [message({ id: 'unc-1', state: 'uncertain' })],
    messageEvents: (id: string) => id === 'unc-1' ? [{ kind: 'held-uncertain', createdAt: '2026-10-14T07:00:00Z' }] : [],
    waiting: { 'wait-1': reason({ kind: 'worktree-occupied', counts: { live: 1, cap: 1 }, detail: '/wt' }) },
    turnEnds: [{ sessionId: 'chat-1', taskId: 'task-1', at: '2026-10-14T09:00:00Z' }],
    nameOf: (id: string) => `Name of ${id}`,
    // chat-1 submitted nothing; the result is another session's.
    hasResult: () => false, outboundCounts: { allowed: 0, unknown: 0, violations: 0 },
    results: [{ resultId: 'r1', taskId: 'task-2', taskTitle: 'Export', submitter: 'Name of chat-2', accepted: false }],
  })
  const counts = (sum: ReturnType<typeof morningSummary>) => ({
    completedResults: sum.completedResults.items.length, capacityWaits: sum.capacityWaits.items.length,
    approvals: sum.approvals.items.length, uncertainDeliveries: sum.uncertainDeliveries.items.length,
    finishedTurnsWithoutResult: sum.finishedTurnsWithoutResult.items.length,
  })

  // @covers: team-workspace › The morning summary groups the interval's outcomes › Each bucket is populated (E13)
  test('a submitted result, a cap wait, an open approval, an uncertain delivery, and a result-less turn fill one item each', () => {
    expect(counts(morningSummary(input()))).toEqual({
      completedResults: 1, capacityWaits: 1, approvals: 1, uncertainDeliveries: 1, finishedTurnsWithoutResult: 1,
    })
  })

  // @covers: team-workspace › The morning summary groups the interval's outcomes › Resolved items leave the buckets (E13)
  test('an answered approval leaves the recomputed summary; the other buckets keep theirs', () => {
    const answered = morningSummary({ ...input(), sessions: [{ record: record({ name: 'Dev one' }), requests: [] }] })
    expect(answered.approvals.items).toEqual([])
    expect(counts(answered)).toEqual({
      completedResults: 1, capacityWaits: 1, approvals: 0, uncertainDeliveries: 1, finishedTurnsWithoutResult: 1,
    })
  })

  // @covers: team-workspace › The morning summary groups the interval's outcomes › A restart keeps durable buckets (E13)
  test('after a restart completed results and uncertain deliveries are still listed; capacity waits only as observed again', () => {
    const before = morningSummary(input())
    // A restart loses the runtime waits map; the durable rows are read again.
    const after = morningSummary({ ...input(), waiting: {} })
    expect(after.completedResults.items).toEqual(before.completedResults.items)
    expect(after.uncertainDeliveries.items).toEqual(before.uncertainDeliveries.items)
    expect(after.capacityWaits).toEqual({ items: [], runtimeOnly: true })
  })
})
