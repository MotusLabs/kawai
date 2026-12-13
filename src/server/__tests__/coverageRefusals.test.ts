// Coverage tool usability oracles (D1–D5): CR1–CR14, CS1–CS10 (Claude MCP,
// Codex dynamic tools, TaskResultService, parseCoverage, verify-result), and P1.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as claudeSdk from '@anthropic-ai/claude-agent-sdk'
import { claudeIntegrationOptions } from '../../../packages/agent-runtime/src/claude/integrations'
import { codexDynamicTools, dispatchCodexToolCall } from '../../../packages/agent-runtime/src/codex/tools'
import { bindToolSet } from '../../../packages/agent-runtime/src/tools/toolSet'
import { COVERAGE_EXAMPLE_CLAUSE, COVERAGE_EXAMPLE_CLAUSE_JSON, COVERAGE_LIMITS, COVERAGE_MAP_REFUSAL_SUFFIX, COVERAGE_RESULT_REFUSAL_SUFFIX, compareCoverageMaps, coverageMapViolations, formatCoverageRefusal, validateCoverageMap, type CoverageViolation } from '../../shared/coverageMaps'
import type { ChatSessionRecord, SessionDatabase } from '../db'
import { teamToolSet as claudeTeamToolSet } from '../chat/provider/claudeRuntimeLaunch'
import { teamToolSet as codexTeamToolSet } from '../chat/provider/codexRuntimeSupport'
import { cleanGitEnv } from '../git/gitCommand'
import { AssignmentService } from '../team/AssignmentService'
import { AssignmentStore } from '../team/assignmentStore'
import { MailboxStore } from '../team/mailboxStore'
import { createMailboxServer, teamToolTable, type MailboxServerServices } from '../team/mailboxTools'
import { WorktreeStaffing } from '../team/staffing'
import { TeamMailbox } from '../team/TeamMailbox'
import { TaskResultService } from '../team/TaskResultService'
import { parseCoverage } from '../team/taskResultStore'
import { TaskService, type TaskCaller } from '../team/TaskService'
import { TaskStore } from '../team/taskStore'
import { taskDescriptions, taskHandlers } from '../team/taskTools'
import { TeamCaps } from '../team/teamCaps'
import { clearTeamCache, resolveTeam, type TeamIdentity } from '../team/teamIdentity'
import { TeamWorktrees } from '../team/worktreeRoots'
import { CodexToolSessions } from './codexToolSession'
import { propertyCases } from './helpers/propertyCases'
import { freshTestDatabase } from './helpers/testDatabase'

const VERIFY_SCRIPT = path.resolve(import.meta.dir, '..', '..', '..', 'scripts', 'verify-result.ts')
const OK = { clause: '2.1 Verify', tests: ['`src/a.test.ts` › `rejects a stale base`'] }
const CR8_MAP = [{ clause: 'x', tests: ['`a.ts` > `t`'] }]
const CR10_MAP = [{ clause: 'x', citations: ['`a.ts` › `t`'] }]
const CR12_MAP = [OK, { clause: 'b', tests: ['`a.ts` > `t`'] }, OK, { tests: [] }]
const EXAMPLE_LINE = `A valid clause: ${COVERAGE_EXAMPLE_CLAUSE_JSON}`
const GIT_ENV = { ...cleanGitEnv(), GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e' }

type McpToolDef = { name: string; description: string; inputSchema: Record<string, unknown> }
type McpResult = { isError?: boolean; content: Array<{ type: string; text: string }> }
type McpHandlers = Map<string, (req: { method: string; params: unknown }, extra: unknown) => Promise<unknown>>
type McpServer = { instance: { close: () => Promise<void>; server: { _requestHandlers: McpHandlers } } }

let root: string, repo: string, team: TeamIdentity, db: SessionDatabase, mail: MailboxStore
let tasks: TaskService, results: TaskResultService, mailbox: TeamMailbox, codex: CodexToolSessions | null = null
const servers: McpServer[] = []
const agent = (sessionId: string): TaskCaller => ({ kind: 'agent', sessionId })
const sessionRow = (sessionId: string, groupId: string): ChatSessionRecord =>
  ({ sessionId, groupId, projectPath: repo, name: sessionId, sdkSessionId: null, status: 'waiting', createdAt: '', lastActivityAt: '' })
const services = (): MailboxServerServices => ({ tasks, results })
const mkTask = (title: string) => tasks.create(agent('lead'), { title, direction: 'd' })
const git = (args: string[], cwd?: string) => {
  const out = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV })
  if (out.status !== 0) throw new Error(`git ${args.join(' ')}: ${out.stderr}`)
}

beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-coverage-refusals-')))
  repo = path.join(root, 'repo')
  git(['init', '-q', repo]); git(['commit', '-q', '--allow-empty', '-m', 'init'], repo)
  fs.mkdirSync(path.join(repo, '.kawai', 'groups'), { recursive: true })
  for (const [f, body] of [['leads.md', '---\ncanCreateTasks: true\n---\nLead.'], ['devs.md', 'Build.'], ['reviewers.md', 'Review.']] as const) {
    fs.writeFileSync(path.join(repo, '.kawai', 'groups', f), body)
  }
  clearTeamCache(); team = await resolveTeam(repo)
})
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

beforeEach(() => {
  const records = new Map([['lead', sessionRow('lead', 'leads')], ['dev', sessionRow('dev', 'devs')], ['reviewer', sessionRow('reviewer', 'reviewers')], ['second', sessionRow('second', 'reviewers')]])
  db?.close()
  db = freshTestDatabase(path.join(fs.mkdtempSync(path.join(root, 'db-')), 'tasks.db'))
  mail = new MailboxStore(db.db)
  const assignmentStore = new AssignmentStore(db.db, mail)
  const store = new TaskStore(db.db, mail, assignmentStore)
  const deps = { getSession: (id: string) => records.get(id), records: () => records.values(), teamOf: () => undefined, caps: new TeamCaps({}), worktrees: new TeamWorktrees() }
  tasks = new TaskService(store, deps)
  const staffing = new WorktreeStaffing(db.db, mail, { ...deps, spawn: () => Promise.resolve({ ok: false, error: 'no spawn in tests' }) })
  const assignments = new AssignmentService(db.db, assignmentStore, store, mail, { ...deps, staffing })
  results = new TaskResultService(tasks, { getSession: deps.getSession, assignments })
  mailbox = new TeamMailbox(mail, { getSession: deps.getSession, homeDir: root })
  codex = new CodexToolSessions(sessionId => teamToolTable(mailbox, sessionId, services()))
})
afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => s.instance.close()))
  await codex?.closeAll()
  codex = null
})

async function claudeServers(sessionId: string) {
  const table = teamToolTable(mailbox, sessionId, services())
  const integrated = claudeIntegrationOptions(claudeSdk, { tools: bindToolSet(claudeTeamToolSet(table)), turnId: () => 'turn-1', sessionId: () => sessionId, observe: (_n, cb) => cb(), run: (_l, b) => b() })
  const intServer = integrated.mcpServers!['kawai-team'] as unknown as McpServer
  const mailServer = await createMailboxServer(mailbox, sessionId, services()) as unknown as McpServer
  servers.push(intServer, mailServer)
  return [{ label: 'claudeIntegrationOptions', server: intServer }, { label: 'createMailboxServer', server: mailServer }]
}
const mcpList = async (s: McpServer) => ((await s.instance.server._requestHandlers.get('tools/list')!({ method: 'tools/list', params: {} }, {})) as { tools: McpToolDef[] }).tools
const mcpCall = async (s: McpServer, name: string, args: unknown) => await s.instance.server._requestHandlers.get('tools/call')!({ method: 'tools/call', params: { name, arguments: args } }, {}) as McpResult
const codexBound = (sessionId: string) => bindToolSet(codexTeamToolSet(teamToolTable(mailbox, sessionId, services())))!
const callCodexDirect = (sessionId: string, tool: string, args: unknown) =>
  dispatchCodexToolCall(codexBound(sessionId), 'thread-1', { threadId: 'thread-1', namespace: 'kawai-team', tool, arguments: args, callId: 'c1' })

function expectOrdered(text: string, parts: string[]) {
  let cursor = -1
  for (const part of parts) { const at = text.indexOf(part); expect(at).toBeGreaterThan(cursor); cursor = at }
}
function assertClaudeRefusal(res: McpResult, tool: string, lines: string[], suffix: string, full: string) {
  expect(res.isError).toBe(true)
  const raw = res.content[0]!.text
  const prefix = `MCP error -32602: Input validation error: Invalid arguments for tool ${tool}:`
  expect(raw.startsWith(prefix)).toBe(true); expect(raw).toContain(JSON.stringify(full))
  const issues = JSON.parse(raw.slice(prefix.length).trim()) as Array<{ path: unknown[]; message: string }>
  const msg = issues.find(e => Array.isArray(e.path) && e.path[0] === 'coverage')!.message
  expectOrdered(msg, [...lines, EXAMPLE_LINE, suffix]); expect(msg.endsWith(suffix)).toBe(true)
}
function assertCodexRefusal(res: { success: boolean; contentItems: Array<{ type: string; text?: string }> }, tool: string, lines: string[], suffix: string) {
  expect(res.success).toBe(false)
  const raw = res.contentItems[0]!.text ?? ''
  expect(raw.startsWith(`Refused: invalid arguments for ${tool}:`)).toBe(true)
  expectOrdered(raw, [...lines, EXAMPLE_LINE, suffix]); expect(raw.endsWith(`${suffix}\n  → at coverage`)).toBe(true)
}
async function readAs(sessionId: string, taskId: string) {
  const read = taskHandlers(tasks, sessionId, results).task_get
  const whole: Array<Record<string, any>> = []
  for (const row of (await read({ task_id: taskId })).results) whole.push('findings' in row ? row : (await read({ task_id: taskId, result_id: row.id })).resultDetail!)
  return whole
}

describe('CR1–CR14: refusal table', () => {
  const eleven = Array.from({ length: COVERAGE_LIMITS.maxCitations + 1 }, (_, i) => `\`f${i}.ts\` › \`t\``)
  const cr8Msg = 'coverage clause 1 tests[1]: "`a.ts` > `t`" is not a citation; use `path` › `title` (› is U+203A, a space on each side)'
  const rows: Array<{ id: string; inputs: unknown[]; lines: string[]; forbid?: RegExp }> = [
    { id: 'CR1', inputs: ['x', {}, null], lines: ['coverage must be a list of clauses'] },
    { id: 'CR2', inputs: [Array.from({ length: 201 }, () => OK), [{ tests: 'bad' }, ...Array.from({ length: 200 }, () => OK)]], lines: ['coverage holds 201 clauses; at most 200 are allowed'] },
    { id: 'CR3', inputs: [[OK, 5]], lines: ['coverage clause 2: must be an object with clause and tests'] },
    { id: 'CR4', inputs: [[{ tests: [] }], [{ clause: '  ', tests: [] }]], lines: ['coverage clause 1 clause: needs non-empty text'] },
    { id: 'CR5', inputs: [[{ clause: 'x'.repeat(501), tests: [] }]], lines: ['coverage clause 1 clause: is 501 characters; at most 500 are allowed'] },
    { id: 'CR6', inputs: [[{ clause: 'x' }], [{ clause: 'x', tests: 'a' }]], lines: ['coverage clause 1 tests: needs a list of cited tests'], forbid: /citations/i },
    { id: 'CR7', inputs: [[{ clause: 'x', tests: eleven }]], lines: ['coverage clause 1 tests: cites 11 tests; at most 10 are allowed'] },
    { id: 'CR8', inputs: [CR8_MAP], lines: [cr8Msg] },
    { id: 'CR9', inputs: [[{ clause: 'x', tests: [], note: 3 }], [{ clause: 'x', tests: [], note: 'n'.repeat(501) }]], lines: ['coverage clause 1 note: must be text of at most 500 characters'] },
    { id: 'CR10', inputs: [CR10_MAP], lines: ['coverage clause 1 tests: needs a list of cited tests', 'coverage clause 1: has unknown field "citations"; the cited tests go in "tests"'] },
    { id: 'CR11', inputs: [[{ clause: 'x', tests: [], status: 'done' }]], lines: ['coverage clause 1: has unknown field "status"'], forbid: /the cited tests go in "tests"/ },
    { id: 'CR12', inputs: [CR12_MAP], lines: [cr8Msg.replace('clause 1', 'clause 2'), 'coverage clause 4 clause: needs non-empty text'] },
  ]

  // @covers: task-results › Coverage refusals are actionable › Unknown field named
  // @covers: task-results › Coverage refusals are actionable › Every violation listed at once
  // @covers: task-results › Coverage refusals are actionable › Refusal wording never says citations field
  test('CR1–CR12: collected violations, exact field wording, unknown-key hints, and example line', () => {
    for (const row of rows) {
      for (const input of row.inputs) {
        const violations = coverageMapViolations(input)
        expect(violations, row.id).toHaveLength(row.lines.length)
        const formatted = formatCoverageRefusal(violations)
        expect(formatted, row.id).toBe([...row.lines, EXAMPLE_LINE].join('\n'))
        if (row.forbid) expect(formatted, row.id).not.toMatch(row.forbid)
        expect(() => validateCoverageMap(input), row.id).toThrow(formatted)
      }
    }
    for (const alias of ['citations', 'citation', 'test', 'coverage']) {
      expect(formatCoverageRefusal(coverageMapViolations([{ clause: 'x', tests: [], [alias]: [] }]))).toContain(`has unknown field "${alias}"; the cited tests go in "tests"`)
    }
    for (const other of ['status', 'Citations', 'evidence']) {
      const msg = formatCoverageRefusal(coverageMapViolations([{ clause: 'x', tests: [], [other]: [] }]))
      expect(msg).toContain(`has unknown field "${other}"`)
      expect(msg).not.toContain('the cited tests go in "tests"')
    }
  })

  test('CR13: 25 faulty clauses list the first 20 then …and 5 more before the example', () => {
    const twentyFive = Array.from({ length: 25 }, () => ({ tests: [] }))
    const violations = coverageMapViolations(twentyFive)
    expect(violations).toHaveLength(25)
    const expected = [...Array.from({ length: 20 }, (_, i) => `coverage clause ${i + 1} clause: needs non-empty text`), '…and 5 more', EXAMPLE_LINE].join('\n')
    expect(formatCoverageRefusal(violations)).toBe(expected)
    expect(() => validateCoverageMap(twentyFive)).toThrow(expected)
    // F1 regression: multiline unknown keys stay quoted on one line and cannot bypass the 20-line cap.
    const multilineKey = `meta${'\nextra'.repeat(24)}`, ls = String.fromCharCode(0x2028), ps = String.fromCharCode(0x2029)
    const singleRefusal = formatCoverageRefusal(coverageMapViolations([{ clause: 'x', tests: [], [multilineKey]: true }]))
    expect(singleRefusal.split('\n')).toEqual([`coverage clause 1: has unknown field ${JSON.stringify(multilineKey)}`, EXAMPLE_LINE])
    expect(() => validateCoverageMap([{ clause: 'x', tests: [], [multilineKey]: true }])).toThrow(singleRefusal)
    const capped = formatCoverageRefusal(coverageMapViolations(Array.from({ length: 25 }, (_, i) => ({ clause: 'x', tests: [], [`k${i}\nline2\r\nline3${ls}line4`]: true }))))
    expect(capped.split('\n')).toHaveLength(22); expect(capped).not.toMatch(new RegExp(`[\\r${ls}${ps}]`)); expect(capped).toContain(`…and 5 more\n${EXAMPLE_LINE}`)
  })

  test('CR14: accepted maps return zero violations and deep-equal the input', () => {
    for (const input of [[], [OK], [{ clause: 'x', tests: [] }], [{ ...OK, note: 'checked in review' }]]) {
      expect(coverageMapViolations(input)).toEqual([]); expect(validateCoverageMap(input)).toEqual(input)
    }
  })
})

function assertCoverageSchemaShape(schema: Record<string, unknown>, required: boolean) {
  expect(((schema.required as string[]) ?? []).includes('coverage')).toBe(required)
  const cov = (schema.properties as Record<string, Record<string, unknown>>).coverage!
  expect(cov).toMatchObject({
    type: 'array', maxItems: 200, examples: [[COVERAGE_EXAMPLE_CLAUSE]],
    items: { type: 'object', required: ['clause', 'tests'], additionalProperties: false, examples: [COVERAGE_EXAMPLE_CLAUSE],
      properties: { clause: { type: 'string', maxLength: 500 }, tests: { type: 'array', maxItems: 10, items: { type: 'string' } }, note: { type: 'string', maxLength: 500 } } },
  })
  expect(typeof cov.description).toBe('string')
  const props = (cov.items as { properties: Record<string, { description?: unknown }> }).properties
  for (const f of ['clause', 'tests', 'note']) expect(typeof props[f]!.description).toBe('string')
  expect(String(props.tests!.description)).toContain('`path` › `title`'); expect(String(props.tests!.description)).toContain('U+203A')
  return cov
}

describe('CS1, CS2, CS6: advertised schemas and descriptions', () => {
  // @covers: task-results › Coverage map input is described to agents › Claude agent reads the schema
  test('CS1: Claude MCP servers (claudeIntegrationOptions and createMailboxServer) advertise D1 coverage shape', async () => {
    for (const { label, server } of await claudeServers('dev')) {
      const tools = await mcpList(server)
      const submitCov = assertCoverageSchemaShape(tools.find(t => t.name === 'task_submit_result')!.inputSchema, false)
      expect(assertCoverageSchemaShape(tools.find(t => t.name === 'task_submit_coverage')!.inputSchema, true), label).toEqual(submitCov)
    }
  })

  // @covers: task-results › Coverage map input is described to agents › Codex agent reads the same schema
  test('CS2: Codex dynamic tools (codexDynamicTools and CodexToolSessions) advertise the same coverage shape as CS1', async () => {
    const claudeTools = await mcpList((await claudeServers('dev'))[0]!.server)
    const claudeCov = (name: string) => (claudeTools.find(t => t.name === name)!.inputSchema.properties as Record<string, Record<string, unknown>>).coverage!
    const pairs = [['codexDynamicTools', codexDynamicTools(codexBound('dev'))], ['CodexToolSessions', await codex!.dynamicTools('dev')]] as Array<[string, Array<{ name: string; tools: McpToolDef[] }>]>
    for (const [label, specs] of pairs) {
      const ns = specs.find(entry => entry.name === 'kawai-team')!
      expect(assertCoverageSchemaShape(ns.tools.find(t => t.name === 'task_submit_result')!.inputSchema, false), label).toEqual(claudeCov('task_submit_result'))
      expect(assertCoverageSchemaShape(ns.tools.find(t => t.name === 'task_submit_coverage')!.inputSchema, true), label).toEqual(claudeCov('task_submit_coverage'))
    }
  }, 20_000)

  // @covers: task-results › Coverage map input is described to agents › Description carries an example
  test('CS6: tool descriptions state shape, U+203A grammar, fallback, and a literal example accepted by validateCoverageMap', async () => {
    const devClaude = await claudeServers('dev'), revClaude = await claudeServers('reviewer')
    const claudeLists = await Promise.all(devClaude.map(c => mcpList(c.server)))
    const codexLists = [(codexDynamicTools(codexBound('dev')) as Array<{ tools: McpToolDef[] }>)[0]!.tools, (await codex!.dynamicTools('dev') as Array<{ tools: McpToolDef[] }>)[0]!.tools]
    const extractExample = (label: string, desc: string) => {
      for (const token of ['{clause, tests, note?}', '`path` › `title`', 'U+203A', 'space on each side']) expect(desc, label).toContain(token)
      const match = /Example:\s*(\[.*?\])\./.exec(desc); expect(match, label).not.toBeNull()
      const parsed = JSON.parse(match![1]!) as unknown; expect(validateCoverageMap(parsed), label).toEqual([COVERAGE_EXAMPLE_CLAUSE])
      if (label.endsWith('task_submit_result')) { expect(desc, label).toContain('No result is recorded until the call succeeds'); expect(desc, label).toContain('submit without coverage') }
      return parsed
    }
    extractExample('task_submit_result', taskDescriptions.task_submit_result); extractExample('task_submit_coverage', taskDescriptions.task_submit_coverage)
    // F2 regression: submit each runtime's advertised nonempty example on first call and verify exact stored rows.
    const task = await mkTask('CS6')
    const codexRt = (label: string, tools: McpToolDef[], call: (s: string, n: string, a: unknown) => Promise<{ success: boolean; contentItems: Array<{ text?: string }> }>) => ({
      label, tools, submit: async (n: string, a: unknown, asRev: boolean) => { const r = await call(asRev ? 'reviewer' : 'dev', n, a); expect(r.success, `${label}:${n}`).toBe(true); return JSON.parse(r.contentItems[0]!.text!) as { id: string } },
    })
    const runtimes = [
      ...devClaude.map((c, i) => ({ label: c.label, tools: claudeLists[i]!, submit: async (n: string, a: unknown, asRev: boolean) => { const r = await mcpCall(asRev ? revClaude[i]!.server : c.server, n, a); expect(r.isError, `${c.label}:${n}`).toBeFalsy(); return JSON.parse(r.content[0]!.text) as { id: string } } })),
      codexRt('dispatchCodexToolCall', codexLists[0]!, callCodexDirect), codexRt('CodexToolSessions', codexLists[1]!, (s, n, a) => codex!.call(s, n, a)),
    ]
    for (const rt of runtimes) {
      const resEx = extractExample(`${rt.label}:task_submit_result`, rt.tools.find(t => t.name === 'task_submit_result')!.description)
      const covEx = extractExample(`${rt.label}:task_submit_coverage`, rt.tools.find(t => t.name === 'task_submit_coverage')!.description)
      const submitted = await rt.submit('task_submit_result', { task_id: task.id, summary: rt.label, commit: 'abc', coverage: resEx }, false)
      expect(tasks.store.results.get(submitted.id)!.coverage, rt.label).toEqual([COVERAGE_EXAMPLE_CLAUSE])
      await rt.submit('task_submit_coverage', { task_id: task.id, result_id: submitted.id, coverage: covEx }, true)
      const maps = tasks.store.checks.coverageMapsFor(submitted.id)
      expect(maps, rt.label).toHaveLength(1); expect(maps[0]!.authorSession, rt.label).toBe('reviewer'); expect(JSON.parse(maps[0]!.coverage), rt.label).toEqual([COVERAGE_EXAMPLE_CLAUSE])
    }
    const withNote = [{ ...COVERAGE_EXAMPLE_CLAUSE, note: 'checked' }, { clause: 'uncovered', tests: [] }]
    for (const rt of [runtimes[0]!, runtimes[2]!]) {
      const omitted = await rt.submit('task_submit_result', { task_id: task.id, summary: `${rt.label}-omit`, commit: 'abc' }, false)
      expect(tasks.store.results.get(omitted.id)!.coverage, rt.label).toBeNull()
      const noted = await rt.submit('task_submit_result', { task_id: task.id, summary: `${rt.label}-note`, commit: 'abc', coverage: withNote }, false)
      expect(tasks.store.results.get(noted.id)!.coverage, rt.label).toEqual(withNote)
      await rt.submit('task_submit_coverage', { task_id: task.id, result_id: noted.id, coverage: withNote }, true)
      expect(JSON.parse(tasks.store.checks.coverageMapsFor(noted.id)[0]!.coverage), rt.label).toEqual(withNote)
    }
  }, 20_000)
})

describe('CS3–CS5, CS7, CS9, CS10: refusal envelopes, CLI, and direct service', () => {
  const cr10Lines = ['coverage clause 1 tests: needs a list of cited tests', 'coverage clause 1: has unknown field "citations"; the cited tests go in "tests"']
  const cr8Lines = ['coverage clause 1 tests[1]: "`a.ts` > `t`" is not a citation; use `path` › `title` (› is U+203A, a space on each side)']

  // @covers: task-results › Coverage refusals are actionable › Unknown field named
  // @covers: task-results › Coverage refusals are actionable › Refusal says nothing was recorded
  test('CS3: CR10 through Claude MCP task_submit_result refuses in SDK envelope and writes nothing', async () => {
    const task = await mkTask('CS3'), full = formatCoverageRefusal(coverageMapViolations(CR10_MAP), COVERAGE_RESULT_REFUSAL_SUFFIX)
    for (const { server } of await claudeServers('dev')) assertClaudeRefusal(await mcpCall(server, 'task_submit_result', { task_id: task.id, summary: 's', commit: 'abc', coverage: CR10_MAP }), 'task_submit_result', cr10Lines, COVERAGE_RESULT_REFUSAL_SUFFIX, full)
    expect(tasks.store.results.listByTask(task.id)).toHaveLength(0); expect(tasks.store.checks.pendingForTeam(team.teamId)).toHaveLength(0)
  })

  // @covers: task-results › Coverage refusals are actionable › Unknown field named
  // @covers: task-results › Coverage refusals are actionable › Refusal says nothing was recorded
  test('CS4: CR10 through Codex task_submit_result refuses with Refused prefix and writes nothing', async () => {
    const task = await mkTask('CS4'), args = { task_id: task.id, summary: 's', commit: 'abc', coverage: CR10_MAP }
    assertCodexRefusal(await callCodexDirect('dev', 'task_submit_result', args), 'task_submit_result', cr10Lines, COVERAGE_RESULT_REFUSAL_SUFFIX)
    assertCodexRefusal(await codex!.call('dev', 'task_submit_result', args), 'task_submit_result', cr10Lines, COVERAGE_RESULT_REFUSAL_SUFFIX)
    expect(tasks.store.results.listByTask(task.id)).toHaveLength(0); expect(tasks.store.checks.pendingForTeam(team.teamId)).toHaveLength(0)
  }, 20_000)

  test('CS5: CR8 through Claude MCP and Codex task_submit_coverage refuses with map suffix and writes nothing', async () => {
    const task = await mkTask('CS5'), result = await results.submit(agent('dev'), task.id, { summary: 's', commit: 'abc' })
    const args = { task_id: task.id, result_id: result.id, coverage: CR8_MAP }, full = formatCoverageRefusal(coverageMapViolations(CR8_MAP), COVERAGE_MAP_REFUSAL_SUFFIX)
    for (const { server } of await claudeServers('reviewer')) assertClaudeRefusal(await mcpCall(server, 'task_submit_coverage', args), 'task_submit_coverage', cr8Lines, COVERAGE_MAP_REFUSAL_SUFFIX, full)
    assertCodexRefusal(await callCodexDirect('reviewer', 'task_submit_coverage', args), 'task_submit_coverage', cr8Lines, COVERAGE_MAP_REFUSAL_SUFFIX)
    assertCodexRefusal(await codex!.call('reviewer', 'task_submit_coverage', args), 'task_submit_coverage', cr8Lines, COVERAGE_MAP_REFUSAL_SUFFIX)
    expect(tasks.store.checks.coverageMapsFor(result.id)).toHaveLength(0)
  }, 20_000)

  // @covers: task-results › Coverage refusals are actionable › Every violation listed at once
  test('CS7: scripts/verify-result.ts --coverage on a CR12 file prints both violations, example, no suffix, and exits 2', async () => {
    const dir = fs.mkdtempSync(path.join(root, 'cli-')), multilineKey = `meta${'\nextra'.repeat(24)}`
    // F3 + F1 regressions: CLI enforces strict unknown-key refusal and keeps multiline keys to 3 stderr lines.
    const cases: Array<{ name: string; payload: unknown; lines?: number; forbid?: string }> = [
      { name: 'cr12.json', payload: CR12_MAP }, { name: 'unknown.json', payload: [{ ...OK, status: 'done' }], forbid: 'the cited tests go in "tests"' },
      { name: 'alias.json', payload: [{ ...OK, citations: ['`a.ts` › `t`'] }] }, { name: 'multiline.json', payload: [{ clause: 'x', tests: [], [multilineKey]: true }], lines: 3 },
    ]
    for (const c of cases) {
      const file = path.join(dir, c.name); fs.writeFileSync(file, JSON.stringify(c.payload))
      const proc = Bun.spawn({ cmd: [process.execPath, VERIFY_SCRIPT, '--worktree', repo, '--commit', 'HEAD', '--coverage', file], cwd: os.tmpdir(), env: cleanGitEnv(), stdout: 'pipe', stderr: 'pipe' })
      const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
      expect(code, c.name).toBe(2); expect(stderr.trimEnd(), c.name).toBe(`verify-result: invalid coverage map:\n${formatCoverageRefusal(coverageMapViolations(c.payload))}`)
      if (c.lines !== undefined) expect(stderr.trimEnd().split('\n'), c.name).toHaveLength(c.lines)
      if (c.forbid) expect(stderr, c.name).not.toContain(c.forbid)
      expect(stderr, c.name).not.toContain(COVERAGE_RESULT_REFUSAL_SUFFIX); expect(stderr, c.name).not.toContain(COVERAGE_MAP_REFUSAL_SUFFIX)
    }
  }, 20_000)

  test('CS9: direct TaskResultService.submit and submitCoverage carry tool suffixes and write nothing', async () => {
    const task = await mkTask('CS9')
    await expect(results.submit(agent('dev'), task.id, { summary: 's', commit: 'abc', coverage: CR10_MAP })).rejects.toThrow(formatCoverageRefusal(coverageMapViolations(CR10_MAP), COVERAGE_RESULT_REFUSAL_SUFFIX))
    expect(tasks.store.results.listByTask(task.id)).toHaveLength(0); expect(tasks.store.checks.pendingForTeam(team.teamId)).toHaveLength(0)
    const valid = await results.submit(agent('dev'), task.id, { summary: 'ok', commit: 'abc' })
    await expect(results.submitCoverage(agent('reviewer'), task.id, { resultId: valid.id, coverage: CR8_MAP })).rejects.toThrow(formatCoverageRefusal(coverageMapViolations(CR8_MAP), COVERAGE_MAP_REFUSAL_SUFFIX))
    expect(tasks.store.checks.coverageMapsFor(valid.id)).toHaveLength(0)
  })

  test('CS10: multiline-issue envelope delivers JSON-escaped text on Claude and literal multiline text on Codex', async () => {
    const task = await mkTask('CS10'), multi = [CR10_MAP[0], { clause: 'b', tests: ['`a.ts` > `t`'] }, { tests: [] }]
    const lines = [...cr10Lines, cr8Lines[0]!.replace('clause 1', 'clause 2'), 'coverage clause 3 clause: needs non-empty text']
    const full = formatCoverageRefusal(coverageMapViolations(multi), COVERAGE_RESULT_REFUSAL_SUFFIX), args = { task_id: task.id, summary: 's', commit: 'abc', coverage: multi }
    for (const { server } of await claudeServers('dev')) {
      const res = await mcpCall(server, 'task_submit_result', args)
      assertClaudeRefusal(res, 'task_submit_result', lines, COVERAGE_RESULT_REFUSAL_SUFFIX, full)
      expect(res.content[0]!.text).toContain('\\n'); expect(res.content[0]!.text).toContain('\\"citations\\"')
    }
    for (const codexRes of [await callCodexDirect('dev', 'task_submit_result', args), await codex!.call('dev', 'task_submit_result', args)]) {
      assertCodexRefusal(codexRes, 'task_submit_result', lines, COVERAGE_RESULT_REFUSAL_SUFFIX)
      expect(codexRes.contentItems[0]!.text).toContain('\ncoverage clause 1: has unknown field "citations"; the cited tests go in "tests"\n')
    }
  }, 20_000)
})

describe('CS8a, CS8b: stored legacy maps, newest-readable selection, and blind-first seal', () => {
  const strip = <T extends Record<string, unknown>>(rows: T[]) => rows.map(({ status: _, ...rest }) => rest)
  const legacySub1 = [{ clause: 'Legacy one', tests: ['`src/one.test.ts` › `one`'], status: 'done' }, { clause: 'Legacy two', tests: [], note: 'noted', status: 'done' }]
  const legacySub2 = [{ clause: 'Newer legacy', tests: ['`src/n.test.ts` › `new`'], status: 'done' }]
  const legacySecond = [{ clause: 'Second reading', tests: ['`src/s.test.ts` › `s`'], status: 'verified' }]
  const legacyOwn = [{ clause: 'Own reading', tests: ['`src/o.test.ts` › `o`'], status: 'checked' }]
  const [cleanSub1, cleanSub2, cleanSecond, cleanOwn] = [strip(legacySub1), strip(legacySub2), strip(legacySecond), strip(legacyOwn)]
  const putSub = (id: string, blob: string) => db.db.prepare('UPDATE team_task_results SET coverage = ? WHERE id = ?').run(blob, id)
  const putRev = (taskId: string, resultId: string, authorSession: string, blob: string, at?: string) =>
    tasks.store.checks.insertCoverageMap({ teamId: team.teamId, taskId, resultId, authorSession, coverage: blob }, at)

  // @covers: task-results › Coverage refusals are actionable › Stored map with extra clause keys remains readable
  test('CS8a: sealed per-map read withholds legacy submitter maps, hides other reviewers, and normalizes own row with null comparison', async () => {
    const task = await mkTask('CS8a')
    const first = await results.submit(agent('dev'), task.id, { summary: 'v1', commit: 'a1' }), newer = await results.submit(agent('dev'), task.id, { summary: 'v2', commit: 'a2' })
    putSub(first.id, JSON.stringify(legacySub1)); putSub(newer.id, JSON.stringify(legacySub2))
    putRev(task.id, newer.id, 'second', JSON.stringify(legacySecond)); putRev(task.id, newer.id, 'reviewer', JSON.stringify(legacyOwn))
    await results.handoff(agent('lead'), task.id, { kind: 'review', resultId: first.id, target: { kind: 'session', id: 'reviewer' }, instructions: 'Review v1', expectedResponse: null })
    const sealed = await readAs('reviewer', task.id), newerView = sealed.find(r => r.id === newer.id)!
    expect(sealed.find(r => r.id === first.id)!.coverage).toEqual({ withheld: true, clauses: 2 })
    expect(newerView.coverage).toEqual({ withheld: true, clauses: 1 }); expect(newerView.reviewerMaps).toHaveLength(1)
    expect(newerView.reviewerMaps[0]).toMatchObject({ authorSession: 'reviewer', coverage: cleanOwn, comparison: null })
    expect('status' in newerView.reviewerMaps[0]!.coverage[0]!).toBe(false); expect(JSON.stringify(sealed)).not.toContain('Second reading')
  })

  // @covers: task-results › Coverage refusals are actionable › Stored map with extra clause keys remains readable
  test('CS8b: unsealed reads and parseCoverage strip extra keys, keep newest-readable R1/R2, and skip corrupt blobs', async () => {
    expect(parseCoverage(JSON.stringify(legacySub1))).toEqual(cleanSub1); expect('status' in parseCoverage(JSON.stringify(legacySub1))![0]!).toBe(false)
    for (const corrupt of [null, undefined, '{broken', '{"not":"array"}', '[{"clause":"","tests":[]}]']) expect(parseCoverage(corrupt)).toBeNull()
    const task = await mkTask('CS8b')
    const first = await results.submit(agent('dev'), task.id, { summary: 'v1', commit: 'a1' }), newer = await results.submit(agent('dev'), task.id, { summary: 'v2', commit: 'a2' }), corruptRes = await results.submit(agent('dev'), task.id, { summary: 'v3', commit: 'a3' })
    putSub(first.id, JSON.stringify(legacySub1)); putSub(newer.id, JSON.stringify(legacySub2)); putSub(corruptRes.id, '{not json')
    // R1: two legacy rows for reviewer on newer -> newer wins normalized, older absent.
    const r1Clean = [{ clause: 'R1 newer', tests: ['`src/r1.test.ts` › `new`'] }]
    putRev(task.id, newer.id, 'reviewer', JSON.stringify([{ clause: 'R1 older', tests: [], status: 'old' }]), '2026-12-12T00:00:01.000Z')
    putRev(task.id, newer.id, 'reviewer', JSON.stringify([{ ...r1Clean[0], status: 'new' }]), '2026-12-12T00:00:02.000Z')
    // R2: older legacy row, newer corrupt row for second on newer -> older legacy wins normalized.
    putRev(task.id, newer.id, 'second', JSON.stringify(legacySecond), '2026-12-12T00:00:01.000Z')
    putRev(task.id, newer.id, 'second', '{"corrupt":true}', '2026-12-12T00:00:02.000Z')
    putRev(task.id, first.id, 'lead', '[{"clause":"   ","tests":[]}]')
    const rows = await readAs('dev', task.id), newerView = rows.find(r => r.id === newer.id)!
    expect(rows.find(r => r.id === first.id)!.coverage).toEqual(cleanSub1); expect(rows.find(r => r.id === first.id)!.reviewerMaps).toEqual([])
    expect(rows.find(r => r.id === corruptRes.id)!.coverage).toBeNull(); expect(newerView.coverage).toEqual(cleanSub2)
    expect(newerView.reviewerMaps).toEqual([
      expect.objectContaining({ authorSession: 'reviewer', coverage: r1Clean, comparison: compareCoverageMaps(cleanSub2, r1Clean) }),
      expect.objectContaining({ authorSession: 'second', coverage: cleanSecond, comparison: compareCoverageMaps(cleanSub2, cleanSecond) }),
    ])
    for (const m of newerView.reviewerMaps as Array<{ coverage: Array<Record<string, unknown>> }>) expect('status' in m.coverage[0]!).toBe(false)
    expect(JSON.stringify(newerView.reviewerMaps)).not.toContain('R1 older')
  })
})

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

describe('P1: violations are per-clause and complete', () => {
  test('P1: seeded maps match per-clause expected violations, acceptance iff unmutated, and 20 TaskResultService.submit row-count checks', async () => {
    const CASES = 500
    const rng = mulberry32(0xC0FE)
    const int = (n: number) => Math.floor(rng() * n)
    const pick = <T,>(arr: readonly T[]): T => arr[int(arr.length)]!
    const aliases = ['citations', 'citation', 'test', 'coverage'] as const
    const others = ['status', 'evidence', 'owner'] as const
    const badCites = ['`a.ts` > `t`', 'src/a.ts :: t', 'plain'] as const
    const eleven = Array.from({ length: 11 }, (_, i) => `\`f${i}.ts\` › \`t${i}\``)
    const task = await tasks.create(agent('lead'), { title: 'P1', direction: 'd' })
    const seen = new Set<string>()
    let serviceAccepted = 0, serviceRejected = 0, expectedResults = 0

    for (let c = 0; c < propertyCases(CASES); c++) {
      const len = int(31)
      const cleanMap = len === 0 || rng() < 0.25
      const map: unknown[] = []
      const expected: CoverageViolation[] = []
      for (let i = 0; i < len; i++) {
        const idx = i + 1
        const base: Record<string, unknown> = { clause: `Clause ${idx}`, tests: int(3) === 0 ? [] : [`\`src/f${i}.test.ts\` › \`case ${idx}\``] }
        if (rng() < 0.3) base.note = `note ${idx}`
        if (cleanMap || rng() >= 0.4) { map.push(base); continue }
        if (rng() < 0.14) {
          seen.add('CR3'); map.push(pick([5, 'x', null, []]))
          expected.push({ clause: idx, field: null, message: 'must be an object with clause and tests' })
          continue
        }
        const slots = ['clause', 'tests', 'note', 'alias', 'other'].sort(() => rng() - 0.5).slice(0, 1 + int(3))
        const row: Record<string, unknown> = { ...base }
        if (slots.includes('clause')) {
          if (rng() < 0.5) { seen.add('CR4'); if (rng() < 0.5) delete row.clause; else row.clause = '  '; expected.push({ clause: idx, field: 'clause', message: 'needs non-empty text' }) }
          else { seen.add('CR5'); row.clause = 'x'.repeat(501); expected.push({ clause: idx, field: 'clause', message: 'is 501 characters; at most 500 are allowed' }) }
        }
        if (slots.includes('tests')) {
          const kind = int(3)
          if (kind === 0) { seen.add('CR6'); if (rng() < 0.5) delete row.tests; else row.tests = 'a'; expected.push({ clause: idx, field: 'tests', message: 'needs a list of cited tests' }) }
          else if (kind === 1) { seen.add('CR7'); row.tests = eleven; expected.push({ clause: idx, field: 'tests', message: 'cites 11 tests; at most 10 are allowed' }) }
          else { seen.add('CR8'); const bad = pick(badCites); row.tests = [`\`ok.ts\` › \`ok\``, bad]; expected.push({ clause: idx, field: 'tests[2]', message: `"${bad}" is not a citation; use \`path\` › \`title\` (› is U+203A, a space on each side)` }) }
        }
        if (slots.includes('note')) { seen.add('CR9'); row.note = rng() < 0.5 ? 3 : 'n'.repeat(501); expected.push({ clause: idx, field: 'note', message: 'must be text of at most 500 characters' }) }
        for (const s of slots) {
          if (s === 'alias') { seen.add('CR10'); const k = pick(aliases); row[k] = []; expected.push({ clause: idx, field: null, message: `has unknown field "${k}"; the cited tests go in "tests"` }) }
          if (s === 'other') { seen.add('CR11'); const k = pick(others); row[k] = 'v'; expected.push({ clause: idx, field: null, message: `has unknown field "${k}"` }) }
        }
        map.push(row)
      }
      expect(coverageMapViolations(map)).toEqual(expected)
      if (expected.length === 0) expect(validateCoverageMap(map) as unknown[]).toEqual(map)
      else expect(() => validateCoverageMap(map)).toThrow(formatCoverageRefusal(expected))
      if (c < 20) {
        const pendingBefore = tasks.store.checks.pendingForTeam(team.teamId).length
        if (expected.length === 0) {
          const stored = await results.submit(agent('dev'), task.id, { summary: `p1-${c}`, commit: `c${c}`, coverage: map })
          serviceAccepted++; expectedResults++
          expect(tasks.store.results.listByTask(task.id)).toHaveLength(expectedResults)
          expect(tasks.store.results.get(stored.id)!.coverage as unknown[]).toEqual(map)
        } else {
          await expect(results.submit(agent('dev'), task.id, { summary: `p1-${c}`, commit: `c${c}`, coverage: map }))
            .rejects.toThrow(formatCoverageRefusal(expected, COVERAGE_RESULT_REFUSAL_SUFFIX))
          serviceRejected++
          expect(tasks.store.results.listByTask(task.id)).toHaveLength(expectedResults)
          expect(tasks.store.checks.pendingForTeam(team.teamId)).toHaveLength(pendingBefore)
        }
      }
    }
    expect(seen.size).toBe(9); expect(serviceAccepted).toBeGreaterThan(0); expect(serviceRejected).toBeGreaterThan(0)
  })
})
