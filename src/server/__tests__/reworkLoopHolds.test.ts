// Plan holds and pauses in the bottleneck assessment's input
// (rework-loop-metrics D1, Lead disposition note-080aff1b): dated hold and
// pause endpoints read before `to`; a whole-plan hold, which has no change
// rows, covers every change of its plan; a changes-scoped hold covers only
// its changes; the stage metrics keep their own (change-row) hold input.
// Holds and pauses are written by the real HoldStore and PauseStore with a
// controlled clock; the task's plan link is set by SQL (production fixes it
// at creation from an approved plan, which this fixture does not build).
import { afterAll, expect, test } from 'bun:test'
import { HoldStore } from '../plans/revisionControl/holdStore'
import { PauseStore } from '../plans/revisionControl/pauseStore'
import { prepareBottlenecks } from '../metrics/stages/activeView'
import { DAY, ReworkWorld, TEAM, iso, ms, removeWorlds } from './helpers/reworkLoopWorld'

afterAll(removeWorlds)

const PLAN = 'plan-1'

function planWorld() {
  const w = new ReworkWorld()
  let clock = ms('00:00')
  const now = () => new Date(clock)
  const holds = new HoldStore(w.db.db, now)
  const pauses = new PauseStore(w.db.db, now)
  const at = <T>(time: string, write: () => T): T => { clock = ms(time); return write() }
  /** A task of `change`, active through a turn at 08:30. */
  const task = (change: string) => {
    const t = w.task('08:00', change)
    w.db.db.prepare('UPDATE team_tasks SET plan_id = ?, plan_change = ? WHERE id = ?').run(PLAN, change, t.id)
    w.turn(t.id, '08:30')
    return t
  }
  const hold = (time: string, scope: 'plan' | 'changes', changes: string[]) => at(time, () => holds.insert({
    teamId: TEAM, planId: PLAN, scope, rationale: 'r', deadline: '2099-01-01T00:00:00.000Z', cites: null, commandId: `hold-${time}-${scope}`, changes,
  }))
  const release = (time: string, holdId: string, changes: string[] = []) =>
    at(time, () => holds.release({ teamId: TEAM, holdId, changes, reason: 'done', commandId: `release-${time}-${changes.join()}` }))
  return { w, task, hold, release, pauses, at }
}

const read = (w: ReworkWorld, to: string) => prepareBottlenecks(w.read('1d', to).inputs, ms(to) - DAY, ms(to))
const legacyHold = (w: ReworkWorld, to: string) =>
  w.read('1d', to).metrics.metrics.find(m => m.id === 'stage_elapsed_hours')!.breakdown!.find(r => r.key === 'hold')?.value ?? 0

test('dated change-hold and pause endpoints: 3 hold hours read at noon before and after the later writes, 4 by 16:00', () => {
  const { w, task, hold, release, pauses, at } = planWorld()
  task('c1')
  const h = hold('09:00', 'changes', ['c1', 'c2'])
  release('12:00', h.id, ['c1'])
  const pause = at('10:00', () => pauses.insert({ teamId: TEAM, planId: PLAN, executionId: 'exec', holdId: h.id, deadline: '2099-01-01T00:00:00.000Z',
    note: null, commandId: 'pause' }, [{ change: 'c1', stage: 'attempt', attemptId: 'attempt-1', assignmentId: 'assignment-1', holderSession: null }]))
  const noon = read(w, '12:00')
  expect(noon.elapsed.hold).toBe(3)
  at('13:00', () => pauses.recordDecision({ pauseId: pause.id, change: 'c1', decision: 'continue', detail: {}, commandId: 'decide' }))
  at('14:00', () => pauses.closeIfDecided(pause.id))
  release('14:00', h.id, ['c2'])
  expect(w.db.db.prepare('SELECT decided_at FROM plan_pause_targets WHERE pause_id = ?').get(pause.id)).toEqual({ decided_at: iso('13:00') })
  expect(read(w, '12:00')).toEqual(noon)
  // Hold 09:00–12:00 and pause 10:00–13:00 (its decision before its close): four hours.
  expect(read(w, '16:00').elapsed.hold).toBe(4)
  w.close()
})

test('a whole-plan hold covers every change of the plan; a changes-scoped hold narrows to its changes; the stage metrics keep change rows only', () => {
  const { w, task, hold, release } = planWorld()
  task('c1')
  task('c2')
  const whole = hold('09:00', 'plan', [])
  expect(w.db.db.prepare('SELECT COUNT(*) AS n FROM plan_hold_changes WHERE hold_id = ?').get(whole.id)).toEqual({ n: 0 })
  const narrow = hold('13:00', 'changes', ['c2'])
  const early = read(w, '11:00')
  release('12:00', whole.id)
  release('15:00', narrow.id)
  // Both tasks: 09:00–12:00 under the whole-plan hold; c2 alone also 13:00–15:00.
  const p = read(w, '16:00')
  expect(p.elapsed.hold).toBe(3 + 3 + 2)
  expect(p.activeCount).toBe(2)
  // An earlier read is unchanged by the later releases.
  expect(read(w, '11:00')).toEqual(early)
  expect(early.elapsed.hold).toBe(2 + 2)
  // The stage metrics' input is unchanged: only the change row's two hours.
  expect(legacyHold(w, '16:00')).toBe(2)
  w.close()
})
