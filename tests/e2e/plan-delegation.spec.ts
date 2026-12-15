// Browser walkthrough of the Lead role's delegation (plan-lead-delegation
// V5, task 5.2) against the SDK-free fixture and an isolated durable DB. An
// approved revision delegates `deliveryDecisions` to the `leads` group; a
// reviewer's assessment carries one delivery acceptance condition; the Lead
// session resolves it through the production `plan_validation_decide`
// handler over the composed services (seeded out of process, as the team
// MCP server would call it). Then in the Plans view:
// 1. the plan detail names the Lead role and the delegation, and the
//    condition shows its domain, its resolution, and the Lead session that
//    decided it;
// 2. the owner's Revoke records a `revoke`, and the condition reads
//    unresolved again with Resolve condition offered.
// Desktop screenshots are captured. Local execution requires the fixture
// webServer (KAWAI_CHAT_FIXTURE=1); CI runs it — never run test:e2e against a
// live kawai server.
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createChat, initPlanRepository, seedConditions, seedPlan } from './fixtures/planWalkthrough'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

const CONDITION = 'The smoke run passes on the landed tree'
const LEAD_RATIONALE = 'The smoke run passed on the integration tree'

/** The Lead session's `plan_validation_decide`, through the composed services over the e2e database. */
function leadResolves(lead: string, planId: string, target: string): void {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  const script = `
    import { initDatabase } from './src/server/db';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { ImpactStore } from './src/server/strategy/impactStore';
    import { ImpactService } from './src/server/strategy/ImpactService';
    import { composePlanServices } from './src/server/plans/planComposition';
    import { validationHandlers } from './src/server/plans/validation/validationTools';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    try {
      const [file, lead, planId, target, rationale] = JSON.parse(await Bun.stdin.text());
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
      const decided = await retryOnSqliteBusy(() => validationHandlers(composed.validation, lead).plan_validation_decide({
        plan_id: planId, revision: 1, kind: 'resolve-condition', target, rationale, command_id: 'e2e-lead-resolve',
      }));
      if (decided.ok === false) throw new Error('decide: ' + JSON.stringify(decided));
      sessions.close();
      console.log('DECIDED:' + decided.decision.id);
    } catch (error) {
      console.error('SEED-FAILED:', error instanceof Error ? error.stack : String(error));
      process.exit(1);
    }
  `
  try {
    const stdout = execFileSync('bun', ['-e', script], { cwd: process.cwd(), input: JSON.stringify([dbPath, lead, planId, target, LEAD_RATIONALE]), encoding: 'utf8' })
    if (!/DECIDED:pvd-/.test(stdout)) throw new Error(`no decision: ${stdout}`)
  } catch (error) {
    const detail = error as { stderr?: string | Buffer, message?: string }
    throw new Error(`lead decision failed: ${detail.message ?? ''} stderr=${String(detail.stderr ?? '')}`)
  }
}

async function openPlan(page: Page, root: string, title: string) {
  await page.evaluate(teamKey => { window.location.hash = `#/team/${encodeURIComponent(teamKey)}/plans` }, root)
  await expect(page.getByTestId('team-workspace')).toBeVisible()
  const panel = page.getByTestId('team-plans')
  await panel.getByTestId('plan-list').getByRole('button', { name: new RegExp(title) }).click()
  await expect(panel.getByRole('heading', { name: title })).toBeFocused()
  return panel
}

// @covers: plan-delegation › The owner sees and revokes what the Lead did › Owner revokes a Lead resolution
test('a Lead-decided condition shows its session, and the owner\'s Revoke turns it unresolved', async ({ page }, info) => {
  test.setTimeout(120_000)
  const root = mkdtempSync(join(tmpdir(), 'kawai-plan-delegation-e2e-'))
  initPlanRepository(root, ['walk-api'], {
    devs: '---\nlabel: Developers\nmax: 2\n---\nBuild features',
    reviewers: '---\nlabel: Reviewers\nmax: 2\n---\nReview',
    leads: '---\nlabel: Leads\nmax: 1\n---\nLead the plan',
  })
  try {
    await page.goto('/')
    const lead = await createChat(page, root, 'Grantee steward', 'leads')
    const assessor = await createChat(page, root, 'Grantee assessor', 'reviewers')
    const planId = seedPlan(root, {
      title: 'Delegation walkthrough', leadGroup: 'leads', delegate: { deliveryDecisions: true },
      roles: [{ group: 'devs', profiles: [] }, { group: 'reviewers', profiles: [] }, { group: 'leads', profiles: [] }],
    })
    const assessmentId = seedConditions(root, assessor, planId, 1, [{ text: CONDITION, gate: 'acceptance', domain: 'delivery' }])
    const target = `${assessmentId}#0`
    leadResolves(lead, planId, target)
    const row = `plan-validation-1-carried-${assessmentId}-0`
    const shoot = async (name: string) => {
      await panel.getByTestId('plan-validation-1').evaluate(node => node.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: info.outputPath(name), fullPage: true })
    }

    // (1) The delegation, the condition's domain, its resolution, and the deciding Lead session.
    const panel = await openPlan(page, root, 'Delegation walkthrough')
    await expect(panel.getByTestId('plan-delegation')).toContainText('Lead role leads; delegated: delivery decisions.')
    await expect(panel.getByTestId(`${row}-domain`)).toHaveText('[delivery]')
    await expect(panel.getByTestId(`${row}-resolved`)).toHaveText(`Resolved: ${LEAD_RATIONALE}`)
    await expect(panel.getByTestId(`${row}-decider`)).toHaveText(`by Lead ${lead}`)
    await expect(panel.getByTestId(`plan-resolve-1-${assessmentId}-0`)).toHaveCount(0)
    await shoot('delegation-lead-decided.png')

    // (2) The owner revokes it: the condition reads unresolved and offers Resolve condition again.
    await panel.getByTestId(`plan-revoke-1-${target}`).click()
    await panel.getByTestId(`plan-revoke-1-${target}-dialog`).locator('textarea').fill('Not signed off by the owner yet')
    await panel.getByTestId(`plan-revoke-1-${target}-confirm`).click()
    await expect(panel.getByTestId(`${row}-resolved`)).toHaveCount(0)
    await expect(panel.getByTestId(`plan-resolve-1-${assessmentId}-0`)).toBeVisible()
    await expect(panel.getByTestId(`plan-revoke-1-${target}`)).toHaveCount(0)
    await shoot('delegation-revoked.png')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
