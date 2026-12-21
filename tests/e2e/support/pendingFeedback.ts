// Shared helpers for the team-pending-feedback browser oracles (OW4 in
// team-pending-feedback.spec.ts, OW5 in team-pending-feedback-ow5.spec.ts):
// session and team creation, the isolated-database seeding scripts, the
// socket taps that count the page's frames and hold the server's, and the
// area openers. Bodies move unchanged from the original single spec.
import { expect, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ClientMessage, ServerMessage } from '../../../src/shared/types'
import { ensureSessions } from './teamAreas'

export async function createChat(page: Page, root: string, name: string, group: string) {
  await ensureSessions(page)
  await page.getByRole('button', { name: 'New session', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: 'New Session' })
  await dialog.getByLabel('Project Path').fill(root)
  await expect(dialog.getByLabel('Group').locator('option', { hasText: 'Developers' })).toHaveCount(1)
  await dialog.getByLabel('Group').selectOption(group)
  await dialog.locator('input').last().fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByTestId('chat-view')).toContainText(name)
  return (await page.locator('[data-session-id^="chat-"]').filter({ hasText: name }).first().getAttribute('data-session-id'))!
}

/** Run a store script against the isolated database (refusing any other), atomically beside the live server. */
export function store(script: string, input: unknown): unknown {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  return JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const [file, input] = JSON.parse(await Bun.stdin.text());
    const db = new Database(file); db.exec('PRAGMA busy_timeout = 5000'); const store = new MailboxStore(db);
    const out = await retryOnSqliteBusy(() => db.transaction(() => { ${script} }).immediate());
    console.log(JSON.stringify(out ?? null)); db.close();
  `], { cwd: process.cwd(), input: JSON.stringify([dbPath, input]), encoding: 'utf8' }))
}

/** Seed one dead letter to the developer, due an hour from now once retried. */
export const seedDead = (team: string, dev: string, body: string) => store(`
  const message = store.enqueue({ teamId: input.team, fromSession: 'chat-lead', fromGroup: 'leads', originPath: input.team,
    toKind: 'session', toId: input.dev, body: input.body, deliverAt: new Date(Date.now() + 3600000).toISOString() });
  store.deadLetter(message.id, 'test dead letter');
  return message.id;
`, { team, dev, body }) as string

/** The page's socket, with the client's frames counted and chosen server frames held until released. */
export async function tapSocket(page: Page) {
  const sent: ClientMessage[] = []
  const received: ServerMessage[] = []
  const held: Array<() => void> = []
  let hold: (frame: ServerMessage) => boolean = () => false
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    const server = socket.connectToServer()
    socket.onMessage(message => {
      if (typeof message === 'string') sent.push(JSON.parse(message) as ClientMessage)
      server.send(message)
    })
    server.onMessage(message => {
      if (typeof message !== 'string') return
      if (hold(JSON.parse(message) as ServerMessage)) { held.push(() => socket.send(message)); return }
      received.push(JSON.parse(message) as ServerMessage)
      socket.send(message)
    })
  })
  return {
    retries: () => sent.filter(frame => frame.type === 'team-mailbox-retry'),
    withdraws: () => sent.filter(frame => frame.type === 'strategy-withdraw'),
    frames: (type: ClientMessage['type']) => sent.filter(frame => frame.type === type),
    // The server's frames that reached the page on arrival; a held one counts never.
    landed: (type: ServerMessage['type']) => received.filter(frame => frame.type === type),
    holdWhile: (predicate: (frame: ServerMessage) => boolean) => { hold = predicate },
    release: () => { hold = () => false; for (const send of held.splice(0)) send() },
  }
}

export async function openDelivery(page: Page, root: string) {
  await page.evaluate(team => { window.location.hash = `#/team/${encodeURIComponent(team)}/mailbox` }, root)
  const view = page.getByTestId('team-mailbox')
  await expect(view).toBeVisible()
  // The retried message is due later, so it lands in Scheduled, which starts collapsed.
  await view.getByTestId('mailbox-section-toggle-Scheduled').click()
  return view
}

/** Open the team's Strategy tab through its URL route, optionally deep-linking a sub-view. */
export async function openStrategy(page: Page, root: string, sub?: 'draft' | 'history') {
  await page.evaluate(([teamKey, subView]) => {
    window.location.hash = `#/team/${encodeURIComponent(teamKey)}/strategy${subView ? `/${subView}` : ''}`
  }, [root, sub] as const)
  const view = page.getByTestId('product-strategy')
  await expect(view).toBeVisible()
  return view
}

/**
 * Seed a task stuck in rework, held by `session`: an assignment whose
 * instruction mail is addressed to that session (so the task's row names it
 * as accountable and ReworkControl has a recipient), and three failing
 * review rounds, in one immediate transaction on the isolated database.
 */
export function seedReworkTask(root: string, session: string, title: string): string {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  return JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { MailboxStore } from './src/server/team/mailboxStore';
    import { AssignmentStore } from './src/server/team/assignmentStore';
    import { TaskStore } from './src/server/team/taskStore';
    import { resolveTeam } from './src/server/team/teamIdentity';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const [file, input] = JSON.parse(await Bun.stdin.text());
    const { teamId } = await resolveTeam(input.root);
    const db = new Database(file); db.exec('PRAGMA busy_timeout = 5000');
    const mail = new MailboxStore(db); const assignments = new AssignmentStore(db, mail);
    const tasks = new TaskStore(db, mail, assignments);
    const human = { kind: 'human', sessionId: null };
    const out = await retryOnSqliteBusy(() => db.transaction(() => {
      const task = tasks.create({ teamId, title: input.title, direction: 'Seeded by the pending feedback spec', creator: human });
      const instruction = mail.enqueue({ teamId, fromSession: 'chat-lead', fromGroup: 'leads', originPath: input.root,
        toKind: 'session', toId: input.session, body: 'Work on ' + input.title, taskId: task.id });
      assignments.insert({ teamId, taskId: task.id, requestKey: 'seed-' + task.id, targetKind: 'session', targetId: input.session,
        role: null, instruction: 'Work on it', creator: human, messageId: instruction.id });
      for (let round = 0; round < 3; round++) {
        const result = tasks.results.insert({ teamId, taskId: task.id, summary: 'Seeded result', commit: null, diff: null, worktree: null,
          tests: [], limitations: null, taskRevision: task.revision, submittedBy: { kind: 'agent', sessionId: input.session } });
        tasks.results.insertFindings({ teamId, taskId: task.id, resultId: result.id, handoffId: null, kind: 'review', verdict: 'fail',
          findings: 'Round ' + (round + 1) + ': not yet', author: { kind: 'agent', sessionId: input.session } });
      }
      return task.id;
    }).immediate());
    console.log(JSON.stringify(out)); db.close();
  `], { cwd: process.cwd(), input: JSON.stringify([dbPath, { root, session, title }]), encoding: 'utf8' }))
}

// Browser oracle OW5 (design.md D7, D7b, "Production wiring" OW5): Threads
// paging, stranded waits and the routing reload, through the production
// client router. `tapLive` routes the page's socket like `tapSocket`, holds
// chosen server frames and releases them one at a time, and can close the
// socket so the client reconnects; frames held for a closed socket are
// dropped with it, as a real lost connection drops them.
export async function tapLive(page: Page) {
  const sent: ClientMessage[] = []
  let held: Array<{ frame: ServerMessage; deliver: () => void }> = []
  let hold: (frame: ServerMessage) => boolean = () => false
  let drop: (() => void) | null = null
  let connections = 0
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => {
    connections += 1
    const server = socket.connectToServer()
    let live = true
    drop = () => { live = false; held = []; void server.close(); void socket.close() }
    socket.onMessage(message => {
      if (typeof message === 'string') sent.push(JSON.parse(message) as ClientMessage)
      if (live) server.send(message)
    })
    server.onMessage(message => {
      if (!live) return
      if (typeof message === 'string') {
        const frame = JSON.parse(message) as ServerMessage
        if (hold(frame)) { held.push({ frame, deliver: () => socket.send(message) }); return }
      }
      socket.send(message)
    })
  })
  return {
    frames: <T extends ClientMessage['type']>(type: T) => sent.filter((frame): frame is Extract<ClientMessage, { type: T }> => frame.type === type),
    holdWhile: (predicate: (frame: ServerMessage) => boolean) => { hold = predicate },
    held: () => held.map(entry => entry.frame),
    /** Deliver the oldest held frame alone. */
    releaseOne: () => { held.shift()!.deliver() },
    connections: () => connections,
    /** Close the socket (both sides); the client reconnects on its own. */
    drop: () => drop!(),
  }
}

/** Seed `count` queued messages to the group (due in an hour, so nothing delivers them), oldest first, then `dead` dead letters older than all of them. */
export const seedPages = (team: string, count: number, dead: number) => store(`
  const later = new Date(Date.now() + 3600000).toISOString();
  for (let i = 0; i < input.dead; i++) {
    const message = store.enqueue({ teamId: input.team, fromSession: 'chat-lead', fromGroup: 'leads', originPath: input.team,
      toKind: 'group', toId: 'devs', body: 'Dead row ' + i, deliverAt: later });
    store.deadLetter(message.id, 'test dead letter');
  }
  for (let i = 0; i < input.count; i++) store.enqueue({ teamId: input.team, fromSession: 'chat-lead', fromGroup: 'leads',
    originPath: input.team, toKind: 'group', toId: 'devs', body: 'Paging row ' + i, deliverAt: later });
`, { team, count, dead })

export async function pagingTeam(prefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  mkdirSync(join(root, '.kawai/groups'), { recursive: true })
  writeFileSync(join(root, '.kawai/groups/devs.md'), '---\nlabel: Developers\n---\nBuild features')
  return root
}

export async function openThreads(page: Page, root: string) {
  await page.evaluate(team => { window.location.hash = `#/team/${encodeURIComponent(team)}/messages` }, root)
  const view = page.getByTestId('team-messages')
  await expect(view).toBeVisible()
  await expect(view.getByTestId('thread-row')).toHaveCount(50)
  return view
}

/**
 * Seed one recorded violation by `session` on the isolated database, so the
 * Audit tab offers Acknowledge on its row.
 */
export function seedViolation(root: string, session: string): string {
  const dbPath = process.env.KAWAI_DB_PATH!
  if (!dbPath.startsWith(process.env.E2E_TMUX_TMPDIR!)) throw new Error('Refuse seeding a non-isolated database')
  return JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite';
    import { OutboundStore } from './src/server/outbound/store';
    import { resolveTeam } from './src/server/team/teamIdentity';
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry';
    const [file, input] = JSON.parse(await Bun.stdin.text());
    const { teamId } = await resolveTeam(input.root);
    const db = new Database(file); db.exec('PRAGMA busy_timeout = 5000');
    const store = new OutboundStore(db);
    const id = 'obc-' + crypto.randomUUID();
    const out = await retryOnSqliteBusy(() => db.transaction(() => {
      store.insertCall({ id, teamId, sessionId: input.session, spawnId: 'seed', tool: 'Bash', toolUseId: 'seed-' + id,
        command: 'gh issue create -R other/repo --title x', truncated: false, rule: 'gh-write', verdict: 'violation',
        destination: 'github:other/repo', matches: '[]', classifierVersion: 3, cwd: input.root, createdAt: new Date().toISOString() });
      return id;
    }).immediate());
    console.log(JSON.stringify(out)); db.close();
  `], { cwd: process.cwd(), input: JSON.stringify([dbPath, { root, session }]), encoding: 'utf8' }))
}
