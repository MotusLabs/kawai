import { expect, test } from 'bun:test'
import { commitFile, CONFLICT_FILE, conflictComposition, isPrRead } from './executionConflictCompositionHarness'

// @covers: integration-landing › Integration-branch plans land through their own mechanism › An integration plan starts
// @covers: integration-landing › Integration-branch plans land through their own mechanism › Pull requests target the integration branch
// @covers: integration-landing › Integration-branch plans land through their own mechanism › Pre-review conflict proof uses the integration head
test('P1 integration: conflict proof uses the advanced integration head and leaves the default branch and candidates alone', async () => {
  const integration = 'wave-c/integration'
  const c = await conflictComposition({ baseBranch: integration })
  try {
    const { teamId } = c.world.team
    const defaultHead = c.originHead('master')
    expect(c.store.execution(c.executionId)).toMatchObject({ landingMode: 'integration-branch', baseBranch: integration })
    expect(c.composed().integrationStore.branch(teamId, integration)).toMatchObject({ planId: c.planId, targetBranch: 'master' })
    const head = commitFile(c.worktree, CONFLICT_FILE, 'implementation migration\n', 'implement migration')
    c.setPull(head, { mergeable: 'MERGEABLE' })
    await c.submit(head)
    await c.runtime().idle()
    expect(c.row()).toMatchObject({ prNumber: 474, prOpenedByKawai: false })
    const base = c.publishBase()
    expect(base).not.toBe(defaultHead)
    c.setPull(head, { checks: 'green' })
    await c.wake()
    expect(c.round()).toMatchObject({ outcome: 'superseded', reviewAssignmentId: null, preReviewConflict: { kind: 'update', base, head } })
    expect(c.attempts().at(-1)?.manifest.update).toEqual({ base, files: [CONFLICT_FILE] })
    expect(c.originHead('master')).toBe(defaultHead)
    expect(c.originHead(integration)).toBe(base)
    expect(c.originHead(c.branch)).toBe(head)
    expect(c.store.slot(teamId)).toBeNull()
    expect(c.composed().integrationStore.candidates(teamId, integration)).toEqual([])
    expect(c.store.landings(c.planId)).toEqual([])
    expect(c.store.effectsOf(c.executionId).map(effect => effect.kind)).toEqual(['create-integration', 'provision', 'push', 'open-pr'])
    c.gh.assertExpectedCalls()
  } finally { await c.close() }
}, 20_000)

test('P2 and P3 in composition: a clean Git prediction and malformed gh responses keep the open CI window', async () => {
  const c = await conflictComposition()
  try {
    c.publishBase('base-only.txt', 'disjoint base change\n')
    const head = commitFile(c.worktree, CONFLICT_FILE, 'implementation migration\n', 'implement migration')
    c.setPull(head)
    await c.submit(head)
    await c.runtime().idle()
    const round = c.round()
    expect(round).toMatchObject({ outcome: null, ci: [], reviewAssignmentId: null })
    expect(c.attempts()).toHaveLength(1)
    const view = c.gh.calls().filter(isPrRead)
    expect(view.length).toBeGreaterThan(0)
    expect(view.every(args => args.at(-1)?.endsWith(',mergeable'))).toBe(true)
    const variants = [{ raw: '{broken JSON', body: null }, { body: null }, { body: { number: 474 } }, { body: null, unavailable: true }]
    for (const variant of variants) {
      const before = c.gh.calls().length
      c.setPull(head, { extras: [{ args: view[0]!, ...variant }] })
      await c.wake()
      expect(c.gh.calls().slice(before).filter(isPrRead)).toEqual([view[0]!])
      expect(c.round()).toMatchObject({ id: round.id, outcome: null, ciWindowFrom: round.ciWindowFrom })
      expect(c.attempts()).toHaveLength(1)
      expect(c.row().stopReason).toBeNull()
    }
    c.publishBase()
    for (const baseRefOid of [null, 'short', 'g'.repeat(40)]) {
      const before = c.gh.calls().length
      c.setPull(head, { initial: { baseRefOid } })
      await c.wake()
      expect(c.gh.calls().slice(before).filter(isPrRead)).toEqual([view[0]!])
      expect(c.round()).toMatchObject({ id: round.id, outcome: null, ciWindowFrom: round.ciWindowFrom })
      expect(c.attempts()).toHaveLength(1)
    }
    c.gh.assertExpectedCalls()
  } finally { await c.close() }
}, 20_000)
