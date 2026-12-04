// The process-workflow walkthrough (process-workflow-observability 10.3) on
// the SDK-free fixture server and its isolated database, with Prometheus
// export disabled (the e2e server sets no KAWAI_METRICS_* variable). A fixture
// team works one task from dispatch to acceptance: the dev's chat turn, the
// dev's result, a quota incident with frozen advice, the human's review
// handoff and acceptance in the Tasks view (the server's own handoff
// composition), and the reviewer's pass between them. The Metrics tab
// shows the stage partition; the human accepts the advice there, which
// dispatches and edits nothing. A restart is the production workflow
// composition (`ProcessWorkflow`, what the manager starts) opening the same
// database two days later at 10:00 UTC: one latest-only catch-up digest and a
// missed-interval record; observation pruning then leaves the digests and
// the decision untouched, and the tab shows them as typed system digests.
// The export branch composes the production `/metrics` route over a copy of
// the database on a spare port: unauthorized scrapes are refused, a scrape
// gap (the listener down while work goes on) loses no count, and a quota
// account shared by two teams is one series.
// Local execution requires the fixture webServer (AGENTBOARD_CHAT_FIXTURE=1);
// private CI runs it through `scripts/e2e-fixture-specs.ts`. Never run
// `bun run test:e2e` against a live kawai server.
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTasks, reopenTask } from './support/taskResults'
import { ensureSessions } from './support/teamAreas'

test.skip(process.env.AGENTBOARD_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

function isolatedDb(): string {
  const dbPath = process.env.AGENTBOARD_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse touching a non-isolated database')
  return dbPath
}

// Scripts answer between two markers through process.stdout.write: the stores
// log to stdout too (closing the database among them), and FORCE_COLOR colors
// console.log's numbers.
function bunScript<T>(script: string, input: unknown): T {
  const out = execFileSync('bun', ['-e', script], { cwd: process.cwd(), input: JSON.stringify(input), encoding: 'utf8' })
  return JSON.parse(out.split('@@out@@').at(-1)!.split('@@end@@')[0]!) as T
}

function countOf(table: string, sessionId: string): number {
  return bunScript<number>(`
    import { Database } from 'bun:sqlite';
    const [file, table, sessionId] = JSON.parse(await Bun.stdin.text());
    const db = new Database(file, { readonly: true });
    db.exec('PRAGMA busy_timeout = 5000');
    process.stdout.write('@@out@@' + db.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE session_id = ?').get(sessionId).n + '@@end@@');
  `, [isolatedDb(), table, sessionId])
}

async function createChat(page: Page, root: string, name: string, group: string, label: string) {
  await ensureSessions(page)
  await page.getByRole('button', { name: 'New session', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New Session' })
  await dialog.getByLabel('Project Path').fill(root)
  await expect(dialog.getByLabel('Group').locator('option', { hasText: label })).toHaveCount(1)
  await dialog.getByLabel('Group').selectOption(group)
  await dialog.getByLabel('Display Name').fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByTestId('chat-view')).toContainText(name)
  const id = (await page.locator('[data-session-id^="chat-"]').filter({ hasText: name }).first().getAttribute('data-session-id'))!
  await expect.poll(() => countOf('agent_starts', id), { timeout: 15_000 }).toBeGreaterThan(0)
  return id
}

const COMMON = `
  import { initDatabase } from './src/server/db';
  import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
  import { effectCounts } from './src/server/__tests__/helpers/workflowFixtures';
`

/** Dispatch → the dev's result → a quota incident with frozen advice, through the task services and stores. */
function work(root: string, ids: { lead: string; dev: string }) {
  return bunScript<{ teamId: string; taskId: string; resultId: string; recommendationId: string }>(`${COMMON}
    import { AssignmentStore } from './src/server/team/assignmentStore';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { TaskStore } from './src/server/team/taskStore';
    import { TaskService } from './src/server/team/TaskService';
    import { TaskResultService } from './src/server/team/TaskResultService';
    import { taskHandlers } from './src/server/team/taskTools';
    import { resolveTeam } from './src/server/team/teamIdentity';
    import { QuotaObservationStore } from './src/server/metrics/observations/quotaObservations';
    import { advice, appendAssessment, seedRecommendation } from './src/server/__tests__/helpers/workflowFixtures';
    const [file, root, ids] = JSON.parse(await Bun.stdin.text());
    const sessions = initDatabase({ path: file });
    sessions.db.exec('PRAGMA busy_timeout = 5000');
    const deps = { getSession: id => sessions.getChatSession(id) };
    const mail = new MailboxStore(sessions.db);
    const tasks = new TaskService(new TaskStore(sessions.db, mail, new AssignmentStore(sessions.db, mail)), deps);
    const results = new TaskResultService(tasks, deps);
    const team = await resolveTeam(root);
    const lead = taskHandlers(tasks, ids.lead, results);
    const dev = taskHandlers(tasks, ids.dev, results);
    const task = await retryOnSqliteBusy(() => lead.task_create({ title: 'Walkthrough task', direction: 'Build it' }));
    await retryOnSqliteBusy(() => dev.task_update_status({ task_id: task.id, status: 'active' }));
    const result = await retryOnSqliteBusy(() => dev.task_submit_result({ task_id: task.id, summary: 'Built it', commit: 'c0ffee' }));
    // The quota incident: one provider report for the team and its frozen advice.
    const now = new Date().toISOString();
    new QuotaObservationStore(sessions.db).record({ teams: [team.teamId], providerId: 'zai', accountAlias: 'zai@zai.test', accountScope: 'scope-1',
      accountBasis: 'routed', reason: 'worker', outcome: 'supported', observedAt: now,
      report: { status: 'limited', source: 'provider', receivedAt: now, windows: [{ key: 'zai:time_limit', label: 'Tool calls', percentUsed: 100, resetsAt: null }] } });
    const recommendationId = seedRecommendation(sessions.db, team.teamId, { id: 'walkthrough-incident', at: now });
    appendAssessment(sessions.db, recommendationId, advice('wait'), { at: now });
    process.stdout.write('@@out@@' + JSON.stringify({ teamId: team.teamId, taskId: task.id, resultId: result.id, recommendationId }) + '@@end@@');
    sessions.close();
  `, [isolatedDb(), root, ids])
}

/** The reviewer's pass on the result: findings are the reviewing agent's tool call, which no fixture chat makes. */
function review(root: string, reviewer: string, taskId: string, resultId: string) {
  bunScript<null>(`${COMMON}
    import { AssignmentStore } from './src/server/team/assignmentStore';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { TaskStore } from './src/server/team/taskStore';
    import { TaskService } from './src/server/team/TaskService';
    import { TaskResultService } from './src/server/team/TaskResultService';
    import { taskHandlers } from './src/server/team/taskTools';
    const [file, reviewer, taskId, resultId] = JSON.parse(await Bun.stdin.text());
    const sessions = initDatabase({ path: file });
    sessions.db.exec('PRAGMA busy_timeout = 5000');
    const deps = { getSession: id => sessions.getChatSession(id) };
    const mail = new MailboxStore(sessions.db);
    const tasks = new TaskService(new TaskStore(sessions.db, mail, new AssignmentStore(sessions.db, mail)), deps);
    const results = new TaskResultService(tasks, deps);
    await retryOnSqliteBusy(() => taskHandlers(tasks, reviewer, results).task_submit_findings({ task_id: taskId, result_id: resultId, kind: 'review', verdict: 'pass', findings: 'Looks right' }));
    process.stdout.write('@@out@@null@@end@@');
    sessions.close();
  `, [isolatedDb(), reviewer, taskId, resultId])
}

/** The effect tables' row counts (dispatches, mail, task writes). */
function effects() {
  return bunScript<Record<string, number>>(`${COMMON}
    const [file] = JSON.parse(await Bun.stdin.text());
    const sessions = initDatabase({ path: file });
    process.stdout.write('@@out@@' + JSON.stringify(effectCounts(sessions.db)) + '@@end@@');
    sessions.close();
  `, [isolatedDb()])
}

/** A restart two days later, then pruning: the production workflow composition over the same database. */
function restartAndPrune(teamId: string, at: number) {
  return bunScript<{ digests: Array<{ date: string; kind: string }>; misses: string[][]; decisions: number; prunedDetail: number }>(`${COMMON}
    import { MetricsReader } from './src/server/metrics/computeMetrics';
    import { RecommendationStore } from './src/server/metrics/recommendations/store';
    import { ProcessWorkflow } from './src/server/metrics/workflow/processWorkflow';
    import { ObservationStore } from './src/server/metrics/observations/store';
    const [file, teamId, at] = JSON.parse(await Bun.stdin.text());
    const sessions = initDatabase({ path: file });
    const db = sessions.db;
    db.exec('PRAGMA busy_timeout = 5000');
    const now = () => at;
    const advice = new RecommendationStore(db, now);
    const workflow = new ProcessWorkflow({ db, metrics: new MetricsReader(db, now), advice: () => advice, now, teams: () => [teamId] });
    await retryOnSqliteBusy(async () => workflow.start());
    workflow.stop();
    const before = JSON.stringify([db.prepare('SELECT * FROM process_digests ORDER BY id').all(), db.prepare('SELECT * FROM process_advice_decisions ORDER BY id').all()]);
    // Age this team's interval detail past its 14 days, then the real retention pass. The fixture
    // run shares this database with every other spec: only the walkthrough's own rows are aged.
    db.prepare("UPDATE process_observations SET recorded_at = ? WHERE kind IN ('tool', 'turn_start') AND team_id = ?").run(new Date(at - 15 * 86400000).toISOString(), teamId);
    await retryOnSqliteBusy(async () => new ObservationStore(db, now).prune());
    const after = JSON.stringify([db.prepare('SELECT * FROM process_digests ORDER BY id').all(), db.prepare('SELECT * FROM process_advice_decisions ORDER BY id').all()]);
    if (before !== after) throw new Error('pruning rewrote a digest or a decision');
    process.stdout.write('@@out@@' + JSON.stringify({
      digests: db.prepare('SELECT local_date AS date, kind FROM process_digests WHERE team_id = ? ORDER BY local_date').all(teamId),
      misses: db.prepare('SELECT skipped_dates_json AS s FROM process_digest_misses WHERE team_id = ?').all(teamId).map(r => JSON.parse(r.s)),
      decisions: db.prepare('SELECT COUNT(*) AS n FROM process_advice_decisions WHERE team_id = ?').get(teamId).n,
      prunedDetail: db.prepare("SELECT COUNT(*) AS n FROM process_observations WHERE kind = 'tool' AND team_id = ?").get(teamId).n,
    }) + '@@end@@');
    sessions.close();
  `, [isolatedDb(), teamId, at])
}

/** The export branch over a copy of the database: unauthorized scrapes, a scrape gap, one shared-account series. */
function exportBranch(copy: string, teamId: string) {
  return bunScript<{ missing: number; wrong: number; ok: number; quotaBefore: string[]; quotaSeries: string[]; before: number; after: number }>(`${COMMON}
    import { Hono } from 'hono';
    import { registerMetricsRoute } from './src/server/metrics/export/route';
    import { ProcessObservationService } from './src/server/metrics/observations/service';
    import { QuotaObservationStore } from './src/server/metrics/observations/quotaObservations';
    const [file, teamId] = JSON.parse(await Bun.stdin.text());
    const sessions = initDatabase({ path: file });
    const db = sessions.db;
    let now = Date.now();
    const service = new ProcessObservationService(db, () => ({}), () => now);
    const env = { KAWAI_METRICS_ENABLED: 'true', KAWAI_METRICS_TOKEN: 'walkthrough-token' };
    const listen = () => { const app = new Hono(); if (!registerMetricsRoute(app, service, env)) throw new Error('export off'); return Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch }) };
    const scrape = (server, auth) => fetch('http://127.0.0.1:' + server.port + '/metrics', { headers: auth ? { Authorization: auth } : {} });
    const total = text => text.split('\\n').filter(l => l.startsWith('kawai_task_results_total{') || l.startsWith('kawai_review_findings_total{'))
      .reduce((sum, l) => sum + Number(l.split(' ').at(-1)), 0);
    // The listener's own reconcile: the facts the walkthrough wrote reach the lifetime totals.
    service.reconcile.run();
    let server = listen();
    const missing = (await scrape(server)).status;
    const wrong = (await scrape(server, 'Bearer nope')).status;
    const quota = text => text.split('\\n').filter(l => l.startsWith('kawai_provider_quota_used_ratio{') && !l.includes('="other"'));
    const first = await scrape(server, 'Bearer walkthrough-token');
    const firstText = await first.text();
    const before = total(firstText);
    // Scrape downtime: the listener is down while a second team's quota report and more reconciled work land.
    server.stop(true);
    now += 10 * 60_000;
    new QuotaObservationStore(db, () => now).record({ teams: [teamId, 'other-team'], providerId: 'zai', accountAlias: 'zai@zai.test', accountScope: 'scope-1',
      accountBasis: 'routed', reason: 'worker', outcome: 'supported', observedAt: new Date(now).toISOString(),
      report: { status: 'allowed', source: 'provider', receivedAt: new Date(now).toISOString(), windows: [{ key: 'zai:time_limit', label: 'Tool calls', percentUsed: 60, resetsAt: null }] } });
    service.reconcile.run();
    now += 10_000;
    server = listen();
    const second = await scrape(server, 'Bearer walkthrough-token');
    const text = await second.text();
    server.stop(true);
    process.stdout.write('@@out@@' + JSON.stringify({
      missing, wrong, ok: second.status, before, after: total(text),
      quotaBefore: quota(firstText), quotaSeries: quota(text),
    }) + '@@end@@');
    sessions.close();
  `, [copy, teamId])
}

// @covers: prometheus-export › Prometheus integration is optional › No Prometheus
test('walkthrough: dispatch, quota incident, human handoff, review, acceptance, restart catch-up and pruning, Prometheus disabled', async ({ page, request }, info) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-workflow-walkthrough-')))
  const groups = join(root, '.kawai/groups')
  mkdirSync(groups, { recursive: true })
  writeFileSync(join(groups, 'lead.md'), '---\nlabel: Lead\ncanCreateTasks: true\n---\nPlan the work')
  writeFileSync(join(groups, 'devs.md'), '---\nlabel: Devs\n---\nBuild what the task says')
  writeFileSync(join(groups, 'reviewers.md'), '---\nlabel: Reviewers\n---\nReview the result.')
  const exportDir = mkdtempSync(join(tmpdir(), 'kawai-workflow-export-'))
  try {
    // Prometheus disabled: the same listener serves no metrics text.
    const disabled = await request.get('/metrics', { headers: { Authorization: 'Bearer anything' } })
    expect(await disabled.text()).not.toContain('kawai_')

    await page.goto('/')
    const lead = await createChat(page, root, 'Walkthrough lead', 'lead', 'Lead')
    const dev = await createChat(page, root, 'Walkthrough dev', 'devs', 'Devs')
    const reviewer = await createChat(page, root, 'Walkthrough reviewer', 'reviewers', 'Reviewers')
    await page.getByLabel('Message Claude').fill('tool fail')
    await page.getByLabel('Message Claude').press('Enter')
    await expect.poll(() => countOf('chat_turn_usage', reviewer), { timeout: 15_000 }).toBeGreaterThan(0)
    const done = work(root, { lead, dev })

    // The human's review handoff and acceptance, through the Tasks view: the server's own handoff composition.
    await openTasks(page, root)
    await reopenTask(page, done.taskId, root)
    const detail = page.getByTestId('task-detail')
    await detail.getByTestId('task-handoff-review').click()
    const form = detail.getByTestId('task-handoff-form')
    await form.getByLabel('Request review role').selectOption('reviewers')
    await form.getByLabel('Request review instructions').fill('Review it')
    await form.getByTestId('task-handoff-send').click()
    await expect(page.getByTestId('task-outstanding-assignment')).toContainText('group reviewers')
    review(root, reviewer, done.taskId, done.resultId)
    await reopenTask(page, done.taskId, root)
    await detail.getByTestId('task-accept').click()
    const reason = detail.getByLabel('Acceptance reason')
    if (await reason.isVisible().catch(() => false)) await reason.fill('Reviewed')
    await detail.getByTestId('task-accept-confirm-button').click()
    await expect(detail.getByTestId('task-detail-status')).toHaveText('done')

    // The Metrics tab: the stage partition of the accepted task and the incident's advice.
    await page.evaluate(teamKey => { window.location.hash = `#/team/${encodeURIComponent(teamKey)}/metrics/7d` }, root)
    await expect(page.getByTestId('metrics-view')).toBeVisible()
    await page.getByTestId('metrics-refresh').click()
    for (const toggle of await page.getByTestId('metric-family-toggle').all()) {
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    }
    await expect(page.locator('[data-metric-id="stage_elapsed_hours"]')).toBeVisible()
    const row = page.locator(`[data-testid="advice-row"][data-recommendation="${done.recommendationId}"]`)
    await row.getByRole('button').click()
    // The effect tables are counted server-wide (the fixture run shares one database across specs),
    // so the snapshot sits right around the one click that must change none of them.
    const before = effects()
    await page.getByTestId('advice-decide-accepted').click()
    await expect(page.getByTestId('advice-current-decision')).toBeVisible()
    await page.getByTestId('metrics-view').screenshot({ path: info.outputPath('walkthrough-advice-accepted.png') })
    // Accepting advice dispatched nothing and edited nothing (Table H).
    const after = effects()
    expect(after).toEqual(before)

    // A restart two days later at 10:00 UTC: one catch-up, the skipped date named, pruning rewrites nothing.
    const today = new Date()
    const restartAt = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 2, 10)
    const restarted = restartAndPrune(done.teamId, restartAt)
    expect(restarted.digests.at(-1)!.kind).toBe('catch-up')
    expect(restarted.digests.filter(d => d.kind === 'catch-up')).toHaveLength(1)
    expect(new Set(restarted.digests.map(d => d.date)).size).toBe(restarted.digests.length)
    expect(restarted.misses.length).toBeGreaterThan(0)
    expect(restarted.decisions).toBe(1)
    expect(restarted.prunedDetail).toBe(0)
    await page.getByTestId('metrics-refresh').click()
    await expect(page.getByTestId('system-digest').filter({ has: page.getByTestId('digest-catch-up') })).toHaveCount(1)
    await expect(page.getByTestId('digest-miss').first()).toBeVisible()
    await page.getByTestId('system-digests').screenshot({ path: info.outputPath('walkthrough-digests.png') })

    // The export branch, on a copy and a spare port.
    const copy = join(exportDir, 'agentboard.db')
    copyFileSync(isolatedDb(), copy)
    const exported = exportBranch(copy, done.teamId)
    expect([exported.missing, exported.wrong, exported.ok]).toEqual([401, 401, 200])
    // The counters are lifetime totals: the gap neither loses nor recounts what was counted.
    expect(exported.before).toBeGreaterThan(0)
    expect(exported.after).toBe(exported.before)
    // One series per account, never per team: the shared database holds other specs' accounts too, so
    // the account's report fanned out to two teams adds no series and moves its own from 1 (100%) to 0.6.
    const ending = (lines: string[], value: string) => lines.filter(l => l.endsWith(` ${value}`)).length
    expect(exported.quotaSeries).toHaveLength(exported.quotaBefore.length)
    expect(ending(exported.quotaBefore, '1') - ending(exported.quotaSeries, '1')).toBe(1)
    expect(ending(exported.quotaSeries, '0.6') - ending(exported.quotaBefore, '0.6')).toBe(1)
    for (const series of exported.quotaSeries) expect(series).not.toContain('team')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(exportDir, { recursive: true, force: true })
  }
})
