// End-to-end process metrics on a fixture team (team-process-metrics 11.1),
// against the SDK-free fixture and the isolated durable DB. Two reviewer
// chats start under two versions of `reviewers.md` (each start's group-file
// hash recorded by the driver's spawn hook), each runs a fixture turn, then
// results and review findings go through the task tool handlers bound to the
// dev and reviewer sessions and the lead closes the tasks. `team_metrics` 7d
// sliced by group-file hash, read through its tool handler, must match what
// the Metrics tab shows for the same window and slice: every metric's value
// and n, and every slice row's key, value, and n.
// Local execution requires the fixture webServer (KAWAI_CHAT_FIXTURE=1);
// CI runs it — never run test:e2e against a live kawai server.
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureSessions } from './support/teamAreas'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

interface MetricRead { id: string; text: string; n: number; slices: Array<{ key: string; text: string; n: number }> | null }

function isolatedDb(): string {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse touching a non-isolated database')
  return dbPath
}

// Scripts answer through process.stdout.write: the runner sets FORCE_COLOR,
// under which bun's console.log colors a printed number.
function bunScript(script: string, input: unknown): string {
  return execFileSync('bun', ['-e', script], { cwd: process.cwd(), input: JSON.stringify(input), encoding: 'utf8' })
}

/** How many rows of `table` a session has, read from the isolated DB. */
function rowsOf(table: 'agent_starts' | 'chat_turn_usage', sessionId: string): number {
  return Number(bunScript(`
    import { Database } from 'bun:sqlite';
    const [file, table, sessionId] = JSON.parse(await Bun.stdin.text());
    const db = new Database(file, { readonly: true });
    db.exec('PRAGMA busy_timeout = 5000');
    process.stdout.write(String(db.prepare('SELECT COUNT(*) AS n FROM ' + table + ' WHERE session_id = ?').get(sessionId).n));
  `, [isolatedDb(), table, sessionId]).trim())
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
  // The agent starts on attach; its start row carries the group file's hash at that moment.
  await expect.poll(() => rowsOf('agent_starts', id), { timeout: 15_000 }).toBeGreaterThan(0)
  return id
}

/** One fixture turn in the selected chat, recorded in chat_turn_usage. */
async function runTurn(page: Page, sessionId: string, text: string) {
  await page.getByLabel('Message Claude').fill(text)
  await page.getByLabel('Message Claude').press('Enter')
  await expect.poll(() => rowsOf('chat_turn_usage', sessionId), { timeout: 15_000 }).toBeGreaterThan(0)
}

/**
 * Tasks created by the lead, a result per task submitted by the dev, review
 * findings by the reviewer of each version (v1 fails 2 of 3, v2 fails 1 of 3),
 * then every task closed by the lead — all through the task tool handlers
 * bound to those sessions. Returns `team_metrics` 7d sliced by group-file hash,
 * read through its tool handler and formatted as the tab formats it.
 */
function workAndRead(root: string, ids: { lead: string; dev: string; rev1: string; rev2: string }): MetricRead[] {
  // The stores log to stdout too; the read follows the last marker.
  return JSON.parse(bunScript(`
    import { initDatabase } from './src/server/db';
    import { AssignmentStore } from './src/server/team/assignmentStore';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { TaskStore } from './src/server/team/taskStore';
    import { TaskService } from './src/server/team/TaskService';
    import { TaskResultService } from './src/server/team/TaskResultService';
    import { taskHandlers } from './src/server/team/taskTools';
    import { resolveTeam } from './src/server/team/teamIdentity';
    import { MetricsReader } from './src/server/metrics/computeMetrics';
    import { metricsHandlers } from './src/server/metrics/metricsTools';
    import { METRIC_DEF_BY_ID } from './src/shared/processMetrics';
    import { formatValue } from './src/client/components/team/metrics/metricFormat';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const [file, root, ids] = JSON.parse(await Bun.stdin.text());
    const sessions = initDatabase({ path: file });
    sessions.db.exec('PRAGMA busy_timeout = 5000');
    const deps = { getSession: id => sessions.getChatSession(id) };
    const mail = new MailboxStore(sessions.db);
    const tasks = new TaskService(new TaskStore(sessions.db, mail, new AssignmentStore(sessions.db, mail)), deps);
    const results = new TaskResultService(tasks, deps);
    const lead = taskHandlers(tasks, ids.lead, results);
    const dev = taskHandlers(tasks, ids.dev, results);
    const verdicts = [[ids.rev1, 'fail'], [ids.rev1, 'fail'], [ids.rev1, 'pass'], [ids.rev2, 'pass'], [ids.rev2, 'pass'], [ids.rev2, 'fail']];
    // Each write re-runs whole on SQLITE_BUSY: the server is a second writer,
    // and the deferred read→write upgrade bypasses the busy handler. The one
    // exception is task_submit_findings below: it commits more than once.
    for (const [index, [reviewerId, verdict]] of verdicts.entries()) {
      const task = await retryOnSqliteBusy(() => lead.task_create({ title: 'Metrics task ' + (index + 1), direction: 'Build it' }));
      await retryOnSqliteBusy(() => dev.task_update_status({ task_id: task.id, status: 'active' }));
      const result = await retryOnSqliteBusy(() => dev.task_submit_result({ task_id: task.id, summary: 'Built ' + (index + 1), commit: 'c0ffee' + index }));
      // Not retried: submitFindings makes three autocommits (the findings
      // INSERT, then the journal note's INSERT and UPDATE), so a BUSY after
      // the first would duplicate them on a re-run — and a duplicated fail
      // verdict would flip the rates this spec asserts. Autocommit statements
      // start from TRANS_NONE and take the busy handler.
      await taskHandlers(tasks, reviewerId, results).task_submit_findings({ task_id: task.id, result_id: result.id, kind: 'review', verdict, findings: verdict === 'fail' ? 'Missing tests' : 'Looks right' });
      await retryOnSqliteBusy(() => lead.task_update_status({ task_id: task.id, status: 'done' }));
    }
    const teamId = (await resolveTeam(root)).teamId;
    const tool = metricsHandlers({ teamOf: () => teamId, reader: new MetricsReader(sessions.db) }, ids.lead);
    const read = await tool.team_metrics({ window: '7d', slice: { kind: 'groupFileHash' } });
    const text = (id, value) => formatValue(value, METRIC_DEF_BY_ID.get(id).unit);
    process.stdout.write('\\n@@metrics@@' + JSON.stringify(read.metrics.map(metric => ({
      id: metric.id, text: text(metric.id, metric.value), n: metric.n,
      slices: metric.slices ? metric.slices.map(row => ({ key: row.key, text: text(metric.id, row.value), n: row.n })) : null,
    }))));
    sessions.close();
  `, [isolatedDb(), root, ids]).split('@@metrics@@').at(-1)!)
}

/** What the Metrics tab shows for every metric row: value, n, and slice rows. */
async function readTab(page: Page): Promise<MetricRead[]> {
  return page.getByTestId('metric-row').evaluateAll(rows => rows.map(row => {
    const n = (el: Element | null) => Number((el?.textContent ?? '').replace('n=', ''))
    const slices = row.querySelector('[data-testid="metric-slices"]')
    return {
      id: row.getAttribute('data-metric-id')!,
      text: row.querySelector('[data-testid="metric-value"]')!.textContent!,
      n: n(row.querySelector('[data-testid="metric-n"]')),
      slices: slices ? [...slices.querySelectorAll('[data-testid="metric-slices-row"]')].map(cells => ({
        key: cells.getAttribute('data-key')!,
        text: cells.children[1]!.textContent!,
        n: n(cells.children[2]!),
      })) : null,
    }
  }))
}

test('team_metrics 7d sliced by reviewer prompt version matches the Metrics tab', async ({ page }, info) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-process-metrics-')))
  const groups = join(root, '.kawai/groups')
  mkdirSync(groups, { recursive: true })
  writeFileSync(join(groups, 'lead.md'), '---\nlabel: Lead\ncanCreateTasks: true\n---\nPlan the work')
  writeFileSync(join(groups, 'devs.md'), '---\nlabel: Devs\n---\nBuild what the task says')
  writeFileSync(join(groups, 'reviewers.md'), '---\nlabel: Reviewers\n---\nReview the result.')
  try {
    await page.goto('/')
    const lead = await createChat(page, root, 'Metrics lead', 'lead', 'Lead')
    const dev = await createChat(page, root, 'Metrics dev', 'devs', 'Devs')
    const rev1 = await createChat(page, root, 'Reviewer v1', 'reviewers', 'Reviewers')
    await runTurn(page, rev1, 'Review the first batch')
    // A new reviewer prompt version: the next reviewer start hashes the edited file.
    writeFileSync(join(groups, 'reviewers.md'), '---\nlabel: Reviewers\n---\nRun the tests before reading the diff, then review the result.')
    const rev2 = await createChat(page, root, 'Reviewer v2', 'reviewers', 'Reviewers')
    await runTurn(page, rev2, 'Review the second batch')

    const expected = workAndRead(root, { lead, dev, rev1, rev2 })
    const findings = expected.find(metric => metric.id === 'finding_fail_rate')!
    // Both reviewer versions appear as their own slice rows, three findings each.
    expect(findings.slices?.map(row => row.n)).toEqual([3, 3])
    expect(findings.slices?.map(row => row.text).sort()).toEqual(['33.3%', '66.7%'])
    expect(expected.find(metric => metric.id === 'tokens_total')!.slices?.length).toBe(2)

    await page.evaluate(teamKey => { window.location.hash = `#/team/${encodeURIComponent(teamKey)}/metrics` }, root)
    await expect(page.getByTestId('metrics-view')).toBeVisible()
    await page.getByTestId('metrics-window-7d').click()
    await page.getByTestId('metrics-slice').selectOption('groupFileHash')
    await page.getByTestId('metrics-refresh').click()
    for (const toggle of await page.getByTestId('metric-family-toggle').all()) {
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click()
    }
    await expect(page.locator('[data-metric-id="finding_fail_rate"] [data-testid="metric-slices-row"]')).toHaveCount(2)
    await page.locator('[data-testid="metric-family"][data-family="quality"]').screenshot({ path: info.outputPath('metrics-by-reviewer-version.png') })

    const shown = await readTab(page)
    expect(shown.map(metric => metric.id).sort()).toEqual(expected.map(metric => metric.id).sort())
    const byId = new Map(shown.map(metric => [metric.id, metric]))
    for (const metric of expected) expect(byId.get(metric.id), metric.id).toEqual(metric)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

// @covers: team-process-metrics › Tool metric drill-down opens the first failed call › Open an abandoned streak
test('Tools browser: real failed turn, stable paging, separate status, readable reveal after detail prune and explicit missing target',async({page},info)=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'kawai-tools-browser-')))
  const groups=join(root,'.kawai/groups')
  mkdirSync(groups,{recursive:true})
  writeFileSync(join(groups,'readers.md'),'---\nlabel: Metrics readers\n---\nRead tool metrics')
  const replies:Array<{total:number;entries:Array<{factId:number}>;nextCursor:string|null}>=[]
  page.on('websocket',socket=>socket.on('framereceived',frame=>{
    const message=JSON.parse(String(frame.payload))
    if(message.type==='process-tool-drill-page'&&!message.error)replies.push(message)
  }))
  try {
    await page.goto('/')
    const sessionId=await createChat(page,root,'Tool metrics reader','readers','Metrics readers')
    await runTurn(page,sessionId,'tool fail')
    await expect(page.getByTestId('chat-view').getByText(/^Turn complete · success · /)).toHaveCount(1)
    const facts=JSON.parse(bunScript(`
      import {Database} from 'bun:sqlite';
      import {ObservationStore} from './src/server/metrics/observations/store';
      const [file,sessionId]=JSON.parse(await Bun.stdin.text());
      const db=new Database(file);db.exec('PRAGMA busy_timeout = 5000');
      const row=db.prepare("SELECT * FROM process_observations WHERE session_id=? AND kind='tool_streak' AND json_extract(data,'$.resolution')='abandoned' ORDER BY seq DESC LIMIT 1").get(sessionId);
      if(!row)throw Error('real failed turn produced no abandoned streak');
      const store=new ObservationStore(db);
      const ids=[row.seq];let missingId;
      db.transaction(()=>{
        for(let i=0;i<52;i++){
          const at=new Date(Date.parse(row.observed_at)-i-1).toISOString();
          const added=store.record({kind:'tool_streak',sourceKey:'browser-streak-'+i,teamId:row.team_id,
            sessionId,turnId:'browser-'+i,toolCallId:i===51?'missing-browser-anchor':row.tool_call_id,
            observedAt:at,data:{tool:'Bash',toolKind:'builtin',label:'Bash',length:2,resolution:'abandoned',
              firstAt:new Date(Date.parse(at)-1000).toISOString(),closedAt:at}});
          ids.push(added.seq);if(i===51)missingId=added.seq;
        }
        // Age only interval detail, then use the real retention mechanism.
        db.prepare("UPDATE process_observations SET recorded_at=? WHERE kind='tool' AND session_id=?")
          .run(new Date(Date.now()-15*86400000).toISOString(),sessionId);
        store.prune();
      }).immediate();
      const detail=db.prepare("SELECT count(*) n FROM process_observations WHERE kind='tool' AND session_id=?").get(sessionId).n;
      const total=db.prepare("SELECT count(*) n FROM process_observations WHERE kind='tool_streak' AND session_id=? AND json_extract(data,'$.resolution')='abandoned'").get(sessionId).n;
      process.stdout.write(JSON.stringify({ids,missingId,factId:row.seq,firstCallId:row.tool_call_id,detail,total}));
      db.close();
    `,[isolatedDb(),sessionId]))
    expect(facts.detail).toBe(0)
    expect(facts.total).toBe(53)
    const openMetrics=async()=>{
      await page.evaluate(teamKey=>{window.location.hash='#/team/'+encodeURIComponent(teamKey)+'/metrics/3d'},root)
      await expect(page.getByTestId('metrics-view')).toBeVisible()
      await page.getByTestId('metrics-refresh').click()
      await expect(page.getByTestId('tool-drill-total')).toHaveText('Abandoned streaks: 53')
    }
    await openMetrics()
    const status=page.getByTestId('tool-measurement-status')
    await expect(status).toContainText('Tool collection recovery:')
    await expect(status).toContainText('Tool export: active since')
    await expect(status).toContainText('does not establish collection completeness')
    await page.getByRole('button',{name:'Show all abandoned streaks',exact:true}).click()
    await expect.poll(()=>replies.length).toBe(1)
    expect(replies[0]!.entries).toHaveLength(50)
    expect(replies[0]!.total).toBe(53)
    expect(replies[0]!.nextCursor).not.toBeNull()
    await page.getByRole('button',{name:'Load next page',exact:true}).click()
    await expect.poll(()=>replies.length).toBe(2)
    expect(replies[1]!.entries).toHaveLength(3)
    expect(replies[1]!.total).toBe(53)
    expect(replies[1]!.nextCursor).toBeNull()
    expect(replies.flatMap(p=>p.entries.map(e=>e.factId))).toEqual(facts.ids)
    await expect(page.getByRole('button',{name:'Load next page',exact:true})).toHaveCount(0)
    await page.getByTestId('metrics-view').screenshot({path:info.outputPath('tools-paging-wide.png')})
    await page.setViewportSize({width:390,height:844})
    await expect(status).toBeVisible()
    await page.screenshot({path:info.outputPath('tools-status-narrow.png')})
    await page.getByRole('button',{name:'Open abandoned streak '+facts.factId,exact:true}).click()
    await expect(page.getByTestId('chat-view')).toContainText('Tool metrics reader')
    const anchor=page.locator('[data-anchor-id="tool:'+facts.firstCallId+'"]')
    await expect(anchor).toHaveClass(/chat-reveal/)
    await expect(anchor).toHaveAttribute('open','')
    await expect(page.getByTestId('chat-reveal-outcome')).toHaveCount(0)
    await page.screenshot({path:info.outputPath('tools-first-call-revealed.png')})
    await openMetrics()
    await page.getByRole('button',{name:'Show all abandoned streaks',exact:true}).click()
    await page.getByRole('button',{name:'Load next page',exact:true}).click()
    await page.getByRole('button',{name:'Open abandoned streak '+facts.missingId,exact:true}).click()
    await expect(page.getByTestId('chat-reveal-outcome')).toHaveText('Tool call reveal: not-found.')
  }finally{rmSync(root,{recursive:true,force:true})}
})

/**
 * rework-loop-metrics task 2.4: 12 tasks blocked 32 days before now, idle in the 7d window, and 12 tasks each with an
 * execution of 2 h and a fix of 44 h, all through the production stores at fixed past times and closed an hour before
 * now, so every value the tab shows is still while it loads. Returns `team_metrics` 7d's bottleneck entries as the
 * tab formats them.
 */
function seedBottlenecks(root: string): Array<{ rule: string; facts: string }> {
  return JSON.parse(bunScript(`
    import { initDatabase } from './src/server/db';
    import { AssignmentStore } from './src/server/team/assignmentStore';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { TaskStore } from './src/server/team/taskStore';
    import { resolveTeam } from './src/server/team/teamIdentity';
    import { MetricsReader } from './src/server/metrics/computeMetrics';
    import { metricsHandlers } from './src/server/metrics/metricsTools';
    import { bottleneckFacts } from './src/client/components/team/metrics/metricFormat';
    const [file, root] = JSON.parse(await Bun.stdin.text());
    const sessions = initDatabase({ path: file });
    sessions.db.exec('PRAGMA busy_timeout = 5000');
    const mail = new MailboxStore(sessions.db);
    const assignments = new AssignmentStore(sessions.db, mail);
    const tasks = new TaskStore(sessions.db, mail, assignments);
    const teamId = (await resolveTeam(root)).teamId;
    const human = { kind: 'human', sessionId: null };
    const H = 3600000, D = 24 * H, now = Date.now();
    const at = ms => new Date(now - ms).toISOString();
    const dispatch = (taskId, time, handoff) => {
      const message = mail.enqueue({ teamId, toKind: 'group', toId: 'devs', fromSession: null, fromGroup: null, originPath: root, body: 'instruction', taskId }, at(time));
      assignments.insert({ teamId, taskId, requestKey: 'k-' + message.id, targetKind: 'group', targetId: 'devs', role: 'devs', instruction: 'i',
        creator: human, messageId: message.id, ...(handoff ? { handoff } : {}) }, at(time));
      mail.claim(message.id, 'dev', at(time));
      mail.markDelivered(message.id, at(time));
    };
    const result = (taskId, time) => tasks.results.insert({ teamId, taskId, summary: 's', commit: 'c', diff: null, worktree: null, tests: [],
      limitations: null, taskRevision: 1, submittedBy: { kind: 'agent', sessionId: 'dev' } }, at(time));
    sessions.db.transaction(() => {
      for (let i = 0; i < 12; i++) {
        const idle = tasks.create({ teamId, title: 'Idle ' + i, direction: 'd', creator: human }, at(33 * D));
        tasks.setStatus(idle.id, 'blocked', undefined, undefined, at(32 * D));
        const worked = tasks.create({ teamId, title: 'Reworked ' + i, direction: 'd', creator: human }, at(48 * H));
        dispatch(worked.id, 48 * H, null);
        const first = result(worked.id, 46 * H);
        dispatch(worked.id, 46 * H, { kind: 'fix', resultId: first.id, expectedResponse: null });
        result(worked.id, 2 * H);
        tasks.setStatus(worked.id, 'done', undefined, undefined, at(H));
      }
    }).immediate();
    const tool = metricsHandlers({ teamOf: () => teamId, reader: new MetricsReader(sessions.db) }, 'reader');
    const read = await tool.team_metrics({ window: '7d', detail: 'full' });
    process.stdout.write('\\n@@entries@@' + JSON.stringify(read.bottlenecks.map(entry => ({ rule: entry.rule, facts: bottleneckFacts(entry).join(' · ') }))));
    sessions.close();
  `, [isolatedDb(), root]).split('@@entries@@').at(-1)!)
}

test('rework-loop-metrics 2.4: the Metrics tab lists the whole bottleneck assessment, rework with its form and idle backlog with its median age', async ({ page }, info) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kawai-bottlenecks-')))
  const groups = join(root, '.kawai/groups')
  mkdirSync(groups, { recursive: true })
  writeFileSync(join(groups, 'readers.md'), '---\nlabel: Backlog readers\n---\nRead the bottlenecks')
  try {
    await page.goto('/')
    await createChat(page, root, 'Backlog witness', 'readers', 'Backlog readers')
    const expected = seedBottlenecks(root)
    // The tool's read: rework in its execution form (528 of 552 agent hours) and 12 idle tasks of 33 days.
    expect(expected.find(entry => entry.rule === 'rework')?.facts).toBe('95.7% share · 528 h · 12 tasks · fix over fix and execution time · sufficient sample')
    expect(expected.find(entry => entry.rule === 'idle-backlog')?.facts).toBe('78.1% share · 2016 h · 12 tasks · median age 33 d · sufficient sample')
    await page.evaluate(teamKey => { window.location.hash = `#/team/${encodeURIComponent(teamKey)}/metrics/7d` }, root)
    await expect(page.getByTestId('metrics-view')).toBeVisible()
    await page.getByTestId('metrics-refresh').click()
    const rows = page.getByTestId('metrics-bottleneck')
    await expect(rows).toHaveCount(expected.length)
    const shown = await rows.evaluateAll(items => items.map(item => ({
      rule: item.getAttribute('data-rule')!, facts: item.querySelector('[data-testid="metrics-bottleneck-facts"]')!.textContent!,
    })))
    expect(shown).toEqual(expected)
    await page.getByTestId('metrics-bottlenecks').screenshot({ path: info.outputPath('metrics-bottlenecks.png') })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
