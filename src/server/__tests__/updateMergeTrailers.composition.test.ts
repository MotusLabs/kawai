// Run the branch-update stage through composePlanServices with a private
// teams.json, real Git adapters, and a fake gh that can only write to a bare
// test origin. Prepare a passed round or a promotion ready to take its slot.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { composePlanServices } from '../plans/planComposition'
import type { ExecutionRuntime } from '../plans/execution/executionRuntime'
import { IntegrationStore } from '../plans/landing/integration/integrationStore'
import { promotionEffectKey } from '../plans/landing/integration/promotionPlanner'
import { ImpactService } from '../strategy/ImpactService'
import { ImpactStore } from '../strategy/impactStore'
import { MemberRelease } from '../team/memberRelease'
import { TeamMailbox } from '../team/TeamMailbox'
import { TeamCaps, teamCapsFile } from '../team/teamCaps'
import {
  createMatrixBench, createMatrixWorld, FLOOR, git, onOrigin, originHead, passedChange, pushCommit, removeMatrixWorld,
  startedExecution, type MatrixBench,
} from './executionMatrixHarness'

const REPO = 'acme/app'
// Each test boots a composed runtime over a bare origin; a loaded run needs more than the 20 s default.
setDefaultTimeout(60_000)

const REMOTE = `https://github.com/${REPO}.git`
const TRAILERS = ['Model-Vendor: none']
const CHANGE = 'trailer-update'

interface FixturePull { number: number; branch: string; base: string; mergeCommit: string | null; integration?: string }
type InvalidUpdate = 'reversed' | 'wrong-tree' | 'outside-base'
type Observation = 'clean' | 'moved-before-preflight' | InvalidUpdate

/** The only executable named gh on the composed adapter's PATH. */
function stubGh(h: MatrixBench, pull: FixturePull, observation: Observation) {
  const { origin, world } = h.matrix
  const bin = path.join(world.root, 'bin')
  const recorded = path.join(bin, 'calls.jsonl')
  fs.mkdirSync(bin)
  fs.symlinkSync(Bun.which('git')!, path.join(bin, 'git'))
  fs.writeFileSync(recorded, '')
  fs.writeFileSync(path.join(bin, 'pull.json'), JSON.stringify(pull))
  fs.writeFileSync(path.join(bin, 'gh'), String.raw`#!${process.execPath}
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const { spawnSync } = require('node:child_process');
    const args = process.argv.slice(2);
    const pullFile = ${JSON.stringify(path.join(bin, 'pull.json'))};
    const pull = JSON.parse(fs.readFileSync(pullFile, 'utf8'));
    const repo = ${JSON.stringify(REPO)};
    const observation = ${JSON.stringify(observation)};
    fs.appendFileSync(${JSON.stringify(recorded)}, JSON.stringify(args) + '\n');
    const json = value => console.log(JSON.stringify(value));
    const git = (...argv) => {
      const result = spawnSync('git', argv, { cwd: ${JSON.stringify(origin)}, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const ref = branch => 'refs/heads/' + branch;
    const head = branch => git('rev-parse', ref(branch));
    const merge = (branch, from, message, observed = 'clean') => {
      const first = head(branch);
      const second = head(from);
      const tree = observed === 'wrong-tree' ? git('rev-parse', first + '^{tree}') : git('merge-tree', '--write-tree', first, second);
      const parents = observed === 'reversed' ? [second, first] : [first, second];
      const sha = git('-c', 'user.name=GH', '-c', 'user.email=gh@example.test', 'commit-tree', tree,
        '-p', parents[0], '-p', parents[1], '-m', message);
      git('update-ref', ref(branch), sha, first);
      if (observed === 'outside-base') git('update-ref', ref(from), git('merge-base', first, second), second);
      return sha;
    };
    if (args[0] === 'pr') {
      assert.equal(args[2], String(pull.number));
      assert.deepEqual(args.slice(3, 5), ['-R', repo]);
      if (args[1] === 'view') {
        assert.deepEqual(args.slice(5), ['--json', 'number,url,state,headRefOid,mergeCommit']);
        if (observation === 'moved-before-preflight' && !pull.closed) git('update-ref', ref(pull.branch), head(pull.base));
        json({ number: pull.number, url: 'https://example.test/pull/' + pull.number,
          state: pull.closed ? 'CLOSED' : pull.mergeCommit === null ? 'OPEN' : 'MERGED', headRefOid: head(pull.branch),
          mergeCommit: pull.mergeCommit === null ? null : { oid: pull.mergeCommit } });
      } else if (args[1] === 'close') {
        assert.equal(args[5], '--comment');
        assert.ok(args[6]);
        pull.closed = true;
        fs.writeFileSync(pullFile, JSON.stringify(pull));
      } else {
        assert.equal(args[1], 'merge');
        assert.deepEqual(args.slice(5), ['--merge', '--match-head-commit', head(pull.branch)]);
        pull.mergeCommit = merge(pull.base, pull.branch, 'Land the pull request');
        fs.writeFileSync(pullFile, JSON.stringify(pull));
      }
    } else if (args[0] === 'api' && args[3] === 'repos/' + repo + '/merges') {
      assert.deepEqual(args.slice(1, 3), ['-X', 'POST']);
      assert.deepEqual(args.slice(4, 9), ['-f', 'base=' + pull.branch, '-f', 'head=' + pull.base, '-f']);
      assert.equal(args.length, 10);
      assert.ok(args[9].startsWith('commit_message='));
      merge(pull.branch, pull.base, args[9].slice('commit_message='.length), observation);
    } else if (args[0] === 'api' && args[3] === 'repos/' + repo + '/pulls/' + pull.number + '/update-branch') {
      assert.deepEqual(args.slice(1), ['-X', 'PUT', args[3], '-f', 'expected_head_sha=' + head(pull.branch)]);
      merge(pull.branch, pull.base, 'Legacy branch update', observation);
    } else if (args[0] === 'api' && pull.integration && args[3] === 'repos/' + repo + '/git/refs/heads/' + pull.integration) {
      const updated = head(pull.branch);
      const previous = head(pull.integration);
      assert.deepEqual(args.slice(1), ['-X', 'PATCH', args[3], '-f', 'sha=' + updated, '-F', 'force=false']);
      git('merge-base', '--is-ancestor', previous, updated);
      git('update-ref', ref(pull.integration), updated, previous);
    } else if (args[0] === 'api' && args[3]?.endsWith('/check-runs')) {
      assert.deepEqual(args.slice(1, 3), ['--paginate', '--slurp']);
      assert.match(args[3], /^repos\/acme\/app\/commits\/[0-9a-f]{40}\/check-runs$/);
      json([{ check_runs: ['ci', 'e2e'].map(name => ({ name, status: 'completed', conclusion: 'success' })) }]);
    } else if (args[0] === 'api' && args[1]?.endsWith('/status')) {
      assert.match(args[1], /^repos\/acme\/app\/commits\/[0-9a-f]{40}\/status$/);
      json({ statuses: [] });
    } else {
      assert.fail('Unexpected gh argv: ' + JSON.stringify(args));
    }
  `, { mode: 0o755 })
  return {
    options: { env: { PATH: bin } },
    calls: (): string[][] => fs.readFileSync(recorded, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)),
  }
}

let h: MatrixBench
let runtime: ExecutionRuntime | null

beforeEach(async () => {
  h = createMatrixBench(await createMatrixWorld('kawai-trailers-composed-'))
  runtime = null
})
afterEach(async () => {
  runtime?.stop()
  await runtime?.idle()
  h.executor.close()
  h.bench.db.close()
  removeMatrixWorld(h.matrix)
})

function compose(pull: FixturePull, trailers = TRAILERS, observation: Observation = 'clean') {
  const { world, origin } = h.matrix
  git(['config', `url.${origin}.insteadOf`, REMOTE], world.repo)
  git(['remote', 'set-url', 'origin', REMOTE], world.repo)
  const file = teamCapsFile(world.home)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({
    planExecution: { floorChecks: FLOOR, updateMergeTrailers: ['Default: unused'] },
    teams: { [world.repo]: { planExecution: { updateMergeTrailers: trailers } } },
  }))
  const gh = stubGh(h, pull, observation)
  const { bench, mail, tasks, assignments, results } = h
  const getSession = (id: string) => bench.records.get(id)
  const records = () => bench.records.values()
  const teamOf = () => world.team
  const teamMailbox = new TeamMailbox(mail, { getSession, homeDir: world.home, tasks: bench.tasks })
  const releases = new MemberRelease(bench.db.db, {
    store: mail, tasks: bench.tasks, records, getRecord: getSession, teamOf,
    definition: async () => undefined, cachedDefinition: () => undefined, recipient: () => undefined,
    hasLiveWorkers: () => false, hasRunningBackgroundTasks: () => false,
    archive: () => ({ ok: false, error: 'no archive in this fixture' }), notify: () => undefined,
  })
  const impact = new ImpactService(new ImpactStore(bench.db.db), { strategies: bench.strategies, plans: bench.plans, mail, getSession, homeDir: world.home })
  const composed = composePlanServices({
    db: bench.db.db, plans: bench.plans, strategies: bench.strategies, impact, getSession, homeDir: world.home,
    caps: new TeamCaps({ homeDir: world.home }), executionGhOptions: gh.options,
    executionTeam: {
      tasks, assignments, results, taskStore: bench.tasks, mailbox: mail, teamMailbox, releases, records,
      identityOf: id => id === world.team.teamId ? world.team : undefined,
      teamOfSession: teamOf, pendingSpawns: () => [], pauseFacts: () => ({ state: 'killed', busy: false, pendingRequest: false, providerLimit: null }),
    },
  })
  runtime = composed.runtime!
  return { composed, gh }
}

async function driveRuntime() {
  const active = runtime!
  await active.start()
  await active.idle()
  for (let pass = 0; pass < 3; pass++) {
    active.command(h.matrix.world.team.teamId)
    await active.idle()
  }
}

const effectFor = (executionId: string) => h.executions.effectsOf(executionId).find(effect => effect.kind === 'update-branch')!
const mergesCalls = (calls: string[][]) => calls.filter(args => args[3] === `repos/${REPO}/merges`)
const legacyCalls = (calls: string[][]) => calls.filter(args => args[3]?.endsWith('/update-branch'))
const messageFor = (pull: FixturePull) => `Merge branch '${pull.base}' into ${pull.branch}\n\n${TRAILERS.join('\n')}`
const commandFor = (pull: FixturePull, head: string) =>
  ({ repo: REPO, pr: pull.number, head, branch: pull.branch, baseBranch: pull.base, trailers: TRAILERS })

function expectTrailerCall(pull: FixturePull, calls: string[][]) {
  expect(legacyCalls(calls)).toEqual([])
  expect(mergesCalls(calls)).toEqual([
    ['api', '-X', 'POST', `repos/${REPO}/merges`, '-f', `base=${pull.branch}`, '-f', `head=${pull.base}`, '-f', `commit_message=${messageFor(pull)}`],
  ])
}

async function passedBehindBase() {
  const executionId = await startedExecution(h, [{ change: CHANGE }])
  h.conditions[executionId] = ['wait while making origin diverge']
  await passedChange(h, executionId, CHANGE)
  await h.tick()
  h.executor.close()
  const row = h.executions.change(executionId, CHANGE)!
  const round = h.executions.rounds(executionId, CHANGE).at(-1)!
  expect(round.outcome).toBe('pass')
  expect(row.passedAt).not.toBeNull()
  const base = pushCommit(h.matrix, 'master', 'advance.txt', 'new base\n')
  return { executionId, row, round, base, pull: { number: row.prNumber!, branch: row.branch!, base: 'master', mergeCommit: null } }
}

function expectUpdateAttempt(executionId: string, originalRoundId: string) {
  const attempt = h.executions.attempts(executionId, CHANGE).at(-1)!
  const row = h.executions.change(executionId, CHANGE)!
  expect(row).toMatchObject({ state: 'gating', step: null, passedAt: null, stopReason: null })
  expect(attempt.kind).toBe('update')
  expect(attempt.manifest.answers?.roundId).toBe(originalRoundId)
  const fixes = h.tasks.store.assignmentsOf(row.taskId!).filter(assignment => assignment.handoffKind === 'fix')
  expect(fixes).toHaveLength(1)
  expect(attempt.assignmentId).toBe(fixes[0]!.id)
  expect(h.mail.get(fixes[0]!.messageId!)?.body).toContain('did not produce a clean merge')
  expect(h.executions.rounds(executionId, CHANGE).map(round => round.id)).toEqual([originalRoundId])
  expect(h.executions.slot(h.matrix.world.team.teamId)).toBeNull()
}

// @covers: plan-execution › Branch updates can carry the team's trailers › Configured trailers
test('E1: composed direct landing reads private settings and carries the exact reviewed round', async () => {
  const { executionId, round, base, pull } = await passedBehindBase()
  const { gh } = compose(pull)
  await driveRuntime()

  const effect = effectFor(executionId)
  expect(effect.command).toEqual(commandFor(pull, round.commitSha))
  expect(effect.roundId).toBe(round.id)
  expectTrailerCall(pull, gh.calls())
  const rounds = h.executions.rounds(executionId, CHANGE)
  expect(rounds).toHaveLength(2)
  const carried = rounds[1]!
  expect(carried).toMatchObject({ carriedFrom: round.id, resultId: round.resultId, attemptId: round.attemptId, outcome: 'pass' })
  expect(git(['show', '-s', '--format=%P', carried.commitSha], h.matrix.origin).trim()).toBe(`${round.commitSha} ${base}`)
  expect(git(['show', '-s', '--format=%B', carried.commitSha], h.matrix.origin).trim()).toBe(messageFor(pull))
  expect(h.executions.change(executionId, CHANGE)?.state).toBe('landed')
})

// @covers: plan-execution › Branch updates can carry the team's trailers › Head moved before the merge
test('P1: a push before direct scheduling is refused at preflight without a merges call', async () => {
  const { executionId, round, pull } = await passedBehindBase()
  const moved = pushCommit(h.matrix, pull.branch, 'late.txt', 'late push\n')
  const { gh } = compose(pull)
  await driveRuntime()

  const effect = effectFor(executionId)
  expect(effect.command).toEqual(commandFor(pull, round.commitSha))
  expect(effect.state).toBe('done')
  expect(effect.outcome).toMatchObject({ requested: false, conflict: true, head: round.commitSha, message: expect.stringContaining(moved) })
  expect(mergesCalls(gh.calls())).toEqual([])
  expect(legacyCalls(gh.calls())).toEqual([])
  expect(originHead(h.matrix, pull.branch)).toBe(moved)
  expectUpdateAttempt(executionId, round.id)
})

async function refuseWrongPin(state: 'running' | 'done') {
  const { executionId, row, round, base, pull } = await passedBehindBase()
  const wrongPin = pushCommit(h.matrix, pull.branch, 'late.txt', 'late push\n')
  onOrigin(h.matrix, clone => {
    git(['checkout', '-q', pull.branch], clone)
    git(['-c', 'user.name=GH', '-c', 'user.email=gh@example.test', 'merge', '-q', '--no-ff', '-m', messageFor(pull), base], clone)
    git(['push', '-q', 'origin', `HEAD:refs/heads/${pull.branch}`], clone)
  })
  const updated = originHead(h.matrix, pull.branch)!
  expect(git(['show', '-s', '--format=%P', updated], h.matrix.origin).trim()).toBe(`${wrongPin} ${base}`)
  if (state === 'done') pushCommit(h.matrix, 'master', 'advance-again.txt', 'another base\n')
  const landing = h.executions.transition(executionId, CHANGE, row, { state: 'landing', step: state === 'done' ? 'up-to-date' : 'updating' })!
  const effect = h.executions.insertEffect({
    executionId, change: CHANGE, roundId: round.id, kind: 'update-branch',
    effectKey: `${executionId}:${CHANGE}:update-branch:${round.number}:${landing.generation}`,
    command: commandFor(pull, wrongPin),
  })
  if (state === 'running') expect(h.executions.markEffectRunning(effect.id)).toBe(true)
  else h.executions.setEffectOutcome(effect.id, { state: 'done', outcome: { requested: true, head: wrongPin } })
  const { gh } = compose(pull, [])
  await driveRuntime()

  const settled = effectFor(executionId)
  expect(settled).toMatchObject({ id: effect.id, state: 'done', command: commandFor(pull, wrongPin) })
  if (state === 'running') expect(settled.outcome).toMatchObject({ head: wrongPin, moved: true, newHead: updated })
  expect(legacyCalls(gh.calls())).toEqual([])
  expect(mergesCalls(gh.calls())).toEqual([])
  expectUpdateAttempt(executionId, round.id)
}

// @covers: plan-execution › Branch updates can carry the team's trailers › A recovered trailer update keeps its authorization
test('P6/P7: recovery refuses a pre-fix trailer pin despite changed settings', async () => {
  await refuseWrongPin('running')
})

test('P6: a settled same-key trailer command cannot carry a different reviewed round', async () => {
  await refuseWrongPin('done')
})

function expectObservedUpdate(pull: FixturePull, head: string, base: string, observed: InvalidUpdate) {
  const cwd = h.matrix.origin
  const updated = originHead(h.matrix, pull.branch)!
  const parents = observed === 'reversed' ? [base, head] : [head, base]
  expect(git(['show', '-s', '--format=%P', updated], cwd).trim()).toBe(parents.join(' '))
  const expectedTree = git(['merge-tree', '--write-tree', head, base], cwd).trim()
  const actualTree = git(['rev-parse', `${updated}^{tree}`], cwd).trim()
  if (observed === 'wrong-tree') expect(actualTree).not.toBe(expectedTree)
  else expect(actualTree).toBe(expectedTree)
  const expectedBase = observed === 'outside-base' ? git(['merge-base', head, base], cwd).trim() : base
  expect(originHead(h.matrix, pull.base)).toBe(expectedBase)
}

async function directRejects(observed: InvalidUpdate) {
  const { executionId, round, base, pull } = await passedBehindBase()
  const { gh } = compose(pull, TRAILERS, observed)
  await driveRuntime()

  expect(effectFor(executionId).outcome).toEqual({ requested: true, head: round.commitSha })
  expectTrailerCall(pull, gh.calls())
  expectUpdateAttempt(executionId, round.id)
  expectObservedUpdate(pull, round.commitSha, base, observed)
}

// @covers: plan-execution › Branch updates can carry the team's trailers › An observed update fails the clean-merge proof
test('P3: direct landing rejects reversed parents after a successful preflight', () => directRejects('reversed'))
test('P4: direct landing rejects an ordered merge with the wrong tree', () => directRejects('wrong-tree'))
test('P5: direct landing rejects a second parent outside the current base', () => directRejects('outside-base'))

// @covers: plan-execution › Branch updates can carry the team's trailers › No trailers configured
test('C1: an unconfigured direct update keeps the legacy command and parent proof', async () => {
  const { executionId, round, base, pull } = await passedBehindBase()
  const { gh } = compose(pull, [], 'reversed')
  await driveRuntime()

  expect(effectFor(executionId).command).toEqual({ repo: REPO, pr: pull.number, head: round.commitSha })
  expect(mergesCalls(gh.calls())).toEqual([])
  expect(legacyCalls(gh.calls())).toEqual([
    ['api', '-X', 'PUT', `repos/${REPO}/pulls/${pull.number}/update-branch`, '-f', `expected_head_sha=${round.commitSha}`],
  ])
  const [original, carried] = h.executions.rounds(executionId, CHANGE)
  expect(carried?.carriedFrom).toBe(original?.id)
  expect(git(['show', '-s', '--format=%P', carried!.commitSha], h.matrix.origin).trim()).toBe(`${base} ${round.commitSha}`)
  expect(h.executions.change(executionId, CHANGE)?.state).toBe('landed')
})

async function promotionBehindBase() {
  const integration = new IntegrationStore(h.bench.db.db)
  const teamId = h.matrix.world.team.teamId
  const branch = 'integration/trailer-plan'
  const baseline = originHead(h.matrix, 'master')!
  const { planId, revision, hash } = await h.bench.draftInReview({ landing: { mode: 'integration-branch', branch } })
  expect((await h.bench.approve(planId, revision)).ok).toBe(true)
  const execution = h.executions.insertExecution({
    teamId, planId, revision, contentHash: hash, reportId: 'r', inputHash: 'i', landingMode: 'integration-branch',
    baseBranch: branch, baseCommit: baseline, floor: { version: 1, map: FLOOR }, maxParallel: 2, mergeMethod: 'squash',
    changes: [{ change: 'api', landed: true }],
  })
  h.executions.finishExecution(execution.id, 'completed')
  git(['update-ref', `refs/heads/${branch}`, baseline], h.matrix.origin)
  integration.recordCreation({ teamId, branch, planId, targetBranch: 'master', executionId: execution.id, sha: baseline })
  const head = pushCommit(h.matrix, branch, 'increment.txt', 'the landed change\n')
  const candidate = integration.insertCandidate({
    teamId, branch, kind: 'increment', executionId: execution.id, change: 'api', baselineSha: baseline, commitSha: head,
    treeSha: git(['rev-parse', `${head}^{tree}`], h.matrix.origin).trim(), state: 'passed',
  })
  integration.transitionCandidate(candidate.id, 'landed')
  const base = pushCommit(h.matrix, 'master', 'advance.txt', 'new target\n')
  const promotion = integration.insertPromotion({
    teamId, planId, branch, commandId: 'promote-trailers', fromSha: head, throughSeq: candidate.seq,
    targetBranch: 'master', floor: { version: 1, map: FLOOR },
  })
  const pull: FixturePull = { number: 7, branch: promotion.promotionBranch, base: 'master', integration: branch, mergeCommit: null }
  git(['update-ref', `refs/heads/${pull.branch}`, head], h.matrix.origin)
  integration.patchPromotion(promotion.id, { step: 'slot', prNumber: pull.number, prUrl: 'https://example.test/pull/7' })
  return { integration, promotion, head, base, pull }
}

// @covers: plan-execution › Branch updates can carry the team's trailers › Configured trailers
test('E2: composed promotion reads private settings and lands the proven update', async () => {
  const { integration, promotion, head, base, pull } = await promotionBehindBase()
  const { gh } = compose(pull)
  await driveRuntime()

  expect(integration.effectByKey(promotionEffectKey(promotion, 'update-branch', 0))?.command).toEqual(commandFor(pull, head))
  expectTrailerCall(pull, gh.calls())
  const updated = originHead(h.matrix, pull.branch)!
  expect(git(['show', '-s', '--format=%P', updated], h.matrix.origin).trim()).toBe(`${head} ${base}`)
  expect(git(['show', '-s', '--format=%B', updated], h.matrix.origin).trim()).toBe(messageFor(pull))
  expect(integration.promotion(promotion.id)).toMatchObject({ headSha: updated, outcome: 'merged', treeVerified: true, fastForwarded: true })
  expect(originHead(h.matrix, pull.integration!)).toBe(updated)
})

async function promotionRejects(observed: InvalidUpdate) {
  const { integration, promotion, head, base, pull } = await promotionBehindBase()
  const { gh } = compose(pull, TRAILERS, observed)
  await driveRuntime()

  expect(integration.effectByKey(promotionEffectKey(promotion, 'update-branch', 0))?.outcome).toEqual({ requested: true, head })
  expectTrailerCall(pull, gh.calls())
  expect(integration.promotion(promotion.id)).toMatchObject({ outcome: 'failed:effect-failed', ciWindowFrom: null, headSha: null, mergeSha: null })
  expect(gh.calls().some(args => args[3]?.endsWith('/check-runs'))).toBe(false)
  expect(originHead(h.matrix, pull.integration!)).toBe(head)
  expectObservedUpdate(pull, head, base, observed)
}

// @covers: plan-execution › Branch updates can carry the team's trailers › An observed update fails the clean-merge proof
test('P3: promotion rejects reversed parents after a successful preflight', () => promotionRejects('reversed'))
test('P4: promotion rejects an ordered merge with the wrong tree', () => promotionRejects('wrong-tree'))
test('P5: promotion rejects a second parent outside the current base', () => promotionRejects('outside-base'))

// @covers: plan-execution › Branch updates can carry the team's trailers › Head moved before the merge
test('P1: promotion refuses a preflight head mismatch without calling merges', async () => {
  const { integration, promotion, head, base, pull } = await promotionBehindBase()
  const { gh } = compose(pull, TRAILERS, 'moved-before-preflight')
  await driveRuntime()

  expect(integration.effectByKey(promotionEffectKey(promotion, 'update-branch', 0))).toMatchObject({
    command: commandFor(pull, head), state: 'done', outcome: { requested: false, conflict: true, head },
  })
  expect(mergesCalls(gh.calls())).toEqual([])
  expect(legacyCalls(gh.calls())).toEqual([])
  expect(originHead(h.matrix, pull.branch)).toBe(base)
  expect(integration.promotion(promotion.id)).toMatchObject({ outcome: 'failed:promotion-conflict', ciWindowFrom: null, mergeSha: null })
})
