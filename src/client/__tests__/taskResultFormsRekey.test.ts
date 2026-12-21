// D1/B7: a view's bound handoff travels even when the presentation winner
// has no form for its task. Its unsent forms follow the presentation rule.
import { afterEach, expect, test } from 'bun:test'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import { K, M, resetTaskViews, resultFrame, store, view } from './support/teamTaskRekeyFixtures'

afterEach(() => {
  resetTaskViews()
  clearTeamKeyAliases()
})

test('a losing view keeps its bound handoff for another task and drops its unsent forms', () => {
  store().open(K, 'A')
  store().open(M, 'B')
  const handoff = { kind: 'review' as const, resultId: 'R2', openedOver: null,
    request: { target: 'reviewers', worker: '', instructions: 'Check the header', expectedResponse: '' } }
  store().setAccepting(M, 'B', { resultId: 'R2', reason: 'Unsent' })
  store().setResultHandoff(M, 'B', handoff)
  store().begin(M, 'review', 'handoff:review:R2')
  rekeyTeamViewsForTests(M, K)
  expect(view().selectedTaskId).toBe('A')
  expect(view().resultForms).toEqual({ B: { accepting: null, handoff } })
  expect(view().detached).toEqual({})
  store().setResultHandoff(K, 'B', null)
  expect(view().resultForms?.B?.handoff).toEqual(handoff)
  store().applyResult(resultFrame('review', { error: 'Try again' }))
  store().setResultHandoff(K, 'B', null)
  expect(view().resultForms).toEqual({})
})
