// The mailbox composition the session-affinity routing tests drive
// (fix-round-session-affinity, tasks 1.1 and 2.x): a real SessionMailbox —
// dispatcher, ProfileRouter, staffing, the task store on the same handle —
// over a real git repository with one linked worktree, so task mail is
// scoped to that worktree exactly as in production. Members are chat
// records the test sets; their drivers record deliveries into a JSONL
// transcript (the receipt the restart reconciliation reads). Knobs: the
// clock, a `prepare` hook that runs inside the dispatcher's awaited
// prepare (a human turn starting there), the spawn outcome, and a rule
// override on the composition's own RuleRegistry.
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
import type { RouteContext, RouteDecision, RouteDecisionLogEntry } from '../../shared/routing'
import type { ChatPeerMessage } from '../../shared/chat'
import { NULL_OWNERSHIP } from '../plans/execution/executionOwnership'
import { freshTestDatabase } from './helpers/testDatabase'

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
  routeCalls: Array<{ messageId: string; attempt: number; at: number }>
  /** The order of prepare and route events (the retry's await). */
  events: string[]
  clock: { now: number }
  /** Runs inside the dispatcher's awaited prepare, before the claim. */
  onPrepare: ((sessionId: string) => void | Promise<void>) | null
  /** A configured rule for a group; null = none. */
  rule: ((ctx: RouteContext) => RouteDecision | Promise<RouteDecision>) | null
  /** Every context the rule was called with. */
  ruleCalls: RouteContext[]
  spawnMode: 'ok' | 'fail'
  member: (sessionId: string, extra?: Partial<ChatSessionRecord>) => ChatSessionRecord
  writeGroup: (id: string, frontmatter: string) => Promise<void>
  /** Notify and drain chained passes. */
  settle: () => Promise<void>
  task: (input?: { worktree?: string | null; owner?: string | null }) => string
  enqueue: (input: { taskId?: string | null; toId?: string; deliverAt?: string | null; createdAt?: string; affinityTask?: string | null }) => string
  /** A second SessionMailbox over the same database (a server restart), started. */
  restart: () => SessionMailbox
  close: () => Promise<void>
}

export async function createAffinityMail(repo: AffinityRepo, options: { start?: boolean } = {}): Promise<AffinityMail> {
  const dirCase = fs.mkdtempSync(path.join(repo.root, 'case-'))
  const home = path.join(dirCase, 'home')
  const transcript = path.join(dirCase, 'transcript.jsonl')
  fs.writeFileSync(transcript, '')
  fs.rmSync(path.join(repo.repo, '.kawai'), { recursive: true, force: true })
  const db = freshTestDatabase(path.join(dirCase, 'db.sqlite'))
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
    // The rule seam: the composition's own registry answers with the test's rule.
    runtime.rules.rule = () => harness.rule === null ? undefined : {
      route: async (ctx: RouteContext) => { harness.ruleCalls.push(ctx); return harness.rule!(ctx) },
    } as never
    // Every route() call, in order, with the attempt and the clock it read.
    const route = runtime.router.route.bind(runtime.router)
    runtime.router.route = async (message, view) => {
      state.events.push(`route:${view.attempt}`)
      state.routeCalls.push({ messageId: message.id, attempt: view.attempt, at: harness.clock.now })
      return route(message, view)
    }
    runtimes.push(runtime)
    return runtime
  }
  Object.assign(harness, {
    db, records, ...state,
    clock: { now: Date.parse('2026-12-09T12:00:00.000Z') },
    onPrepare: null, rule: null, ruleCalls: [], spawnMode: 'ok' as const,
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
    }, input.createdAt ?? new Date(harness.clock.now).toISOString()).id,
    restart: () => {
      harness.runtime.close()
      harness.runtime = build()
      harness.runtime.start()
      return harness.runtime
    },
    close: async () => {
      for (let i = 0; i < 3; i++) { await harness.runtime.dispatcher.settled(); await Bun.sleep(2) }
      for (const runtime of runtimes) runtime.close()
      db.close()
    },
  } satisfies Partial<AffinityMail>)
  harness.runtime = build()
  if (options.start ?? true) harness.runtime.start()
  return harness
}
