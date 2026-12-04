// The PR #474 regression uses production composition, a private bare
// origin, and an argument-checking gh executable as its sole remote double.
import { expect } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { AssignmentService } from '../team/AssignmentService'
import { MemberRelease } from '../team/memberRelease'
import { TeamMailbox } from '../team/TeamMailbox'
import { TaskService } from '../team/TaskService'
import { TaskResultService } from '../team/TaskResultService'
import { TeamWorktrees } from '../team/worktreeRoots'
import { WorktreeStaffing } from '../team/staffing'
import { TeamCaps } from '../team/teamCaps'
import { ImpactService } from '../strategy/ImpactService'
import { ImpactStore } from '../strategy/impactStore'
import { composeExecutionCore, composePlanServices } from '../plans/planComposition'
import { pauseHolderFacts } from '../plans/revisionControl/pauseTick'
import { createPlanBench, createPlanWorld, git, sessionRow, writeGroup } from './planHarness'

export const CONFLICT_CHANGE = 'team-workspace-redesign'
export const CONFLICT_FILE = 'src/server/migrations/031-team-workspace.ts'
const REPO = 'acme/app'
const GITHUB_URL = `https://github.com/${REPO}.git`
const PR = 474
const PR_URL = `https://github.com/${REPO}/pull/${PR}`
const FLOOR = { lint: ['ci'], typecheck: ['ci'], 'unit-tests': ['ci'], 'ci-e2e': ['e2e'] }
const PR_FIELDS = 'number,state,headRepository,headRepositoryOwner,isCrossRepository,headRefName,headRefOid,baseRefName,baseRefOid'
export const isPrRead = (args: string[]): boolean => args[0] === 'pr' && args[1] === 'view'

function head(cwd: string, ref = 'HEAD'): string {
  return git(['rev-parse', ref], cwd).trim()
}

export function commitFile(cwd: string, file: string, contents: string, message: string): string {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true })
  fs.writeFileSync(path.join(cwd, file), contents)
  git(['add', '--', file], cwd)
  git(['-c', 'user.email=t@e', '-c', 'user.name=T', 'commit', '-qm', message], cwd)
  return head(cwd)
}

interface Reply {
  args: string[]
  body: unknown
  unavailable?: boolean
  raw?: string
  createRef?: { origin: string; ref: string; sha: string }
}

function makeGh(bin: string) {
  fs.mkdirSync(bin, { recursive: true })
  const replies = path.join(bin, 'replies.json')
  const calls = path.join(bin, 'calls.jsonl')
  const errors = path.join(bin, 'errors.jsonl')
  fs.writeFileSync(calls, '')
  fs.writeFileSync(errors, '')
  fs.writeFileSync(path.join(bin, 'gh'), String.raw`#!/usr/bin/env python3
import json
import os
import subprocess
import sys

args = sys.argv[1:]
with open(os.environ['CONFLICT_TEST_GH_CALLS'], 'a') as log:
    log.write(json.dumps(args) + '\n')
with open(os.environ['CONFLICT_TEST_GH_REPLIES']) as script:
    reply = next((entry for entry in reversed(json.load(script)) if entry['args'] == args), None)
if reply is None:
    with open(os.environ['CONFLICT_TEST_GH_ERRORS'], 'a') as log:
        log.write(json.dumps(args) + '\n')
    sys.exit(1)
if reply.get('unavailable'):
    sys.exit(1)
if 'createRef' in reply:
    create = reply['createRef']
    subprocess.run(['git', '--git-dir', create['origin'], 'update-ref', create['ref'], create['sha'], '0' * 40], check=True)
sys.stdout.write(reply.get('raw', json.dumps(reply.get('body'))))
`, { mode: 0o755 })
  return {
    env: {
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      CONFLICT_TEST_GH_REPLIES: replies, CONFLICT_TEST_GH_CALLS: calls, CONFLICT_TEST_GH_ERRORS: errors,
    },
    script: (commands: Reply[]) => fs.writeFileSync(replies, JSON.stringify(commands)),
    calls: (): string[][] => fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)),
    assertExpectedCalls: () => expect(fs.readFileSync(errors, 'utf8')).toBe(''),
  }
}

export async function conflictComposition(input: { baseBranch?: string; limit?: number } = {}) {
  const change = CONFLICT_CHANGE
  const baseBranch = input.baseBranch ?? 'master'
  const world = await createPlanWorld('kawai-pr474-')
  const bench = createPlanBench(world, {}, { database: 'template' })
  const origin = path.join(world.root, 'origin.git')
  const gh = makeGh(path.join(world.root, 'bin'))
  const { mail } = bench
  try {
    writeGroup(world, 'middle-devs', '---\nmax: 2\n---\nBuild.')
    writeGroup(world, 'reviewers', '---\nmax: 2\n---\nReview.')
    git(['branch', '-M', 'master'], world.repo)
    git(['init', '-q', '--bare', '-b', 'master', origin], world.repo)
    const startBase = commitFile(world.repo, `openspec/changes/${change}/proposal.md`, '# Workspace\n', 'change proposal')
    git(['remote', 'add', 'origin', GITHUB_URL], world.repo)
    git(['config', `url.${origin}.insteadOf`, GITHUB_URL], world.repo)
    git(['push', '-q', 'origin', 'HEAD:refs/heads/master'], world.repo)
    const probe: Reply[] = [
      { args: ['auth', 'status'], body: null },
      { args: ['api', `repos/${REPO}`], body: { default_branch: 'master', permissions: { push: true }, allow_merge_commit: true } },
    ]
    const tree = head(world.repo, 'HEAD^{tree}')
    const files = git(['ls-tree', '-r', 'HEAD'], world.repo).trimEnd().split('\n').map(line => {
      const [meta, name] = line.split('\t')
      return { path: name!, sha: meta!.split(' ')[2]!, type: 'blob' }
    })
    probe.push(
      { args: ['api', `repos/${REPO}/git/commits/${startBase}`], body: { tree: { sha: tree } } },
      { args: ['api', `repos/${REPO}/git/trees/${tree}?recursive=1`], body: { tree: files } },
    )
    if (baseBranch !== 'master') {
      const ref = `refs/heads/${baseBranch}`
      probe.push({ args: ['api', '-X', 'POST', `repos/${REPO}/git/refs`, '-f', `ref=${ref}`, '-f', `sha=${startBase}`],
        body: {}, createRef: { origin, ref, sha: startBase } })
    }
    gh.script(probe)

    const getSession = (id: string) => bench.records.get(id)
    const records = () => bench.records.values()
    const teamOf = (id: string) => getSession(id)?.projectPath === world.other ? undefined : world.team
    const core = composeExecutionCore(bench.db.db)
    const { executionStore: store, ownership, wakes } = core
    const tasks = new TaskService(bench.tasks, { getSession, homeDir: world.home, plans: bench.plans, ownership })
    const releases = new MemberRelease(bench.db.db, {
      store: mail, tasks: bench.tasks, records, getRecord: getSession, teamOf,
      definition: async () => undefined, cachedDefinition: () => undefined, recipient: () => undefined,
      hasLiveWorkers: () => false, hasRunningBackgroundTasks: () => false,
      archive: () => ({ ok: false, error: 'fixture sessions are human-created' }), notify: () => undefined,
    })
    const caps = new TeamCaps({ homeDir: world.home })
    const worktrees = new TeamWorktrees()
    const staffing = new WorktreeStaffing(bench.db.db, mail, {
      records, teamOf, caps, worktrees, spawn: async () => ({ ok: false, error: 'no fixture spawns' }),
    })
    const assignments = new AssignmentService(bench.db.db, bench.assignmentStore, bench.tasks, mail, {
      getSession, records, teamOf, staffing, caps, worktrees, homeDir: world.home, plans: bench.plans, ownership,
    })
    const results = new TaskResultService(tasks, { getSession, assignments, releases, records, ownership, onWrite: wakes.resultWrite })
    const impact = new ImpactService(new ImpactStore(bench.db.db), { strategies: bench.strategies, plans: bench.plans, mail, getSession })
    const teamMailbox = new TeamMailbox(mail, { getSession, homeDir: world.home, tasks: bench.tasks })
    const compose = () => composePlanServices({
      db: bench.db.db, plans: bench.plans, strategies: bench.strategies, impact, getSession,
      caps: { planExecution: async () => ({ floorChecks: FLOOR, maxParallelChanges: 1, mergeMethod: 'merge', maxFailedFixRounds: input.limit ?? 5 }) },
      executionCore: core,
      executionTeam: {
        tasks, assignments, results, taskStore: bench.tasks, mailbox: mail, teamMailbox, releases, records,
        identityOf: id => id === world.team.teamId ? world.team : undefined, teamOfSession: teamOf,
        pendingSpawns: () => [], supervision: { holder: () => null, blocker: () => null, live: () => false },
        pauseFacts: pauseHolderFacts({
          getRecord: getSession, pendingRequest: () => false, hasLiveWorkers: () => false, hasRunningBackgroundTasks: () => false,
          parkedResumes: () => [], cooldownUntil: () => null,
        }),
      },
      executionValidation: {
        prepareStanding: async () => ({}),
        standing: () => ({ state: 'current', report: { id: 'validation', inputHash: 'input', readiness: { carriedConditions: [] } } }),
      },
      executionGhOptions: { env: gh.env },
    })
    let composed = compose()
    const runtime = () => composed.runtime!
    const wake = async () => { runtime().command(world.team.teamId); await runtime().idle() }
    const restart = async () => {
      runtime().stop()
      await runtime().idle()
      composed = compose()
      await runtime().start()
      await runtime().idle()
    }
    await runtime().start()
    try {
      const { planId, revision, hash } = await bench.draftInReview({
        changes: [{ change, dependsOn: [], group: 'middle-devs', acceptance: [], extraChecks: [], guidance: '' }],
        reviewGroup: 'reviewers',
        ...(baseBranch === 'master' ? {} : { landing: { mode: 'integration-branch', branch: baseBranch } }),
      })
      await bench.approve(planId, revision)
      const started = await composed.executions.start(bench.human, { planId, revision, contentHash: hash, commandId: 'start-pr474' })
      gh.assertExpectedCalls()
      if (!started.ok) throw new Error(started.message)
      await runtime().idle()
      const executionId = started.execution.id
      const row = () => store.change(executionId, change)!
      const taskId = row().taskId!
      const worktree = row().worktree!
      const branch = row().branch!
      bench.records.set('implementer', sessionRow('implementer', 'middle-devs', worktree))
      bench.records.set('reviewer', { ...sessionRow('reviewer', 'reviewers', world.repo), claudeProfileId: 'independent' })

      const publishBase = (file = CONFLICT_FILE, content = 'base migration\n') => {
        const base = commitFile(world.repo, file, content, 'advance base')
        git(['push', '-q', 'origin', `HEAD:refs/heads/${baseBranch}`], world.repo)
        return base
      }
      const originHead = (ref: string) => head(origin, `refs/heads/${ref}`)
      const setPull = (h: string, options: {
        checks?: 'green' | 'empty' | 'pending' | 'failing'
        mergeable?: string
        initial?: Record<string, unknown>
        final?: Record<string, unknown>
        extras?: Reply[]
      } = {}) => {
        const statusByCheck = { green: 'success', empty: 'pending', pending: 'pending', failing: 'failure' } as const
        const state = statusByCheck[options.checks ?? 'empty']
        const statuses = options.checks === undefined || options.checks === 'empty' ? [] : ['ci', 'e2e'].map(context => ({ context, state }))
        // The PR-associated SHA is the base recorded at its last synchronization.
        const pull = { number: PR, state: 'OPEN', headRepository: { name: 'app' }, headRepositoryOwner: { login: 'acme' },
          isCrossRepository: false, headRefName: branch, headRefOid: h, baseRefName: baseBranch, baseRefOid: startBase }
        gh.script([
          ...probe,
          { args: ['pr', 'list', '-R', REPO, '--head', branch, '--base', baseBranch, '--state', 'all', '--json', 'number,url,state,headRefOid'],
            body: [{ number: PR, url: PR_URL, state: 'OPEN', headRefOid: h }] },
          { args: ['api', '--paginate', '--slurp', `repos/${REPO}/commits/${h}/check-runs`], body: [{ check_runs: [] }] },
          { args: ['api', `repos/${REPO}/commits/${h}/status`], body: { statuses } },
          { args: ['pr', 'view', String(PR), '-R', REPO, '--json', `${PR_FIELDS},mergeable`],
            body: { ...pull, mergeable: options.mergeable ?? 'CONFLICTING', ...options.initial } },
          { args: ['pr', 'view', String(PR), '-R', REPO, '--json', PR_FIELDS], body: { ...pull, ...options.final } },
          ...options.extras ?? [],
        ])
      }
      const submit = (commit: string, summary = 'submitted work') => results.submit(bench.agent('implementer'), taskId, { commit, summary })
      const round = () => store.rounds(executionId, change).at(-1)!
      const attempts = () => store.attempts(executionId, change)
      const handoffs = () => tasks.store.assignmentsOf(taskId).filter(assignment => assignment.handoffKind !== null && assignment.handoffKind !== undefined)
      const close = async () => {
        runtime().stop()
        await runtime().idle()
        bench.db.close()
        fs.rmSync(world.root, { recursive: true, force: true })
      }
      return { world, bench, composed: () => composed, runtime, wake, restart, close, gh, store, mail, assignments, tasks, results, change, baseBranch, startBase,
        origin, planId, executionId, taskId, worktree, branch, row, publishBase, originHead, setPull, submit, round, attempts, handoffs }
    } catch (error) {
      runtime().stop()
      await runtime().idle()
      throw error
    }
  } catch (error) {
    bench.db.close()
    fs.rmSync(world.root, { recursive: true, force: true })
    throw error
  }
}

export type ConflictComposition = Awaited<ReturnType<typeof conflictComposition>>
