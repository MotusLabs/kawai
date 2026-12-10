// The mailbox composition the session-affinity routing tests drive
// (fix-round-session-affinity, tasks 1.1 and 2.x): a real SessionMailbox —
// dispatcher, ProfileRouter, staffing, the task store on the same handle —
// over a real git repository with one linked worktree, so task mail is
// scoped to that worktree exactly as in production. Members are chat
// records the test sets; their drivers record deliveries into a JSONL
// transcript (the receipt the restart reconciliation reads). Knobs: the
// clock, a `prepare` hook that runs inside the dispatcher's awaited
// prepare (a human turn starting there), the spawn outcome, a rule
// override on the composition's own RuleRegistry, and, with no override, a
// real rule file in the case's home loaded through the registry's Worker
// reload (`configureRule`).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanGitEnv } from '../git/gitCommand'
import { type ChatSessionRecord, type SessionDatabase } from '../db'
import type { ChatAgentDriver } from '../chat/provider/driver'
import { formatEnvelope } from '../team/envelope'
import type { GroupCatalog } from '../team/groupCatalog'
import type { SessionTeams } from '../team/sessionTeams'
import { SessionMailbox } from '../team/sessionMailbox'
import { loadTeamGroups } from '../team/teamGroups'
import { clearTeamCache, resolveTeam, type TeamIdentity } from '../team/teamIdentity'
import type { SpawnRequest, SpawnResult } from '../team/staffing'
import type { RouteResult } from '../team/dispatcher'
import type { RouteContext, RouteDecision, RouteDecisionLogEntry } from '../../shared/routing'
import type { ChatPeerMessage } from '../../shared/chat'
import type { TeamMessage } from '../../shared/team'
import { NULL_OWNERSHIP } from '../plans/execution/executionOwnership'
import { freshTestDatabase } from './helpers/testDatabase'
import { forkedRoute, installReservationCounter, type ForkEntry, type ForkHost } from './sessionAffinityFork'

export function git(args: string[], cwd?: string): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`)
  return result.stdout
}

/** The repository and its worktree, shared by a file's cases. */
export interface AffinityRepo { root: string; repo: string; feature: string; other: string; team: TeamIdentity }

export async function createAffinityRepo(prefix: string): Promise<AffinityRepo> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  const repo = path.join(root, 'repo')
  const feature = path.join(root, 'feature')
  const other = path.join(root, 'other')
  git(['init', '-q', repo])
  git(['-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init'], repo)
  git(['worktree', 'add', '-q', '-b', 'feature', feature], repo)
  git(['worktree', 'add', '-q', '-b', 'other', other], repo)
  clearTeamCache()
  return { root, repo, feature, other, team: await resolveTeam(repo) }
}

export function removeAffinityRepo(repo: AffinityRepo): void {
  fs.rmSync(repo.root, { recursive: true, force: true })
}

export interface AffinityMail {
  runtime: SessionMailbox
  db: SessionDatabase
  records: Map<string, ChatSessionRecord>
  deliveries: Array<{ sessionId: string; messageId: string }>
  spawnCalls: SpawnRequest[]
  restores: string[]
  decisions: RouteDecisionLogEntry[]
  errors: unknown[]
  /** Every router call in order: the attempt, the clock it read, and the message's stored preference then. */
  routeCalls: Array<{ messageId: string; attempt: number; at: number; result?: RouteResult }>
  /** The order of prepare and route events (the retry's await). */
  events: string[]
  clock: { now: number }
  /** Runs inside the dispatcher's awaited prepare, before the claim. */
  onPrepare: ((sessionId: string) => void | Promise<void>) | null
  /** Runs before each route() call reads the clock (a clock moving between a refusal and its retry). */
  beforeRoute: ((attempt: number) => void) | null
  /** A configured rule for a group; null = none. */
  rule: ((ctx: RouteContext) => RouteDecision | Promise<RouteDecision>) | null
  /** Every context the rule was called with. */
  ruleCalls: RouteContext[]
  /** The case's home directory: user-level rule files live under its `.kawai/routing/`. */
  home: string
  /** Write `~/.kawai/routing/<groupId>.ts` with `source` (or remove it for null) in the case's home, and reload the registry's Workers. */
  configureRule: (groupId: string, source: string | null) => Promise<void>
  spawnMode: 'ok' | 'fail'
  member: (sessionId: string, extra?: Partial<ChatSessionRecord>) => ChatSessionRecord
  writeGroup: (id: string, frontmatter: string) => Promise<void>
  /** Notify and drain chained passes. */
  settle: () => Promise<void>
  task: (input?: { worktree?: string | null; owner?: string | null }) => string
  enqueue: (input: { taskId?: string | null; toId?: string; deliverAt?: string | null; createdAt?: string; affinityTask?: string | null; preferredSession?: string | null }) => string
  /** A final limit event cooling `profileId` until `untilMs` (the real limit store). */
  cool: (profileId: string, untilMs: number) => void
  /** The task's journal lines about a preferred session. */
  preferenceLines: (taskId: string) => string[]
  /**
   * Between property runs on one composition: dead-letter every unsettled
   * message, forget every member, clear the rule, the cached holds, and the
   * recorded calls, and set the clock.
   */
  reset: (now: number) => Promise<void>
  /** PA1: fork every routing decision of a message naming a preferred session (sessionAffinityFork.ts). */
  fork: boolean
  /** Each forked decision with its actual counterpart and admission effects. */
  forkLog: ForkEntry[]
  /** Reservation rows inserted into `team_spawns` on this connection so far, all or one message's. */
  reservations: (messageId?: string) => number
  /** A second SessionMailbox over the same database (a server restart), started. */
  restart: () => SessionMailbox
  close: () => Promise<void>
}

/**
 * `db`: run over another bench's database (the real Apply's, for a race
 * with Apply); the caller closes it. `keepGroups`: keep the repository's
 * existing group files.
 */
export async function createAffinityMail(repo: AffinityRepo, options: { start?: boolean; db?: Pick<SessionDatabase, 'db' | 'close'>; keepGroups?: boolean } = {}): Promise<AffinityMail> {
  const dirCase = fs.mkdtempSync(path.join(repo.root, 'case-'))
  const home = path.join(dirCase, 'home')
  const transcript = path.join(dirCase, 'transcript.jsonl')
  fs.writeFileSync(transcript, '')
  if (!options.keepGroups) fs.rmSync(path.join(repo.repo, '.kawai'), { recursive: true, force: true })
  const db = (options.db ?? freshTestDatabase(path.join(dirCase, 'db.sqlite'))) as SessionDatabase
  const records = new Map<string, ChatSessionRecord>()
  let catalog: GroupCatalog = (await loadTeamGroups(repo.repo, home)).catalog
  const drivers = new Map<string, ChatAgentDriver>()
  const runtimes: SessionMailbox[] = []
  const state = {
    deliveries: [] as AffinityMail['deliveries'], spawnCalls: [] as SpawnRequest[], restores: [] as string[],
    decisions: [] as RouteDecisionLogEntry[], errors: [] as unknown[], routeCalls: [] as AffinityMail['routeCalls'],
    events: [] as string[],
  }
  const harness = {} as AffinityMail
  const reservations = installReservationCounter(db.db)
  let forkLock: Promise<void> = Promise.resolve()
  const forkHost: ForkHost = {
    db: db.db, runtime: () => harness.runtime, records, forkSpawns: null, spawnCalls: state.spawnCalls, decisions: state.decisions,
    lists: () => [state.decisions, state.events, state.errors, state.restores, harness.ruleCalls],
  }
  const member = (sessionId: string, extra: Partial<ChatSessionRecord> = {}): ChatSessionRecord => {
    const row: ChatSessionRecord = {
      sessionId, name: sessionId, projectPath: repo.feature, sdkSessionId: null, status: 'waiting', createdAt: '', lastActivityAt: '', groupId: 'devs', ...extra,
    }
    records.set(sessionId, row)
    return row
  }
  const driverFor = (sessionId: string): ChatAgentDriver => {
    const existing = drivers.get(sessionId)
    if (existing) return existing
    const driver = {
      getPendingRequests: () => [],
      interrupt: async () => {},
      deliver: (envelope: ChatPeerMessage) => {
        state.deliveries.push({ sessionId, messageId: envelope.messageId })
        fs.appendFileSync(transcript, JSON.stringify({ type: 'user', message: { content: formatEnvelope(envelope) } }) + '\n')
        records.get(sessionId)!.status = 'working'
      },
    } as unknown as ChatAgentDriver
    drivers.set(sessionId, driver)
    return driver
  }
  const teamsStub = {
    teamOf: (id: string) => (records.has(id) && records.get(id)!.projectPath !== repo.root ? repo.team : undefined),
    catalogOf: () => catalog,
    groupInfo: () => ({ missing: false }),
  } as unknown as SessionTeams
  const build = (): SessionMailbox => {
    const runtime = new SessionMailbox(db.db, {
      ownership: NULL_OWNERSHIP, onTaskResultWrite: () => {},
      teams: teamsStub,
      records: () => records.values(),
      getRecord: id => records.get(id),
      getDriver: id => (records.has(id) ? driverFor(id) : undefined),
      available: rec => rec.archivedAt == null,
      startBlocker: rec => rec.archivedAt != null ? 'This chat is archived and read-only' : null,
      prepare: async id => {
        state.events.push(`prepare:${id}`)
        await harness.onPrepare?.(id)
        state.events.push(`prepared:${id}`)
      },
      restore: id => { state.restores.push(id) },
      watchReceipt: () => {}, archive: () => ({ ok: true }), hasLiveWorkers: () => false, hasRunningBackgroundTasks: () => false,
      spawn: async (request): Promise<SpawnResult> => {
        // A fork records the spawn it would make and makes nobody.
        if (forkHost.forkSpawns !== null) { forkHost.forkSpawns.push(request); return { ok: true, sessionId: 'fork-spawned' } }
        state.spawnCalls.push(request)
        if (harness.spawnMode === 'fail') return { ok: false, error: 'spawn refused in this test' }
        const sessionId = `spawned-${state.spawnCalls.length}`
        member(sessionId, { projectPath: request.projectPath, groupId: request.groupId, spawned: true, taskId: request.taskId ?? null,
          ...(request.profileId ? { claudeProfileId: request.profileId } : {}) })
        return { ok: true, sessionId }
      },
      transcriptFor: () => transcript,
      homeDir: home,
      now: () => harness.clock.now,
      onRouteDecision: entry => { state.decisions.push(entry) },
      onError: error => { state.errors.push(error) },
    })
    // The rule seam: the composition's own registry answers with the test's rule, or, without one, from its loaded files.
    const loaded = runtime.rules.rule.bind(runtime.rules)
    runtime.rules.rule = groupId => harness.rule === null ? loaded(groupId) : {
      route: async (ctx: RouteContext) => { harness.ruleCalls.push(ctx); return harness.rule!(ctx) },
    } as never
    // Every route() call, in order, with the attempt and the clock it read.
    const route = runtime.router.route.bind(runtime.router)
    runtime.router.route = async (message, view) => {
      harness.beforeRoute?.(view.attempt)
      state.events.push(`route:${view.attempt}`)
      const call: AffinityMail['routeCalls'][number] = { messageId: message.id, attempt: view.attempt, at: harness.clock.now }
      state.routeCalls.push(call)
      call.result = harness.fork ? await forkedRoute(forkHost, route, message, view, harness.forkLog, reservations) : await route(message, view)
      return call.result
    }
    // The dispatcher routes groups concurrently. While forking, one message's whole turn (its route attempts, claim, and
    // push) runs at a time, so a fork and its decision read one state that no other group's turn changes in between.
    const dispatcher = runtime.dispatcher as unknown as { routeOne: (message: TeamMessage) => Promise<unknown> }
    const routeOne = dispatcher.routeOne.bind(dispatcher)
    dispatcher.routeOne = message => {
      if (!harness.fork) return routeOne(message)
      const turn = forkLock.then(() => routeOne(message))
      forkLock = turn.then(() => undefined, () => undefined)
      return turn
    }
    runtimes.push(runtime)
    return runtime
  }
  Object.assign(harness, {
    db, records, ...state,
    clock: { now: Date.parse('2026-12-09T12:00:00.000Z') },
    onPrepare: null, beforeRoute: null, rule: null, ruleCalls: [], spawnMode: 'ok' as const,
    home, fork: false, forkLog: [], reservations,
    configureRule: async (groupId: string, source: string | null) => {
      const file = path.join(home, '.kawai', 'routing', `${groupId}.ts`)
      if (source === null) fs.rmSync(file, { force: true })
      else { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, source) }
      await harness.runtime.rules.reload()
      for (const runtime of runtimes) runtime.router.invalidateHolds()
    },
    member,
    writeGroup: async (id: string, frontmatter: string) => {
      fs.mkdirSync(path.join(repo.repo, '.kawai', 'groups'), { recursive: true })
      fs.writeFileSync(path.join(repo.repo, '.kawai', 'groups', `${id}.md`), `---\n${frontmatter}\n---\nWork.`)
      catalog = (await loadTeamGroups(repo.repo, home)).catalog
      for (const runtime of runtimes) runtime.router.invalidateHolds()
    },
    settle: async () => {
      harness.runtime.dispatcher.notify()
      for (let i = 0; i < 5; i++) { await harness.runtime.dispatcher.settled(); await Bun.sleep(2) }
    },
    task: (input: { worktree?: string | null; owner?: string | null } = {}) => harness.runtime.tasks.store.create({
      teamId: repo.team.teamId, title: 't', direction: 'd',
      creator: input.owner ? { kind: 'agent', sessionId: input.owner } : { kind: 'human', sessionId: null },
      worktree: input.worktree === undefined ? repo.feature : input.worktree,
    }).id,
    enqueue: input => harness.runtime.mailbox.store.enqueue({
      teamId: repo.team.teamId, toKind: 'group', toId: input.toId ?? 'devs', fromSession: null, fromKind: 'system', fromGroup: null,
      originPath: repo.repo, body: 'Work', taskId: input.taskId ?? null, deliverAt: input.deliverAt ?? null,
      ...(input.affinityTask ? { affinityTask: input.affinityTask } : {}),
      ...(input.preferredSession ? { preferredSession: input.preferredSession } : {}),
    }, input.createdAt ?? new Date(harness.clock.now).toISOString()).id,
    cool: (profileId: string, untilMs: number) => {
      harness.runtime.limits.record({
        profileId, sessionId: 'limit-source', groupId: 'devs', kind: 'rate_limit', final: true, status: 429,
        message: 'rate limited', resetsAt: new Date(untilMs).toISOString(), providerId: null, window: null,
      })
    },
    preferenceLines: (taskId: string) => harness.runtime.tasks.store.journal(taskId).map(entry => entry.text).filter(text => text.startsWith('preferred session ')),
    reset: async (now: number) => {
      await harness.runtime.dispatcher.settled()
      const open = db.db.prepare(`SELECT id FROM team_messages WHERE state IN ('queued', 'claimed', 'awaiting-request', 'spawning')`).all() as Array<{ id: string }>
      for (const row of open) harness.runtime.mailbox.store.deadLetter(row.id, 'property run ended')
      records.clear()
      harness.rule = null
      harness.onPrepare = null
      harness.beforeRoute = null
      harness.spawnMode = 'ok'
      harness.forkLog.length = 0
      for (const list of [harness.ruleCalls, state.deliveries, state.spawnCalls, state.restores, state.decisions, state.routeCalls, state.events, state.errors]) (list as unknown[]).length = 0
      harness.clock.now = now
      for (const runtime of runtimes) runtime.router.invalidateHolds()
      await harness.runtime.dispatcher.settled()
    },
    restart: () => {
      harness.runtime.close()
      harness.runtime = build()
      harness.runtime.start()
      return harness.runtime
    },
    close: async () => {
      for (let i = 0; i < 3; i++) { await harness.runtime.dispatcher.settled(); await Bun.sleep(2) }
      for (const runtime of runtimes) runtime.close()
      if (!options.db) db.close()
    },
  } satisfies Partial<AffinityMail>)
  harness.runtime = build()
  if (options.start ?? true) harness.runtime.start()
  return harness
}
