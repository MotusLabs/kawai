// Table F and property P2 of team-workspace-redesign/design.md (D4): the
// flow strip's stage mapping, bottleneck rule (count ≥ 2, then the older
// oldest row, then the earlier stage; Accept never), Accept's human waits,
// and the rework / stuck split, over the pure `flowStrip`.
import { describe, expect, test } from 'bun:test'
import type { TeamTaskStage } from '../../shared/teamWorkspace'
import { FLOW_STAGES, flowStrip, type FlowRow, type FlowStage } from '../../shared/flowStrip'
import { propertyCases } from './helpers/propertyCases'

const NOW = new Date('2026-10-14T12:00:00.000Z')
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString()
let seq = 0
const rows = (stage: TeamTaskStage | null, count: number, hours = 1, extra: Partial<FlowRow> = {}): FlowRow[] =>
  Array.from({ length: count }, () => ({ id: `t${++seq}`, stage, stageSince: ago(hours), reworkRounds: 0, requiresHuman: false, ...extra }))
const strip = (input: FlowRow[], threshold = 3, acks: Record<string, number> = {}) =>
  flowStrip(input, NOW, { reworkAlertRounds: threshold, ackedRounds: row => acks[row.id] ?? null })
const counts = (model: ReturnType<typeof strip>) => model.stages.map(cell => cell.count)

describe('F — flow strip', () => {
  type Row = [id: string, input: () => FlowRow[], bottleneck: FlowStage | null, you: number, rework: number, stuck: number, threshold?: number, acked?: boolean]
  const TABLE: Row[] = [
    ['F1', () => [], null, 0, 0, 0],
    ['F2', () => rows('implementing', 1), null, 0, 0, 0],
    ['F3', () => [...rows('implementing', 3, 6), ...rows('in-review', 1)], 'writing', 0, 0, 0],
    ['F4', () => [...rows('unstarted', 2, 24), ...rows('implementing', 2, 6)], 'planning', 0, 0, 0],
    ['F5', () => [...rows('in-review', 2, 3), ...rows('ready-for-qa', 2, 3)], 'review', 0, 0, 0],
    ['F6', () => [...rows('awaiting-acceptance', 2, 1, { requiresHuman: true }), ...rows('awaiting-acceptance', 2)], null, 2, 0, 0],
    ['F7', () => rows('fixes-requested', 2, 1, { reworkRounds: 1 }), 'writing', 0, 2, 0],
    ['F8', () => rows('in-review', 1, 1, { reworkRounds: 2 }), null, 0, 1, 0],
    ['F9', () => rows('in-review', 1, 1, { reworkRounds: 3 }), null, 0, 0, 1],
    ['F10', () => rows('in-review', 1, 1, { reworkRounds: 3 }), null, 0, 1, 0, 4],
    ['F11', () => rows(null, 1, 1, { reworkRounds: 4 }), null, 0, 0, 0],
    ['F12', () => rows('awaiting-acceptance', 1, 1, { reworkRounds: 3, requiresHuman: true }), null, 1, 1, 0],
    ['F13', () => rows('in-review', 1, 1, { reworkRounds: 3 }), null, 0, 1, 0, 3, true],
    ['F14', () => rows('ready-for-qa', 1, 1, { reworkRounds: 3 }), null, 0, 1, 0],
  ]
  const check = (id: string) => {
    const [, input, bottleneck, you, rework, stuck, threshold = 3, acked = false] = TABLE.find(row => row[0] === id)!
    const given = input()
    const acks = acked ? Object.fromEntries(given.map(row => [row.id, row.reworkRounds])) : {}
    const model = strip(given, threshold, acks)
    expect([id, model.bottleneck, model.waitingOnYou, model.rework.length, model.stuck.length]).toEqual([id, bottleneck, you, rework, stuck])
  }
  test('F1: no rows: no bottleneck, You 0, rework 0 / stuck 0', () => check('F1'))
  test('F2: one implementing row is no bottleneck (count below 2)', () => check('F2'))
  // @covers: team-workspace › The task flow strip shows where work piles up › Writing is the bottleneck
  test('F3: three implementing rows and one in review: Writing is the bottleneck', () => check('F3'))
  test('F4: Planning and Writing tie on count: the older Planning is the bottleneck', () => check('F4'))
  test('F4: on a count tie age decides before stage order: an older Writing beats the earlier Planning', () => {
    const model = strip([...rows('unstarted', 2, 6), ...rows('implementing', 2, 24)])
    expect(model.bottleneck).toBe('writing')
  })
  test('F5: Review and QA tie on count and age: the earlier stage, Review, is the bottleneck', () => check('F5'))
  // @covers: team-workspace › The task flow strip shows where work piles up › Acceptance waits are the human's, not a bottleneck
  test('F6: four rows awaiting acceptance, two requiring the human: no bottleneck, You 2', () => check('F6'))
  // @covers: team-workspace › The task flow strip shows where work piles up › Stages map to workflow
  test('F7: two fixes-requested rows count as Writing, the bottleneck, and both are in rework', () => check('F7'))
  test('F8: two rounds under threshold 3: in rework, not stuck', () => check('F8'))
  test('F9: three rounds at threshold 3: stuck', () => check('F9'))
  test('F10: three rounds under threshold 4: in rework, not stuck', () => check('F10'))
  test('F11: a closed row with four rounds counts nowhere', () => check('F11'))
  test('F12: an acceptance wait with three rounds requiring the human: You 1, in rework, not stuck', () => check('F12'))
  test('F13: three rounds acknowledged at 3: in rework, not stuck', () => check('F13'))
  test('F14: a ready-for-QA row with three rounds: in rework, not stuck', () => check('F14'))
  test('every F row has its own test', () => { expect(TABLE.map(row => row[0])).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'F13', 'F14']) })

  test('stages map as D4 says, each with its count and oldest stageSince; closed rows count nowhere', () => {
    const model = strip([...rows('unstarted', 1, 5), ...rows('implementing', 1, 2), ...rows('fixes-requested', 1, 9), ...rows('in-review', 1),
      ...rows('ready-for-qa', 1), ...rows('awaiting-acceptance', 1), ...rows(null, 2)])
    expect(model.stages.map(cell => cell.stage)).toEqual(['planning', 'writing', 'review', 'qa', 'accept'])
    expect(counts(model)).toEqual([1, 2, 1, 1, 1])
    expect(model.stages[1]!.oldestSince).toBe(ago(9))
    expect(strip([]).stages.every(cell => cell.oldestSince === null)).toBe(true)
  })
})

describe('P2 — strip conservation', () => {
  const CASES = 400
  const STAGES: Array<TeamTaskStage | null> = ['unstarted', 'implementing', 'fixes-requested', 'in-review', 'ready-for-qa', 'awaiting-acceptance', null]
  test('P2: stage counts sum to the rows with a stage; rework + stuck equals the open rows with rounds (seed 0xf10e, 400 cases)', () => {
    let state = 0xf10e
    const next = (bound: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % bound }
    for (let k = 0; k < propertyCases(CASES); k++) {
      const threshold = 2 + next(9)
      const input: FlowRow[] = Array.from({ length: next(12) }, (_, index) => ({
        id: `r${index}`, stage: STAGES[next(STAGES.length)]!, stageSince: ago(next(72)), reworkRounds: next(7), requiresHuman: next(2) === 1,
      }))
      const acks = Object.fromEntries(input.filter(() => next(3) === 0).map(row => [row.id, next(7)]))
      const model = strip(input, threshold, acks)
      const open = input.filter(row => row.stage !== null)
      expect([k, counts(model).reduce((a, b) => a + b, 0)]).toEqual([k, open.length])
      expect([k, model.rework.length + model.stuck.length]).toEqual([k, open.filter(row => row.reworkRounds > 0).length])
      // The bottleneck, when named, is a Planning…QA stage holding at least two rows and the most of them.
      if (model.bottleneck !== null) {
        const cell = model.stages.find(entry => entry.stage === model.bottleneck)!
        expect([k, model.bottleneck !== 'accept', cell.count >= 2]).toEqual([k, true, true])
        expect(model.stages.filter(entry => entry.stage !== 'accept').every(entry => entry.count <= cell.count)).toBe(true)
      } else {
        expect(model.stages.filter(entry => entry.stage !== 'accept').every(entry => entry.count < 2)).toBe(true)
      }
      expect(FLOW_STAGES.length).toBe(5)
    }
  })
})
