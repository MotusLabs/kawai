// Codex observations over the package's turn finalization
// (process-workflow-observability D8, 10.2), through Kawai's production
// manager with only the app-server spawn and capacity clock replaced
// (helpers/codexCapacityManager.ts). With `codex-capacity-retry` attempts
// present the adapter observes one logical turn: one turn_ended and one usage
// observation whose tokens are the logical turn's cumulative total, never one
// per attempt, and no limit fact. A following ordinary turn's usage is the
// delta of the thread's cumulative totals. The capacity failure cools no
// shared-login sibling.
import { afterEach, expect, test } from 'bun:test'
import { until } from './codexDriverHarness'
import { capacityManager, type CapacityManager } from './helpers/codexCapacityManager'

let h: CapacityManager | null = null
afterEach(async () => {
  await h?.cleanup()
  h = null
})

const breakdown = (input: number, output: number) => ({ inputTokens: input, cachedInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0, totalTokens: input + output })
const tokens = (turnId: string, total: [number, number], last: [number, number]) =>
  ({ turnId, tokenUsage: { total: breakdown(...total), last: breakdown(...last), modelContextWindow: 200_000 } })
const failed = (turnId: string) => ({ turn: { id: turnId, status: 'failed', items: [], error: { message: 'over capacity', codexErrorInfo: 'serverOverloaded', additionalDetails: null } } })
const completed = (turnId: string) => ({ turn: { id: turnId, status: 'completed', error: null, items: [{ type: 'agentMessage', id: `m-${turnId}`, text: 'ok' }] } })

async function bind(s: CapacityManager, request: { id: number }, attempt: string) {
  s.server.reply(request.id, { turn: { id: attempt, status: 'inProgress', items: [], error: null } })
  s.server.notify('turn/started', { turn: { id: attempt, status: 'inProgress', items: [], error: null } })
  await s.server.flush()
}

const rows = (s: CapacityManager, kind: string) => s.manager.observations.store.forTeam(s.teamId).filter(r => r.kind === kind && r.sessionId === s.id)
const status = (s: CapacityManager) => s.manager.getSnapshot(s.id)?.status

test('capacity-retry attempts fold into one logical turn: one turn end, one usage of the cumulative total, no limit; the next turn is a delta', async () => {
  h = await capacityManager()
  const s = h
  expect((await s.manager.send(s.id, 'Run the migrations')).ok).toBe(true)
  await until(() => s.server.turnStarts().length === 1)
  await bind(s, s.server.turnStarts()[0]!, 'a1')
  s.server.notify('thread/tokenUsage/updated', tokens('a1', [100, 10], [100, 10]))
  s.server.notify('turn/completed', failed('a1'))
  await until(() => s.clock.pending === 1)
  s.clock.advance(Math.min(...[...s.clock.timers.values()].map(t => t.at)) - s.clock.now)
  await until(() => s.server.turnStarts().length === 2)
  await bind(s, s.server.turnStarts()[1]!, 'a2')
  s.server.notify('thread/tokenUsage/updated', tokens('a2', [160, 25], [60, 15]))
  s.server.notify('turn/completed', completed('a2'))
  await until(() => status(s) === 'waiting')
  s.manager.observations.reconcile.run()
  await until(() => rows(s, 'usage').length === 1)

  expect(rows(s, 'turn_ended')).toHaveLength(1)
  expect(rows(s, 'turn_ended')[0]!.data).toMatchObject({ outcome: 'success', usageAvailable: true })
  expect(rows(s, 'usage').map(r => [r.data.input, r.data.output])).toEqual([[160, 25]])
  // A model capacity failure is not a limit: no limit fact, no shared-login cooldown.
  expect(s.manager.limitEvents.forProvider(s.homeProvider)).toEqual([])
  expect(s.manager.limitEvents.cooldownFor('codex-fast', s.homeProvider).until).toBeNull()

  // The next ordinary turn on the same thread reports cumulative totals; its usage is the delta.
  expect((await s.manager.send(s.id, 'And the seeds')).ok).toBe(true)
  await until(() => s.server.turnStarts().length === 3)
  await bind(s, s.server.turnStarts()[2]!, 'b1')
  s.server.notify('thread/tokenUsage/updated', tokens('b1', [260, 40], [100, 15]))
  s.server.notify('turn/completed', completed('b1'))
  await until(() => status(s) === 'waiting')
  s.manager.observations.reconcile.run()
  await until(() => rows(s, 'usage').length === 2)
  expect(rows(s, 'turn_ended')).toHaveLength(2)
  expect(rows(s, 'usage').map(r => [r.data.input, r.data.output])).toEqual([[160, 25], [100, 15]])
})
