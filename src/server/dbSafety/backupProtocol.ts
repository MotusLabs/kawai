// The interval backup's process protocol (background-interval-backups D6).
// The server starts a supervisor, and the supervisor starts a copier; both are
// this executable with `KAWAI_DB_BACKUP_CHILD` set (D1, D7). Each reads one
// JSON request line on stdin; the copier then waits for an `armed` line. Each
// writes JSON lines on stdout; the supervisor relays the copier's lines tagged
// `from: 'copier'` and adds its own, tagged `from: 'supervisor'`. Everything
// here is strict: an unknown field, type, version, event, stage, or order
// fails the attempt with stage `report`, which also covers version skew after
// an update replaces the binary. This module imports only `node:path`, so the
// child roles load no logger, config, or home-directory state.
import path from 'node:path'

export const CHILD_ROLE_ENV = 'KAWAI_DB_BACKUP_CHILD'
/** The server's cap on all stdout lines of one attempt (D6). */
export const MAX_STREAM_BYTES = 64 * 1024
/** stderr kept for the failure text. */
export const MAX_STDERR_BYTES = 4 * 1024
export const DEFAULT_LOCK_BUDGET_MS = 2_000
export const DEFAULT_ACQUIRE_BUSY_MS = 500
/** The supervisor's kill bound: `acquireBusyMs + lockBudgetMs + KILL_MARGIN_MS` from `armed` (D3). */
export const KILL_MARGIN_MS = 500
/** How long the copier waits for `armed` before giving up (D2 step 3.2). */
export const ARM_WAIT_MS = 5_000

export type JournalMode = 'delete' | 'truncate' | 'persist' | 'wal'
const JOURNAL_MODES: readonly string[] = ['delete', 'truncate', 'persist', 'wal']

export interface FileIdentity { dev: string; ino: string }

/**
 * Test-only pauses (design, oracles F2, C4, C10, L1, L2, L8, P10). The request
 * builder never sets one. `pause-before-acquire` waits `PAUSE_BEFORE_ACQUIRE_MS`
 * after `armed`, inside the kill bound, so a test can replace the path before
 * the lock. `hold-after-lock` (WAL path only) keeps the read transaction open
 * `HOLD_AFTER_LOCK_MS` before `serialize()`, so commits land during the capture.
 */
export type CopierStall = 'before-acquire' | 'pause-before-acquire' | 'after-acquire' | 'stop-after-lock' | 'last-read' | 'hold-after-lock'
const COPIER_STALLS: readonly string[] = ['before-acquire', 'pause-before-acquire', 'after-acquire', 'stop-after-lock', 'last-read', 'hold-after-lock']
export const PAUSE_BEFORE_ACQUIRE_MS = 1_000
export const HOLD_AFTER_LOCK_MS = 300
/** Test-only supervisor faults (oracles L9, L10). */
export type SupervisorStall = 'withhold-armed' | 'exit-before-reap'
const SUPERVISOR_STALLS: readonly string[] = ['withhold-armed', 'exit-before-reap']

export interface CopierRequest {
  v: 1
  src: string
  partial: string
  expect: FileIdentity
  mode: JournalMode
  lockBudgetMs: number
  acquireBusyMs: number
  stagingMaxBytes: number
  stall?: CopierStall
}

export interface SupervisorRequest {
  v: 1
  copier: CopierRequest
  stall?: SupervisorStall
}

export type FailStage =
  | 'request' | 'spawn' | 'supervisor' | 'write' | 'acquire' | 'identity' | 'copy' | 'check' | 'report'
const FAIL_STAGES: readonly string[] = ['request', 'spawn', 'supervisor', 'write', 'acquire', 'identity', 'copy', 'check', 'report']

export interface CopierReport { ok: true; bytes: number; holdMs: number; checkMs: number; retries: number; mode: JournalMode }

export type CopierLine =
  | { ev: 'created'; dev: string; ino: string }
  | { ev: 'acquiring' }
  | { ev: 'locked' }
  | { ev: 'released' }
  | ({ ev: 'report' } & CopierReport)
  | { ev: 'fail'; stage: FailStage; error: string }

export type SupervisorLine =
  | { ev: 'spawned'; copierPid: number }
  | { ev: 'armed' }
  | { ev: 'supervisor-killed'; phase: 'lock' | 'cancel' | 'parent' | 'protocol' }
  | { ev: 'copier-exit'; code: number | null; signal: string | null }
  | { ev: 'fail'; stage: FailStage; error: string }

export type RelayedLine = ({ from: 'copier' } & CopierLine) | ({ from: 'supervisor' } & SupervisorLine)

/** The production request: there is no parameter for a test stall. */
export function buildSupervisorRequest(input: {
  src: string
  partial: string
  expect: FileIdentity
  mode: JournalMode
  stagingMaxBytes: number
  lockBudgetMs?: number
  acquireBusyMs?: number
}): SupervisorRequest {
  return {
    v: 1,
    copier: {
      v: 1,
      src: input.src,
      partial: input.partial,
      expect: { dev: input.expect.dev, ino: input.expect.ino },
      mode: input.mode,
      lockBudgetMs: input.lockBudgetMs ?? DEFAULT_LOCK_BUDGET_MS,
      acquireBusyMs: input.acquireBusyMs ?? DEFAULT_ACQUIRE_BUSY_MS,
      stagingMaxBytes: input.stagingMaxBytes,
    },
  }
}

/**
 * The command that starts a child role: the compiled binary itself, or Bun
 * with the absolute source entry point. `moduleUrl` is this module's URL;
 * compiled modules live under Bun's virtual `$bunfs` root.
 */
export function childCommand(moduleUrl = import.meta.url, execPath = process.execPath): string[] {
  if (moduleUrl.includes('$bunfs')) return [execPath]
  return [execPath, path.resolve(path.dirname(new URL(moduleUrl).pathname), '..', 'index.ts')]
}

export function supervisorKillMs(request: CopierRequest): number {
  return request.acquireBusyMs + request.lockBudgetMs + KILL_MARGIN_MS
}

type Fields = Record<string, unknown>

function exactKeys(value: unknown, required: readonly string[], optional: readonly string[] = []): value is Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value)
  return required.every(key => keys.includes(key)) && keys.every(key => required.includes(key) || optional.includes(key))
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isPositive = (value: unknown): value is number => isCount(value) && value > 0
const isDecimal = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9]\d{0,24})$/.test(value)
const isAbsolute = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && path.isAbsolute(value) && !value.includes('\0')

function validCopierRequest(value: unknown): value is CopierRequest {
  if (!exactKeys(value, ['v', 'src', 'partial', 'expect', 'mode', 'lockBudgetMs', 'acquireBusyMs', 'stagingMaxBytes'], ['stall'])) return false
  if (value.v !== 1 || !isAbsolute(value.src) || !isAbsolute(value.partial)) return false
  // The partial is a `.partial` directly inside `<dir of src>/backups/`.
  const partial = path.normalize(value.partial)
  if (partial !== value.partial || !partial.endsWith('.partial')) return false
  if (path.dirname(partial) !== path.join(path.dirname(path.normalize(value.src)), 'backups')) return false
  if (!exactKeys(value.expect, ['dev', 'ino']) || !isDecimal(value.expect.dev) || !isDecimal(value.expect.ino)) return false
  if (typeof value.mode !== 'string' || !JOURNAL_MODES.includes(value.mode)) return false
  if (!isPositive(value.lockBudgetMs) || !isPositive(value.acquireBusyMs) || !isPositive(value.stagingMaxBytes)) return false
  return value.stall === undefined || (typeof value.stall === 'string' && COPIER_STALLS.includes(value.stall))
}

function validSupervisorRequest(value: unknown): value is SupervisorRequest {
  if (!exactKeys(value, ['v', 'copier'], ['stall'])) return false
  if (value.v !== 1 || !validCopierRequest(value.copier)) return false
  return value.stall === undefined || (typeof value.stall === 'string' && SUPERVISOR_STALLS.includes(value.stall))
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text) } catch { return undefined }
}

export function parseCopierRequest(text: string): CopierRequest | null {
  const value = parseJson(text)
  return validCopierRequest(value) ? value : null
}

export function parseSupervisorRequest(text: string): SupervisorRequest | null {
  const value = parseJson(text)
  return validSupervisorRequest(value) ? value : null
}

function validFail(value: Fields): boolean {
  return exactKeys(value, ['ev', 'stage', 'error']) && typeof value.stage === 'string'
    && FAIL_STAGES.includes(value.stage) && typeof value.error === 'string'
}

/** One copier line as the copier writes it (no `from`), or null. */
export function parseCopierLine(value: unknown): CopierLine | null {
  if (!exactKeys(value, ['ev'], ['dev', 'ino', 'ok', 'bytes', 'holdMs', 'checkMs', 'retries', 'mode', 'stage', 'error'])) return null
  switch (value.ev) {
    case 'created':
      return exactKeys(value, ['ev', 'dev', 'ino']) && isDecimal(value.dev) && isDecimal(value.ino) ? value as CopierLine : null
    case 'acquiring':
    case 'locked':
    case 'released':
      return exactKeys(value, ['ev']) ? value as CopierLine : null
    case 'report':
      return exactKeys(value, ['ev', 'ok', 'bytes', 'holdMs', 'checkMs', 'retries', 'mode']) && value.ok === true
        && isPositive(value.bytes) && isCount(value.holdMs) && isCount(value.checkMs) && isCount(value.retries)
        && typeof value.mode === 'string' && JOURNAL_MODES.includes(value.mode) ? value as CopierLine : null
    case 'fail':
      return validFail(value) ? value as CopierLine : null
    default:
      return null
  }
}

function parseSupervisorLine(value: Fields): SupervisorLine | null {
  switch (value.ev) {
    case 'spawned':
      return exactKeys(value, ['ev', 'copierPid']) && isPositive(value.copierPid) ? value as SupervisorLine : null
    case 'armed':
      return exactKeys(value, ['ev']) ? value as SupervisorLine : null
    case 'supervisor-killed':
      return exactKeys(value, ['ev', 'phase']) && ['lock', 'cancel', 'parent', 'protocol'].includes(value.phase as string)
        ? value as SupervisorLine : null
    case 'copier-exit':
      return exactKeys(value, ['ev', 'code', 'signal'])
        && (value.code === null || Number.isSafeInteger(value.code))
        && (value.signal === null || typeof value.signal === 'string') ? value as SupervisorLine : null
    case 'fail':
      return validFail(value) ? value as SupervisorLine : null
    default:
      return null
  }
}

/** One relayed line as the server reads it, or null. */
export function parseRelayedLine(text: string): RelayedLine | null {
  const value = parseJson(text)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { from, ...rest } = value as Fields
  if (from === 'copier') {
    const line = parseCopierLine(rest)
    return line ? { from, ...line } : null
  }
  if (from === 'supervisor') {
    const line = parseSupervisorLine(rest)
    return line ? { from, ...line } : null
  }
  return null
}

/** The chunks of a byte stream, read through its reader. */
export async function* chunks(stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    reader.releaseLock()
  }
}

/** Splits a byte stream into lines and enforces the cap. */
export class LineCollector {
  private readonly decoder = new TextDecoder()
  private buffer = ''
  private bytes = 0
  readonly lines: string[] = []
  overflow = false

  constructor(private readonly maxBytes = MAX_STREAM_BYTES) {}

  /** Returns the complete lines this chunk finished; none once over the cap. */
  push(chunk: Uint8Array): string[] {
    if (this.overflow) return []
    this.bytes += chunk.byteLength
    if (this.bytes > this.maxBytes) {
      this.overflow = true
      return []
    }
    this.buffer += this.decoder.decode(chunk, { stream: true })
    const done: string[] = []
    for (let index = this.buffer.indexOf('\n'); index >= 0; index = this.buffer.indexOf('\n')) {
      done.push(this.buffer.slice(0, index))
      this.buffer = this.buffer.slice(index + 1)
    }
    this.lines.push(...done)
    return done
  }

  /** The unterminated tail at end of stream (a protocol error when non-empty). */
  rest(): string {
    return this.buffer + this.decoder.decode()
  }
}

export type AttemptJudgement = {
  /** The supervisor proved the copier was reaped, or never started one (D5). */
  reaped: boolean
  copierPid: number | null
  /** The copier's `created` identity, the only file cleanup may touch (D4). */
  created: FileIdentity | null
  outcome: { ok: true; report: CopierReport } | { ok: false; stage: FailStage; error: string }
}

/**
 * Judge one finished attempt from the supervisor's stdout and exit code (D4,
 * D6). Success needs exit 0, a `copier-exit` with code 0, and exactly one
 * final line: an `ok` report after `released`.
 */
export function judgeAttempt(stream: { lines: string[]; rest: string; overflow: boolean }, exitCode: number | null): AttemptJudgement {
  const judgement: AttemptJudgement = { reaped: false, copierPid: null, created: null, outcome: { ok: false, stage: 'report', error: '' } }
  const fail = (stage: FailStage, error: string): AttemptJudgement => ({ ...judgement, outcome: { ok: false, stage, error } })
  let spawned = false
  let exit: { code: number | null; signal: string | null } | null = null
  let killed: string | null = null
  let released = false
  let protocolError: string | null = stream.overflow ? `output exceeded ${MAX_STREAM_BYTES} bytes` : null
  if (!protocolError && stream.rest !== '') protocolError = 'unterminated output line'
  const finals: RelayedLine[] = []
  for (const text of stream.lines) {
    const line = parseRelayedLine(text)
    if (!line) { protocolError ??= `unrecognized line: ${text.slice(0, 200)}`; continue }
    if (exit) { protocolError ??= `line after copier-exit: ${line.ev}`; continue }
    if (line.from === 'supervisor') {
      if (line.ev === 'spawned') {
        if (spawned) protocolError ??= 'second spawned line'
        spawned = true
        judgement.copierPid = line.copierPid
      } else if (line.ev === 'copier-exit') {
        if (!spawned) protocolError ??= 'copier-exit without spawned'
        exit = { code: line.code, signal: line.signal }
      } else if (line.ev === 'supervisor-killed') killed ??= line.phase
      else if (line.ev === 'fail') finals.push(line)
      else if (!spawned) protocolError ??= `${line.ev} before spawned`
      continue
    }
    if (!spawned) { protocolError ??= `copier line before spawned: ${line.ev}`; continue }
    if (line.ev === 'created') {
      if (judgement.created) protocolError ??= 'second created line'
      judgement.created = { dev: line.dev, ino: line.ino }
    } else if (line.ev === 'released') released = true
    else if (line.ev === 'report' || line.ev === 'fail') {
      if (line.ev === 'report' && !released) protocolError ??= 'report without released'
      finals.push(line)
    }
  }
  judgement.reaped = exit !== null || !spawned
  if (protocolError) return fail('report', protocolError)
  if (finals.length > 1) return fail('report', 'more than one final line')
  const final = finals[0]
  if (final?.ev === 'fail') return fail(final.stage, final.error)
  if (killed) return fail('report', `copier killed by the supervisor (${killed})${exit ? `, exit ${exit.signal ?? exit.code}` : ''}`)
  if (!final) return fail('report', `no final line (supervisor exit ${exitCode}${exit ? `, copier exit ${exit.signal ?? exit.code}` : ''})`)
  if (exitCode !== 0) return fail('report', `supervisor exited ${exitCode} after an ok report`)
  if (!exit || exit.code !== 0) return fail('report', `copier exited ${exit ? exit.signal ?? exit.code : 'unreported'} after an ok report`)
  if (!judgement.created) return fail('report', 'report without created')
  const { ev: _ev, from: _from, ...report } = final as { from: 'copier' } & { ev: 'report' } & CopierReport
  return { ...judgement, outcome: { ok: true, report } }
}
