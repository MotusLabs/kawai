// plan-lead-delegation D1: content without a delegation hashes exactly as
// before. The literals were computed by the base build (8732b31d) over the
// same input, so a normalization that writes `delegate: {}` or `false`, or
// reorders the content, fails here.
import { describe, expect, test } from 'bun:test'
import { normalizePlanContent } from '../../shared/plans'
import { hashPlanRevision } from '../plans/planHash'

const PRE_CHANGE_INPUT = {
  goal: 'Durable plans the owner approves', successCriteria: ['A plan survives a restart'], nonGoals: ['Execution'], approach: 'Mirror the strategy module',
  alignment: { statement: 'Serves durable records', refs: [] },
  changes: [
    { change: 'api', dependsOn: [], group: 'middle-devs', acceptance: ['API lands'], extraChecks: [], guidance: '' },
    { change: 'ui', dependsOn: ['api'], group: 'middle-devs', acceptance: [], extraChecks: [], guidance: 'Use the store' },
  ],
  acceptanceRules: [], extraChecks: [], landing: { mode: 'direct' },
  roles: [{ group: 'middle-devs', profiles: ['default'] }, { group: 'reviewers', profiles: [] }, { group: 'lead', profiles: [] }],
  reviewGroup: 'reviewers', leadGroup: 'lead',
}
const PIN = { strategyId: 'strategy-1', revision: 2, hash: 'abc' }
/** Computed by the base build at 8732b31d. */
const BASE_HASH_WITH_PIN = 'adbb021f4f0af8f8f96f0968727ba290eaa78b81702b6942565cbade499fc28e'
const BASE_HASH_NO_PIN = '192de26c06354d2758c5a56bcda0d0fdbaea03ec297e0253938bc364d742363c'

describe('delegate leaves earlier hashes alone (D1)', () => {
  // @covers: plan-delegation › Plan content may delegate to the Lead role › Earlier revisions keep their hash
  test('a pre-change revision normalizes without a delegation and keeps its base hash', () => {
    const content = normalizePlanContent(PRE_CHANGE_INPUT)
    expect(content).not.toHaveProperty('delegate')
    expect(hashPlanRevision(content, PIN)).toBe(BASE_HASH_WITH_PIN)
    expect(hashPlanRevision(content, null)).toBe(BASE_HASH_NO_PIN)
  })

  test('every switch off hashes as absent; any switch on changes the hash', () => {
    expect(hashPlanRevision(normalizePlanContent({ ...PRE_CHANGE_INPUT, delegate: { start: false, deliveryDecisions: false } }), PIN)).toBe(BASE_HASH_WITH_PIN)
    expect(hashPlanRevision(normalizePlanContent({ ...PRE_CHANGE_INPUT, delegate: { start: true } }), PIN)).not.toBe(BASE_HASH_WITH_PIN)
  })
})
