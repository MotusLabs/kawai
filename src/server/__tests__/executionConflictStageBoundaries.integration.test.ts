import { expect, test } from 'bun:test'
import { conflictReads } from '../plans/execution/conflictProof'
import { createConflictMatrixWorld, openConflictMatrixCase } from './executionConflictMatrixHarness'
import { createMatrixBench, greenChecks, originHead, removeMatrixWorld } from './executionMatrixHarness'
import { createIntegrationBench } from './integrationMatrixHarness'
import { createPromotionBench, twoLandings } from './promotionMatrixHarness'

test('P5: post-landing CI runs on the recorded merge SHA without probing a PR conflict', async () => {
  const matrix = await createConflictMatrixWorld()
  try {
    const c = await openConflictMatrixCase(matrix, 'post-landing-evidence', undefined, true)
    try {
      const { teamId } = matrix.world.team
      const planId = c.h.executions.execution(c.executionId)!.planId
      c.h.executions.insertLanding({ planId, change: c.change, executionId: c.executionId, teamId, mechanism: 'direct',
        prNumber: c.prNumber, prUrl: c.row().prUrl, headSha: c.head, baseSha: c.base, mergeSha: c.head, treeVerified: true })
      c.h.executions.transition(c.executionId, c.change, c.row(), { state: 'landed', step: null })
      c.script.checks = greenChecks()
      await c.tick()
      expect(c.calls.filter(([kind]) => kind === 'checks' || kind === 'statuses').map(([kind, , sha]) => [kind, sha])).toEqual([['checks', c.head], ['statuses', c.head]])
      expect(c.calls.filter(([kind]) => kind === 'mergeability' || kind === 'identity')).toEqual([])
      expect(c.h.executions.landings(planId)[0]?.postCi).toEqual(greenChecks())
    } finally { c.close() }
  } finally { removeMatrixWorld(matrix) }
}, 20_000)

test('P5: the production promotion CI runner reads its own head without probing change conflicts', async () => {
  const matrix = await createConflictMatrixWorld()
  const h = createMatrixBench(matrix, { database: 'template' })
  const integration = createIntegrationBench(h)
  const promotion = createPromotionBench(h, integration)
  try {
    const branch = 'wave-c/promotion-ci'
    const planId = await twoLandings(h, integration, promotion, branch, 'p5')
    const fromSha = originHead(matrix, branch)!
    const reads: string[] = []
    const probes: string[] = []
    const checkRuns = h.roundAdapters.checkRuns
    h.roundAdapters.conflicts = { ...conflictReads, pr: async (repo, pr) => {
      probes.push(`${repo}#${pr}`)
      throw new Error('promotion used the change round conflict read')
    } }
    h.roundAdapters.checkRuns = (repo, sha, options) => {
      reads.push(sha)
      return checkRuns(repo, sha, options)
    }
    const pending = [{ ...greenChecks()[0]!, conclusion: 'pending', completedAt: null }]
    h.gh.defaultChecks = pending
    const started = await promotion.service.promote(promotion.human, { planId, branch, fromSha, commandId: 'promote-p5' })
    if (!started.ok) throw new Error(started.message)
    const current = () => integration.store.promotion(started.promotion.id)!
    for (let pass = 0; pass < 20 && current().ci === null; pass++) await promotion.tick()
    const standing = current()
    expect(standing.state).toBe('running')
    expect(standing.step).toBe('ci')
    expect(standing.ci).toEqual(pending)
    expect(originHead(matrix, standing.promotionBranch)).toBe(fromSha)
    expect(reads).toContain(fromSha)
    expect(probes).toEqual([])
  } finally {
    promotion.executor.close()
    integration.executor.close()
    h.executor.close()
    h.bench.db.close()
    removeMatrixWorld(matrix)
  }
}, 30_000)
