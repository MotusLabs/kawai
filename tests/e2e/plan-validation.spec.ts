// Browser walkthrough of plan validation (plan-validation 12.2) against the
// SDK-free fixture and an isolated durable DB. The server's OpenSpec adapter
// spawns the stub CLI from the e2e stub-bin (playwright.config.ts), whose
// canned deltas this spec rewrites between steps; the plan and its revisions
// are seeded through the agent tool path like chat-plans.spec, and the rest
// runs through the UI:
// 1. a conflicting unordered pair validates as Blocked;
// 2. a resubmission with dependsOn, an answered mandatory question, and an
//    accepted overlap warning validate as Ready;
// 3. an artifact edit turns the standing Out of date, and approval is
//    refused naming that change's artifacts;
// 4. revalidation and approval commit.
// A second walkthrough (resolve-carried-conditions) starts from an approved
// revision whose assessment carries two `start` conditions and reads the
// Start dialog's preview at each step: held by both, one resolved, validated
// again, both resolved. It never submits Start.
// Desktop and mobile screenshots are captured. Local execution requires the
// fixture webServer (KAWAI_CHAT_FIXTURE=1); CI runs it — never run
// test:e2e against a live kawai server.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initOrigin, initPlanRepository, seedPlan, seedStartConditions, serveDeltas, validateUntilReady } from './fixtures/planWalkthrough'
import { ensureSessions } from './support/teamAreas'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

async function createChat(page: Page, root: string, name: string, group: string) {
  await ensureSessions(page)
  await page.getByRole('button', { name: 'New session', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New Session' })
  await dialog.getByLabel('Project Path').fill(root)
  await dialog.getByLabel('Group').selectOption(group)
  await dialog.getByLabel('Display Name').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByTestId('chat-view')).toContainText(name)
  return (await page.locator('[data-session-id^="chat-"]').filter({ hasText: name }).first().getAttribute('data-session-id'))!
}

/** Seed the plan, submit the conflicting revision, and ask the mandatory question — as the lead agent would. */
function seedPlanAsAgent(sessionId: string): string {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  const script = `
    import { initDatabase } from './src/server/db';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { ImpactStore } from './src/server/strategy/impactStore';
    import { ImpactService } from './src/server/strategy/ImpactService';
    import { composePlanServices } from './src/server/plans/planComposition';
    import { planHandlers } from './src/server/plans/planTools';
    import { validationHandlers } from './src/server/plans/validation/validationTools';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    try {
      const [file, sessionId] = JSON.parse(await Bun.stdin.text());
      const sessions = initDatabase({ path: file });
      sessions.db.exec('PRAGMA busy_timeout = 5000');
      const plans = new (await import('./src/server/plans/planStore')).PlanStore(sessions.db);
      const strategies = new (await import('./src/server/strategy/strategyStore')).StrategyStore(sessions.db);
      const impact = new ImpactService(new ImpactStore(sessions.db), {
        strategies, plans, mail: new MailboxStore(sessions.db), getSession: id => sessions.getChatSession(id), homeDir: process.env.HOME,
      });
      const composed = composePlanServices({
        db: sessions.db, plans, strategies, impact, getSession: id => sessions.getChatSession(id), homeDir: process.env.HOME,
      });
      const tools = planHandlers(composed.plans, sessionId);
      const validation = validationHandlers(composed.validation, sessionId);
      const content = ordered => ({
        goal: 'Ship the walkthrough', successCriteria: ['The walkthrough passes'], approach: 'Through the UI',
        changes: [
          { change: 'conflict-a', dependsOn: [], group: 'devs', acceptance: [], extraChecks: [], guidance: '' },
          { change: 'conflict-b', dependsOn: ordered ? ['conflict-a'] : [], group: 'devs', acceptance: [], extraChecks: [], guidance: '' },
          // Never ordered: the mail overlap warning stays whatever the resubmission does.
          { change: 'overlap-c', dependsOn: [], group: 'devs', acceptance: [], extraChecks: [], guidance: '' },
        ],
        roles: [{ group: 'devs', profiles: [] }, { group: 'reviewers', profiles: [] }], reviewGroup: 'reviewers',
      });
      // Each write re-runs whole on SQLITE_BUSY: the server is a second
      // writer, and the deferred read→write upgrade bypasses the busy handler.
      const created = await retryOnSqliteBusy(() => tools.plan_create({ title: 'Validated wave', content: content(false) }));
      const planId = created.plan.id;
      const submitted = await retryOnSqliteBusy(() => tools.plan_submit_for_review({ plan_id: planId }));
      if (submitted.ok === false) throw new Error('submit: ' + JSON.stringify(submitted));
      const asked = await retryOnSqliteBusy(() => validation.plan_assess({ plan_id: planId, revision: submitted.revision.revision,
        questions: [{ text: 'Which migration strategy for the schema?', mandatory: true, subject: 'conflict-a' }] }));
      if (asked.ok === false) throw new Error('assess: ' + JSON.stringify(asked));
      sessions.close();
      console.log('PLANID:' + planId);
    } catch (error) {
      console.error('SEED-FAILED:', error instanceof Error ? error.stack : String(error));
      process.exit(1);
    }
  `
  try {
    const stdout = execFileSync('bun', ['-e', script], { cwd: process.cwd(), input: JSON.stringify([dbPath, sessionId]), encoding: 'utf8' })
    return /PLANID:(plan-\S+)/.exec(stdout)![1]!
  } catch (error) {
    const detail = error as { stderr?: string | Buffer, message?: string }
    throw new Error(`seed failed: ${detail.message ?? ''} stderr=${String(detail.stderr ?? '')}`)
  }
}

/** Submit the next revision with the dependsOn edge, as the agent would after the conflict. */
function resubmitOrdered(sessionId: string, planId: string) {
  const dbPath = process.env.KAWAI_DB_PATH!
  const script = `
    import { initDatabase } from './src/server/db';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { ImpactStore } from './src/server/strategy/impactStore';
    import { ImpactService } from './src/server/strategy/ImpactService';
    import { composePlanServices } from './src/server/plans/planComposition';
    import { planHandlers } from './src/server/plans/planTools';
    import { validationHandlers } from './src/server/plans/validation/validationTools';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    try {
      const [file, sessionId, planId] = JSON.parse(await Bun.stdin.text());
      const sessions = initDatabase({ path: file });
      sessions.db.exec('PRAGMA busy_timeout = 5000');
      const plans = new (await import('./src/server/plans/planStore')).PlanStore(sessions.db);
      const strategies = new (await import('./src/server/strategy/strategyStore')).StrategyStore(sessions.db);
      const impact = new ImpactService(new ImpactStore(sessions.db), {
        strategies, plans, mail: new MailboxStore(sessions.db), getSession: id => sessions.getChatSession(id), homeDir: process.env.HOME,
      });
      const composed = composePlanServices({
        db: sessions.db, plans, strategies, impact, getSession: id => sessions.getChatSession(id), homeDir: process.env.HOME,
      });
      const tools = planHandlers(composed.plans, sessionId);
      const validation = validationHandlers(composed.validation, sessionId);
      const stored = await tools.plan_get({ plan_id: planId });
      const draft = stored.drafts?.find(entry => entry.draftId === sessionId) ?? null;
      if (!draft) throw new Error('no draft for ' + sessionId);
      const content = draft.content;
      content.changes = content.changes.map(change => change.change === 'conflict-b' ? { ...change, dependsOn: ['conflict-a'] } : change);
      await retryOnSqliteBusy(() => tools.plan_save_draft({ plan_id: planId, content, expected_draft_hash: draft.contentHash }));
      const submitted = await retryOnSqliteBusy(() => tools.plan_submit_for_review({ plan_id: planId }));
      if (submitted.ok === false) throw new Error('resubmit: ' + JSON.stringify(submitted));
      // The question still stands on the resubmitted revision (records bind
      // per revision); the agent asks it again.
      const asked = await retryOnSqliteBusy(() => validation.plan_assess({ plan_id: planId, revision: submitted.revision.revision,
        questions: [{ text: 'Which migration strategy for the schema?', mandatory: true, subject: 'conflict-a' }] }));
      if (asked.ok === false) throw new Error('assess: ' + JSON.stringify(asked));
      sessions.close();
    } catch (error) {
      console.error('RESUBMIT-FAILED:', error instanceof Error ? error.stack : String(error));
      process.exit(1);
    }
  `
  try {
    execFileSync('bun', ['-e', script], { cwd: process.cwd(), input: JSON.stringify([dbPath, sessionId, planId]), encoding: 'utf8' })
  } catch (error) {
    const detail = error as { stderr?: string | Buffer, message?: string }
    throw new Error(`resubmit failed: ${detail.message ?? ''} stderr=${String(detail.stderr ?? '')}`)
  }
}

async function openPlan(page: Page, root: string, title = 'Validated wave') {
  await page.evaluate(teamKey => { window.location.hash = `#/team/${encodeURIComponent(teamKey)}/plans` }, root)
  await expect(page.getByTestId('team-workspace')).toBeVisible()
  const panel = page.getByTestId('team-plans')
  await panel.getByTestId('plan-list').getByRole('button', { name: new RegExp(title) }).click()
  await expect(panel.getByRole('heading', { name: title })).toBeFocused()
  return panel
}

test('blocked by a conflict, ordered and answered to Ready, stale after an edit, then approved', async ({ page }, info) => {
  const root = mkdtempSync(join(tmpdir(), 'kawai-plan-validation-e2e-'))
  try {
    // A git repository with three registered changes, the team's groups, and
    // the stub deltas: an unordered pair sharing chat/Presence (a conflict)
    // and overlapping on mail with different requirements.
    initPlanRepository(root, ['conflict-a', 'conflict-b', 'overlap-c'], {
      leads: '---\nlabel: Leads\ncanCreatePlans: true\n---\nPlan the work',
      devs: '---\nlabel: Developers\n---\nBuild features',
      reviewers: '---\nlabel: Reviewers\n---\nReview',
    })
    serveDeltas({
      'conflict-a': [
        { capability: 'chat', operation: 'MODIFIED', requirement: 'Presence' },
        { capability: 'mail', operation: 'MODIFIED', requirement: 'Inbox' },
      ],
      'conflict-b': [
        { capability: 'chat', operation: 'MODIFIED', requirement: 'Presence' },
      ],
      'overlap-c': [
        { capability: 'mail', operation: 'MODIFIED', requirement: 'Drafts' },
      ],
    })

    await page.goto('/')
    const lead = await createChat(page, root, 'Validation lead', 'leads')
    const planId = seedPlanAsAgent(lead)
    const panel = await openPlan(page, root)

    // 1. The conflicting unordered pair: Blocked.
    await panel.getByTestId('plan-validate-1').click()
    await expect(panel.getByTestId('plan-validation-1-standing')).toContainText('Blocked')
    await expect(panel.getByTestId('plan-validation-1-standing')).toContainText('unanswered question')
    await expect(panel.getByTestId('plan-validation-1-finding-relations:conflict:conflict-a+conflict-b:chat/Presence')).toContainText('conflict-a and conflict-b')
    await page.screenshot({ path: info.outputPath('validation-blocked.png') })

    // The approve dialog carries the standing and refuses inline.
    await panel.getByTestId('plan-approve-1').click()
    await panel.getByTestId('plan-approve-1-confirm').click()
    await expect(panel.getByTestId('plan-approve-refused-1')).toContainText('not ready')
    await page.screenshot({ path: info.outputPath('validation-refused-approval.png'), fullPage: true })

    // 2. Resubmit with the dependsOn edge, answer the mandatory question,
    //    and accept the overlap warning: Ready.
    resubmitOrdered(lead, planId)
    await page.reload()
    const fresh = await openPlan(page, root)
    await fresh.getByTestId('plan-validate-2').click()
    await expect(fresh.getByTestId('plan-validation-2-standing')).toContainText('Blocked')
    await fresh.locator('[data-testid^="plan-answer-2-pas-"]').first().click()
    await fresh.locator('[data-testid^="plan-answer-2-pas-"][data-testid$="-dialog"]').first().locator('textarea').fill('The documented strategy: expand and migrate.')
    await fresh.locator('[data-testid^="plan-answer-2-pas-"][data-testid$="-confirm"]').first().click()
    await expect(fresh.getByTestId('plan-validation-2-standing')).toContainText('Out of date')
    await fresh.getByTestId('plan-accept-2-relations:overlap:conflict-a+overlap-c:mail').click()
    await fresh.getByTestId('plan-accept-2-relations:overlap:conflict-a+overlap-c:mail-dialog').locator('textarea').fill('The mail changes stay independent.')
    await fresh.getByTestId('plan-accept-2-relations:overlap:conflict-a+overlap-c:mail-confirm').click()
    await fresh.getByTestId('plan-validate-2').click()
    await expect(fresh.getByTestId('plan-validation-2-standing')).toContainText('Ready')
    await page.screenshot({ path: info.outputPath('validation-ready.png'), fullPage: true })

    // 3. An artifact edit: Out of date, and approval refuses naming it.
    appendFileSync(join(root, 'openspec', 'changes', 'conflict-a', 'proposal.md'), 'The scope grew.\n')
    await fresh.getByTestId('plan-approve-2').click()
    await fresh.getByTestId('plan-approve-2-confirm').click()
    await expect(fresh.getByTestId('plan-approve-refused-2')).toContainText("conflict-a's artifacts")
    await page.screenshot({ path: info.outputPath('validation-stale-approval.png'), fullPage: true })

    // 4. Validate again from the refusal, close the refused dialog, approve.
    await fresh.getByTestId('plan-approve-refused-2-validate').click()
    await expect(fresh.getByTestId('plan-validation-2-standing')).toContainText('Ready')
    await fresh.getByTestId('plan-approve-2-dialog').getByRole('button', { name: 'Cancel' }).click()
    await fresh.getByTestId('plan-approve-2').click()
    await fresh.getByTestId('plan-approve-2-confirm').click()
    await expect(fresh.getByTestId('plan-detail-state')).toContainText('approved revision 2')

    // A mobile screenshot of the validated plan.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    const mobile = await openPlan(page, root)
    await mobile.getByTestId('plan-validate-2').click()
    await expect(mobile.getByTestId('plan-validation-2-standing')).toContainText('Ready')
    await page.screenshot({ path: info.outputPath('validation-mobile.png'), fullPage: true })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- resolve-carried-conditions: two `start` conditions hold Start ---

/** Two condition texts; neither contains the other, so a preview line names exactly what still holds. */
const FIRST = 'CI is green before the work starts'
const SECOND = 'The owner signs off the rollout plan'
const RATIONALE = 'Signed at the condition review'
/** The preview's `start-conditions-resolved` line as the Start precondition words it. */
const gateLine = (...texts: string[]) =>
  `· start-conditions-resolved: Alignment conditions gate the start: ${texts.join(' ')}. Resolve them in the plan's validation view.`
const STALE_LINE = '· validation-current: inputs changed since report 1: assessments or decisions'

/**
 * Open the Start dialog, read the standing its preview fetched, and close
 * it: the preview's failure lines (none when it reads Ready to start) and
 * whether Start is enabled. An optional capture runs while the dialog still
 * shows what was read. The walkthrough never submits Start.
 */
async function readStartPreview(section: Locator, capture?: () => Promise<void>) {
  await section.getByTestId('plan-execution-start-button').click()
  const dialog = section.getByTestId('plan-execution-start-dialog')
  await expect(dialog).toBeVisible()
  // The dialog asks for the standing as it opens; what shows before the answer is no reading.
  await expect(section.getByTestId('plan-execution-preview-pending')).toBeHidden({ timeout: 20_000 })
  const ready = await section.getByTestId('plan-execution-start-ready').isVisible()
  const lines = ready ? '' : await section.getByTestId('plan-execution-start-failures').innerText()
  const startEnabled = await section.getByTestId('plan-execution-start-confirm').isEnabled()
  await capture?.()
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toBeHidden()
  return { ready, failures: lines.split('\n').filter(line => line.startsWith('·')), startEnabled }
}

/** Resolve one carried condition from the Start and acceptance conditions list, as the owner does. */
async function resolveFromList(panel: Locator, assessmentId: string, index: number) {
  const control = `plan-resolve-1-${assessmentId}-${index}`
  await panel.getByTestId(control).click()
  await panel.getByTestId(`${control}-dialog`).locator('textarea').fill(RATIONALE)
  await panel.getByTestId(`${control}-confirm`).click()
  await expect(panel.getByTestId(`${control}-dialog`)).toBeHidden()
}

// @covers: plan-validation › The owner resolves conditions of every gate from the view › Two start conditions on an approved revision
// @covers: plan-validation › The owner resolves conditions of every gate from the view › Resolving one start condition
// @covers: plan-validation › The owner resolves conditions of every gate from the view › Start after revalidation
// @covers: plan-validation › The owner resolves conditions of every gate from the view › Every start condition resolved
test('two start conditions hold Start until the owner resolves each and validates again', async ({ page }, info) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'kawai-plan-conditions-e2e-'))
  const origin = `${root}-origin.git`
  initPlanRepository(root, ['walk-api'], {
    devs: '---\nlabel: Developers\nmax: 2\n---\nBuild features',
    reviewers: '---\nlabel: Reviewers\nmax: 2\n---\nReview',
  })
  initOrigin(root, origin)
  try {
    await page.goto('/')
    const lead = await createChat(page, root, 'Condition lead', 'devs')
    // An approved revision whose lead's assessment carries two unresolved start conditions.
    const planId = seedPlan(root)
    const assessmentId = seedStartConditions(root, lead, planId, 1, [FIRST, SECOND])
    const row = (index: number) => `plan-validation-1-carried-${assessmentId}-${index}`
    const control = (index: number) => `plan-resolve-1-${assessmentId}-${index}`
    const shot = (name: string) => page.screenshot({ path: info.outputPath(name), fullPage: true })
    // The plan scrolls inside its panel, so a full-page capture alone shows
    // the top of the plan: put the Validation section at the top first.
    const shootValidation = async (current: Locator, name: string) => {
      await current.getByTestId('plan-validation-1').evaluate(node => node.scrollIntoView({ block: 'start' }))
      await shot(name)
    }

    // (a) A Ready report carries both unresolved: each row offers Resolve
    //     condition, and Start is held by both.
    let panel = await openPlan(page, root, 'Execution walkthrough')
    await validateUntilReady(panel, 1)
    await expect(panel.getByTestId('plan-validation-1-carried-conditions')).toContainText(`start condition 1: ${FIRST}`)
    await expect(panel.getByTestId('plan-validation-1-carried-conditions')).toContainText(`start condition 2: ${SECOND}`)
    for (const index of [0, 1]) await expect(panel.getByTestId(control(index))).toBeVisible()
    expect(await readStartPreview(panel.getByTestId('plan-execution-section'), () => shot('conditions-start-held.png')))
      .toEqual({ ready: false, failures: [gateLine(FIRST, SECOND)], startEnabled: false })
    await shootValidation(panel, 'conditions-unresolved.png')

    // (b) One resolved, then the page reloaded: its row shows the rationale
    //     and says to validate again; the standing is out of date; the other
    //     row still offers Resolve condition; Start is still held by both,
    //     as the stored report carries them.
    await resolveFromList(panel, assessmentId, 0)
    await page.reload()
    panel = await openPlan(page, root, 'Execution walkthrough')
    await expect(panel.getByTestId(`${row(0)}-resolved`)).toHaveText(`Resolved: ${RATIONALE}`)
    await expect(panel.getByTestId(`${row(0)}-hint`)).toHaveText('— Validate again: Start reads the newest report')
    await expect(panel.getByTestId('plan-validation-1-standing')).toHaveText('Out of date (assessments or decisions)')
    await expect(panel.getByTestId(control(1))).toBeVisible()
    await expect(panel.getByTestId(`${row(1)}-resolved`)).toHaveCount(0)
    expect(await readStartPreview(panel.getByTestId('plan-execution-section'), () => shot('conditions-start-stale.png')))
      .toEqual({ ready: false, failures: [STALE_LINE, gateLine(FIRST, SECOND)], startEnabled: false })
    await shootValidation(panel, 'conditions-one-resolved.png')

    // (c) Validated again: the standing is current, the hint is gone, and
    //     Start is held by the other condition alone.
    await validateUntilReady(panel, 1)
    await expect(panel.getByTestId(`${row(0)}-hint`)).toHaveCount(0)
    expect(await readStartPreview(panel.getByTestId('plan-execution-section'), () => shot('conditions-start-revalidated.png')))
      .toEqual({ ready: false, failures: [gateLine(SECOND)], startEnabled: false })

    // (d) The second resolved and validated again: nothing holds Start,
    //     which this walkthrough never submits.
    await resolveFromList(panel, assessmentId, 1)
    await validateUntilReady(panel, 1)
    await expect(panel.getByTestId(`${row(1)}-resolved`)).toHaveText(`Resolved: ${RATIONALE}`)
    expect(await readStartPreview(panel.getByTestId('plan-execution-section'), () => shot('conditions-start-ready.png')))
      .toEqual({ ready: true, failures: [], startEnabled: true })
    await shootValidation(panel, 'conditions-resolved.png')

    // Mobile: both rows resolved, no control left, Start still offered.
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    const mobile = await openPlan(page, root, 'Execution walkthrough')
    const list = mobile.getByTestId('plan-validation-1-carried-conditions')
    await expect(list).toContainText(`start condition 1: ${FIRST}`)
    await expect(list).toContainText(`start condition 2: ${SECOND}`)
    await expect(mobile.locator(`[data-testid^="plan-resolve-1-${assessmentId}-"]`)).toHaveCount(0)
    await expect(mobile.getByTestId('plan-execution-start-button')).toBeVisible()
    await shootValidation(mobile, 'conditions-mobile.png')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(origin, { recursive: true, force: true })
  }
})
