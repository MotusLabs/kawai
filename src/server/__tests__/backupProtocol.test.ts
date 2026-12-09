// The interval backup protocol (background-interval-backups D6; oracles K and
// R): the production request builder has no stall parameter, both request
// parsers refuse every malformed shape, the judge accepts only the valid line
// sequences, and each child role refuses an empty or invalid request.
import { describe, expect, test } from 'bun:test'
import path from 'node:path'
import {
  CHILD_ROLE_ENV,
  LineCollector,
  MAX_STREAM_BYTES,
  buildSupervisorRequest,
  childCommand,
  judgeAttempt,
  parseCopierRequest,
  parseSupervisorRequest,
  supervisorKillMs,
} from '../dbSafety/backupProtocol'
import { FIXTURE_INTERVAL_ENV, fixtureBackupIntervalMs } from '../dbSafety/backups'

const src = '/data/kawai.db'
const partial = '/data/backups/kawai-20260101T000000000Z-interval.db.partial'
const built = buildSupervisorRequest({ src, partial, expect: { dev: '2049', ino: '12' }, mode: 'delete', stagingMaxBytes: 1 << 30 })

describe('requests', () => {
  test('the production builder sets the default budgets and no stall', () => {
    expect(built).toEqual({
      v: 1,
      copier: {
        v: 1, src, partial, expect: { dev: '2049', ino: '12' }, mode: 'delete',
        lockBudgetMs: 2_000, acquireBusyMs: 500, stagingMaxBytes: 1 << 30,
      },
    })
    expect(supervisorKillMs(built.copier)).toBe(3_000)
    // The builder's parameter list names no stall: an extra key is not copied.
    const sneaky = buildSupervisorRequest({ src, partial, expect: { dev: '1', ino: '2' }, mode: 'wal', stagingMaxBytes: 9, stall: 'after-acquire' } as never)
    expect('stall' in sneaky.copier || 'stall' in sneaky).toBe(false)
    expect(parseSupervisorRequest(JSON.stringify(built))).toEqual(built)
    expect(parseCopierRequest(JSON.stringify(built.copier))).toEqual(built.copier)
  })

  const copierCases: Array<[string, unknown]> = [
    ['a missing field', (({ mode: _mode, ...rest }) => rest)(built.copier)],
    ['an extra field', { ...built.copier, extra: true }],
    ['a wrong type', { ...built.copier, lockBudgetMs: '2000' }],
    ['version 2', { ...built.copier, v: 2 }],
    ['a partial outside <dir of src>/backups/', { ...built.copier, partial: '/data/elsewhere/x.db.partial' }],
    ['a partial in a nested directory', { ...built.copier, partial: '/data/backups/sub/x.db.partial' }],
    ['a partial with a dot-dot segment', { ...built.copier, partial: '/data/backups/../x.db.partial' }],
    ['a partial without the suffix', { ...built.copier, partial: '/data/backups/x.db' }],
    ['a relative source', { ...built.copier, src: 'kawai.db' }],
    ['an unknown mode', { ...built.copier, mode: 'memory' }],
    ['an unknown stall', { ...built.copier, stall: 'forever' }],
    ['a non-decimal inode', { ...built.copier, expect: { dev: '1', ino: '0x10' } }],
    ['an identity with an extra key', { ...built.copier, expect: { dev: '1', ino: '2', gen: '3' } }],
    ['a zero budget', { ...built.copier, lockBudgetMs: 0 }],
    ['a fractional bound', { ...built.copier, stagingMaxBytes: 1.5 }],
    ['an array', [built.copier]],
    ['null', null],
  ]
  test.each(copierCases)('the copier refuses %s', (_label, value) => {
    expect(parseCopierRequest(JSON.stringify(value))).toBeNull()
    expect(parseSupervisorRequest(JSON.stringify({ v: 1, copier: value }))).toBeNull()
  })

  test('the supervisor refuses its own malformed shapes, and both refuse non-JSON', () => {
    expect(parseSupervisorRequest(JSON.stringify({ ...built, v: 2 }))).toBeNull()
    expect(parseSupervisorRequest(JSON.stringify({ ...built, extra: 1 }))).toBeNull()
    expect(parseSupervisorRequest(JSON.stringify({ v: 1 }))).toBeNull()
    expect(parseSupervisorRequest(JSON.stringify({ ...built, stall: 'never' }))).toBeNull()
    expect(parseSupervisorRequest(JSON.stringify({ ...built, stall: 'withhold-armed' }))).not.toBeNull()
    expect(parseSupervisorRequest('{')).toBeNull()
    expect(parseCopierRequest('')).toBeNull()
  })

  test('the child command is the compiled binary alone, or Bun with the absolute source entry point', () => {
    expect(childCommand('file:///$bunfs/root/kawai', '/opt/kawai/bin/kawai')).toEqual(['/opt/kawai/bin/kawai'])
    const [exec, entry] = childCommand()
    expect(exec).toBe(process.execPath)
    expect(entry).toBe(path.resolve(import.meta.dir, '..', 'index.ts'))
  })

  test.each(['supervisor', 'copier'])('the %s role started with an empty stdin prints a request failure and exits non-zero', async role => {
    const proc = Bun.spawn(childCommand(), { env: { [CHILD_ROLE_ENV]: role }, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    await proc.stdin.end()
    const [code, out] = await Promise.all([proc.exited, new Response(proc.stdout).text()])
    expect(code).not.toBe(0)
    const line = JSON.parse(out.trim()) as Record<string, unknown>
    expect(line).toMatchObject({ ev: 'fail', stage: 'request' })
  }, 20_000)
})

const s = (line: Record<string, unknown>) => JSON.stringify({ from: 'supervisor', ...line })
const c = (line: Record<string, unknown>) => JSON.stringify({ from: 'copier', ...line })
const report = { ev: 'report', ok: true, bytes: 4096, holdMs: 40, checkMs: 7, retries: 0, mode: 'delete' }
const success = [
  s({ ev: 'spawned', copierPid: 4242 }), c({ ev: 'created', dev: '2049', ino: '77' }), c({ ev: 'acquiring' }),
  s({ ev: 'armed' }), c({ ev: 'locked' }), c({ ev: 'released' }), c(report),
  s({ ev: 'copier-exit', code: 0, signal: null }),
]
const judge = (lines: string[], exit: number | null = 0, rest = '', overflow = false) => judgeAttempt({ lines, rest, overflow }, exit)
const without = (index: number) => success.filter((_, i) => i !== index)
const replacing = (index: number, line: string) => success.map((value, i) => (i === index ? line : value))

describe('the judge', () => {
  test('accepts the success sequence, with the report, copier pid, created identity, and reaping', () => {
    expect(judge(success)).toEqual({
      reaped: true, copierPid: 4242, created: { dev: '2049', ino: '77' },
      outcome: { ok: true, report: { ok: true, bytes: 4096, holdMs: 40, checkMs: 7, retries: 0, mode: 'delete' } },
    })
  })

  const stages = ['write', 'acquire', 'identity', 'copy', 'check', 'supervisor']
  test.each(stages)('accepts a reaped %s failure and reports its stage', stage => {
    const lines = [success[0]!, success[1]!, c({ ev: 'fail', stage, error: 'boom' }), success[7]!]
    expect(judge(lines)).toMatchObject({ reaped: true, outcome: { ok: false, stage, error: 'boom' } })
  })

  test('a supervisor that never spawned has nothing to reap', () => {
    expect(judge([s({ ev: 'fail', stage: 'spawn', error: 'ENOENT' })])).toMatchObject({ reaped: true, outcome: { ok: false, stage: 'spawn' } })
  })

  const rejected: Array<[string, () => ReturnType<typeof judge>]> = [
    ['report without released', () => judge(without(5))],
    ['two final lines', () => judge([...success.slice(0, 7), c({ ev: 'fail', stage: 'copy', error: 'x' }), success[7]!])],
    ['a non-JSON line', () => judge(replacing(2, 'not json'))],
    ['version 2 inside a line', () => judge(replacing(2, c({ ev: 'acquiring', v: 2 })))],
    ['an unknown stage', () => judge([success[0]!, c({ ev: 'fail', stage: 'mystery', error: 'x' }), success[7]!])],
    ['fractional bytes', () => judge(replacing(6, c({ ...report, bytes: 1.5 })))],
    ['negative bytes', () => judge(replacing(6, c({ ...report, bytes: -1 })))],
    ['a missing checkMs', () => judge(replacing(6, c((({ checkMs: _checkMs, ...rest }) => rest)(report))))],
    ['ok: false in a report', () => judge(replacing(6, c({ ...report, ok: false })))],
    ['a non-zero supervisor exit with ok: true', () => judge(success, 1)],
    ['a copier killed after its report', () => judge(replacing(7, s({ ev: 'copier-exit', code: null, signal: 'SIGKILL' })))],
    ['an empty stream with exit 0', () => judge([], 0)],
    ['a stream over 64 KiB', () => judge(success, 0, '', true)],
    ['an unterminated line', () => judge(success, 0, '{"from":"copier"')],
    ['a final line from an unknown sender', () => judge(replacing(6, JSON.stringify({ from: 'server', ...report })))],
    ['a report without created', () => judge(without(1))],
    ['a line after copier-exit', () => judge([...success, c({ ev: 'locked' })])],
    ['a copier line before spawned', () => judge([success[1]!, ...without(1)])],
    ['a supervisor kill', () => judge([...success.slice(0, 5), s({ ev: 'supervisor-killed', phase: 'lock' }), s({ ev: 'copier-exit', code: null, signal: 'SIGKILL' })])],
  ]
  test.each(rejected)('rejects %s with stage report', (_label, run) => {
    expect(run().outcome).toMatchObject({ ok: false, stage: 'report' })
  })

  test('spawned without copier-exit is unreaped, whatever the final line says', () => {
    expect(judge(without(7)).reaped).toBe(false)
    expect(judge([success[0]!, c({ ev: 'fail', stage: 'copy', error: 'x' })]).reaped).toBe(false)
  })
})

describe('the line collector', () => {
  test('splits chunks into lines across boundaries and stops at the cap', () => {
    const collector = new LineCollector(32)
    const bytes = new TextEncoder()
    expect(collector.push(bytes.encode('{"a":1}\n{"b"'))).toEqual(['{"a":1}'])
    expect(collector.push(bytes.encode(':2}\n'))).toEqual(['{"b":2}'])
    expect(collector.rest()).toBe('')
    expect(collector.push(bytes.encode('x'.repeat(32)))).toEqual([])
    expect(collector.overflow).toBe(true)
    expect(new LineCollector().push(new Uint8Array(MAX_STREAM_BYTES + 1))).toEqual([])
  })
})

describe('the fixture-only interval cadence (D9)', () => {
  test('accepts whole milliseconds from 1,000 to 600,000 and ignores anything else', () => {
    const at = (value: string | undefined) => fixtureBackupIntervalMs({ [FIXTURE_INTERVAL_ENV]: value })
    expect(fixtureBackupIntervalMs({})).toBeUndefined()
    expect(at('1000')).toBe(1_000)
    expect(at('2000')).toBe(2_000)
    expect(at('600000')).toBe(600_000)
    for (const ignored of ['999', '600001', '0', '-2000', '2000.5', '2e3', ' 2000', '2000ms', '', '0x7d0']) {
      expect(at(ignored)).toBeUndefined()
    }
  })

  test('the pause stall is a known copier stall, and the builder still sets none', () => {
    expect(parseCopierRequest(JSON.stringify({ ...built.copier, stall: 'pause-before-acquire' }))).not.toBeNull()
    expect(parseCopierRequest(JSON.stringify({ ...built.copier, stall: 'hold-after-lock' }))).not.toBeNull()
    expect(parseCopierRequest(JSON.stringify({ ...built.copier, stall: 'hold-after-lock-ish' }))).toBeNull()
    expect('stall' in built.copier).toBe(false)
  })
})
