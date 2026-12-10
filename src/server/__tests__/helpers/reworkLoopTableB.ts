// Table B's fixture (rework-loop-metrics design, "Acceptance oracles"): a
// live 7-day read ending at END, written through the production stores
// (`ReworkWorld`), every assignment delivered at its claim, sequential, never
// parked:
// - 43 tasks created 33 days before END and blocked 32 days before it, open
//   at the read, with no event in the window: 7,224 h of dependency;
// - 8 tasks of type A, created 80 h before END: execution sent at creation and
//   delivered 15 h later (unknown), its result 35 h after (execution), a review
//   queued 10 h and running 5 h to its findings, then blocked to END (15 h);
// - 4 tasks of type B, created 90 h before END: unknown 20 h, execution 30 h,
//   review queued 10 h and running 10 h, then a fix delivered at its dispatch
//   and running 20 h to END.
// Variant `B3`: type A's execution runs 25 h and its block 25 h. Variant
// `overlap`: one type B task's fix is delivered 5 h before its review's
// findings, so fix time overlaps review-running.
import { DAY, HOUR, ReworkWorld } from './reworkLoopWorld'

export const TABLE_B_END = Date.parse('2026-11-30T00:00:00.000Z')

export interface TableB {
  w: ReworkWorld
  idle: string[]
  typeA: string[]
  typeB: string[]
}

export function tableB(variant: 'B1' | 'B3' | 'overlap' = 'B1', options: { idle?: number; typeA?: number; typeB?: number } = {}): TableB {
  const w = new ReworkWorld()
  const h = (hours: number) => TABLE_B_END - hours * HOUR
  const out: TableB = { w, idle: [], typeA: [], typeB: [] }
  for (let i = 0; i < (options.idle ?? 43); i++) {
    const task = w.task(TABLE_B_END - 33 * DAY, `idle-${i}`)
    w.status(task.id, 'blocked', TABLE_B_END - 32 * DAY)
    out.idle.push(task.id)
  }
  // Type A: the result at `done` hours before END; review queued 10 h, running 5 h; blocked from its findings.
  const done = variant === 'B3' ? 40 : 30
  for (let i = 0; i < (options.typeA ?? 8); i++) {
    const task = w.task(h(80), `A-${i}`)
    const execution = w.dispatch(task.id, h(80))
    w.claimDeliver(execution.messageId, h(65))
    const result = w.result(task.id, h(done))
    const review = w.dispatch(task.id, h(done), 'review', result.id)
    w.claimDeliver(review.messageId, h(done - 10), 'rev')
    w.textFindings(task.id, result.id, review.id, h(done - 15))
    w.status(task.id, 'blocked', h(done - 15))
    out.typeA.push(task.id)
  }
  for (let i = 0; i < (options.typeB ?? 4); i++) {
    const task = w.task(h(90), `B-${i}`)
    const execution = w.dispatch(task.id, h(90))
    w.claimDeliver(execution.messageId, h(70))
    const result = w.result(task.id, h(40))
    const review = w.dispatch(task.id, h(40), 'review', result.id)
    w.claimDeliver(review.messageId, h(30), 'rev')
    const fixAt = variant === 'overlap' && i === 0 ? h(25) : h(20)
    const fix = w.dispatch(task.id, fixAt, 'fix', result.id)
    w.claimDeliver(fix.messageId, fixAt)
    w.textFindings(task.id, result.id, review.id, h(20))
    out.typeB.push(task.id)
  }
  return out
}
