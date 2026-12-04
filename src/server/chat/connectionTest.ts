// The connection test (relay-setup-flow group 3; umbrella D8). Claude-runtime
// profiles only: a Codex profile reports "not supported" beside its existing
// login check. The test resolves and composes exactly as creation does
// (claudeSpawnLaunch + launchFields over the manager's spawn inputs), applies
// the same credential gate, and runs one print-mode request through the
// resolved executable with transcript persistence off, spawned as an owned
// process group by the runtime package's spawn helper. One 30-second budget
// covers the model-list read, the spawn, the request, and the cleanup; the
// group is killed and reaped on every exit path. One test runs per provider;
// a second reports busy. The test writes nothing: no session, transcript,
// wire log, row, limit event, or cooldown — it has no handle to any of them,
// and its result goes back to the asking client only. Output is redacted with
// the exact credential snapshot before any sink and tail-capped.
import { StringDecoder } from 'node:string_decoder'
import { hasCodexLogin } from '@motuslabs/agent-runtime/codex'
import { assistantLimitFailure, rejectedResetsAt, rejectedWindow, retryLimitFailure, type LimitFailure } from '@motuslabs/agent-runtime/usage'
import type { AgentErrorEvidence } from '@motuslabs/agent-runtime'
import type { ConnectionTestResult } from '../../shared/providerSetup'
import { assistantFailureEvidence, retryFailureEvidence } from '../../../packages/agent-runtime/src/claude/failureEvidence'
import { resolveLaunch } from '../../../packages/agent-runtime/src/process/launch'
import { createLineSplitter } from '../../../packages/agent-runtime/src/process/lineSplitter'
import { spawnOwned, type OwnedProcess, type OwnedSpawnRequest } from '../../../packages/agent-runtime/src/process/ownedProcess'
import { hasClaudeAuthIn } from './chatAuth'
import { credentialGateRefusal, HeaderValueRefusal, resolveClaudeProfileDetail } from './ClaudeProfiles'
import { classifyConnection, failureOutcome, type ListEvidence, type RequestOutcome } from './connectionDiagnostics'
import { ConnectionRedactor, snapshotSecrets, tailCap, WITHHELD } from './connectionRedactor'
import { resolveProfileCatalog, type ProfileCatalogContext } from './profileCatalog'
import { claudeSpawnLaunch, launchFields, type ClaudeSpawnInput, type ClaudeSpawnLaunch } from './provider/claudeRuntimeLaunch'

export const CONNECTION_TEST_BUDGET_MS = 30_000
export const CONNECTION_TEST_PROMPT = 'Reply with the single word OK'
const OUTPUT_TAIL = 4096
/** The owned process's retained stderr window (ownedProcess.ts STDERR_TAIL_BYTES): a tail this long may have lost its front. */
const STDERR_RETAINED = 8 * 1024

export interface ConnectionTestDeps {
  /** The manager's creation inputs for a profile at a path (F2); a read-only registry. */
  spawnInput: (profileId: string, projectPath: string) => Promise<ClaudeSpawnInput>
  /** The model list for the composed launch, read within the remaining budget (D10); evidence only. */
  listEvidence?: (input: { profileId: string; projectPath: string; spawn: ClaudeSpawnLaunch; signal: AbortSignal }) => Promise<{ evidence: ListEvidence | null; generation: string | null }>
  /** The owned spawn; tests may wrap it to observe the request and the group. */
  spawn?: (request: OwnedSpawnRequest) => OwnedProcess
  budgetMs?: number
}

/** The print-mode argv for a composed launch: creation's settings, model, and setting sources, persistence off. */
export function connectionTestArgv(spawn: ClaudeSpawnLaunch): string[] {
  const fixed = launchFields({ sessionId: 'connection-test' }, spawn)
  return [
    '-p', CONNECTION_TEST_PROMPT,
    '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence',
    '--setting-sources', fixed.settingSources.join(','),
    ...('settings' in fixed && fixed.settings ? ['--settings', JSON.stringify(fixed.settings)] : []),
    ...(spawn.model ? ['--model', spawn.model] : []),
  ]
}

interface Observed {
  result: { ok: boolean; text: string } | null
  evidence: AgentErrorEvidence | null
  finalEvidence: boolean
  limit: LimitFailure | null
  resetsAt: string | null
  window: string | null
  text: string
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Read one stream-json frame with the package's own limit predicate and evidence readers. */
function observe(seen: Observed, line: string): void {
  let frame: unknown
  try {
    frame = JSON.parse(line)
  } catch {
    return
  }
  if (!isObject(frame)) return
  // A subagent's frames describe its own requests, not this launch's.
  if (frame.parent_tool_use_id != null) return
  if (frame.type === 'rate_limit_event' && rejectedResetsAt(frame.rate_limit_info) !== null) {
    seen.resetsAt = rejectedResetsAt(frame.rate_limit_info)
    seen.window = rejectedWindow(frame.rate_limit_info)
  } else if (frame.type === 'system' && frame.subtype === 'api_retry') {
    seen.limit ??= retryLimitFailure(frame, seen.resetsAt, seen.window)
    if (!seen.finalEvidence) seen.evidence = retryFailureEvidence(frame)
  } else if (frame.type === 'assistant' && frame.error) {
    const message = isObject(frame.message) ? frame.message : {}
    const content = Array.isArray(message.content) ? message.content : []
    const text = content.map((b) => (isObject(b) && b.type === 'text' ? String(b.text ?? '') : '')).join('\n')
    seen.evidence = assistantFailureEvidence(frame.error, text)
    seen.finalEvidence = true
    seen.text = text
    seen.limit = assistantLimitFailure(frame.error, text, seen.resetsAt, seen.window) ?? seen.limit
  } else if (frame.type === 'assistant' && !seen.finalEvidence) {
    // Progress after a retry: the earlier retry failure is not this turn's outcome.
    seen.evidence = null
  } else if (frame.type === 'result') {
    const text = typeof frame.result === 'string' ? frame.result : Array.isArray(frame.errors) ? frame.errors.join('; ') : ''
    seen.result = { ok: frame.subtype === 'success' && frame.is_error !== true, text }
    if (!seen.text) seen.text = text
  }
}

export class ConnectionTester {
  private readonly running = new Set<string>()

  constructor(private readonly deps: ConnectionTestDeps) {}

  async test(profileId: string, projectPath: string, signal?: AbortSignal): Promise<ConnectionTestResult> {
    const input = await this.deps.spawnInput(profileId, projectPath)
    const ctx: ProfileCatalogContext = { projectPath, ...(input.profileCatalogHome ? { homeDir: input.profileCatalogHome } : {}) }
    const profile = resolveProfileCatalog(ctx).profiles.get(profileId)
    if (!profile) throw new Error(`Unknown Claude profile "${profileId}".`)
    if (profile.runtime === 'codex') {
      const launch = resolveClaudeProfileDetail(profileId, {}, ctx).launch
      const ok = launch.runtime === 'codex' && hasCodexLogin(launch.codexHome)
      return { kind: 'not-supported', profileId, loginCheck: { ok, message: ok ? 'The Codex home is logged in.' : 'The Codex home is not logged in; run `codex login` with its CODEX_HOME.' } }
    }
    if (this.running.has(profile.providerId)) return { kind: 'busy', profileId, providerId: profile.providerId }
    this.running.add(profile.providerId)
    try {
      return await this.run(profileId, projectPath, input, ctx, signal)
    } finally {
      this.running.delete(profile.providerId)
    }
  }

  private async run(profileId: string, projectPath: string, input: ClaudeSpawnInput, ctx: ProfileCatalogContext, signal?: AbortSignal): Promise<ConnectionTestResult> {
    const started = Date.now()
    const budgetMs = this.deps.budgetMs ?? CONNECTION_TEST_BUDGET_MS
    const snapshot = input.getProviderEnvSnapshot?.() ?? { env: input.getProviderEnv?.() ?? {}, storeSourced: new Set<string>() }
    const profile = resolveProfileCatalog(ctx).profiles.get(profileId)!
    const env = (name: string) => snapshot.env[name] ?? process.env[name] ?? ''
    const headerGaps = Object.entries(profile.headers ?? {}).filter(([, variable]) => env(variable) === '').map(([header, variable]) => ({ header, variable }))
    let redactor = new ConnectionRedactor(snapshotSecrets({ snapshotEnv: snapshot.env }))
    const finish = (outcome: RequestOutcome, extra: { limit?: LimitFailure | null; structured?: { type: string | null; code: string | null } | null; list?: { evidence: ListEvidence | null; generation: string | null }; output?: string; loginOnly?: boolean } = {}): ConnectionTestResult => {
      const diagnostic = classifyConnection({
        context: 'test', limit: extra.limit ?? null, outcome, structured: extra.structured ?? null,
        list: extra.list?.evidence ?? null, generation: extra.list?.generation ?? null, headerGaps, ...(extra.loginOnly ? { loginOnly: true } : {}),
      })
      return {
        kind: 'result', profileId, durationMs: Date.now() - started,
        diagnostic: { ...diagnostic, evidence: redactor.redact(diagnostic.evidence), notes: diagnostic.notes.map(note => redactor.redact(note)) },
        ...(extra.output ? { output: redactor.redact(extra.output) } : {}),
      }
    }
    // The production gate first (D9-1): a declared token must resolve; nothing else substitutes.
    const refusal = credentialGateRefusal(profileId, ctx, snapshot.env)
    if (refusal) return finish({ kind: 'preflight-refusal', message: refusal })
    let spawn: ClaudeSpawnLaunch
    try {
      spawn = claudeSpawnLaunch({ ...input, claudeProfileId: profileId, projectPath, getProviderEnvSnapshot: () => snapshot })
    } catch (error) {
      if (error instanceof HeaderValueRefusal) return finish({ kind: 'header-refused', header: error.names[0] ?? 'header' })
      return { kind: 'error', profileId, message: redactor.redact(error instanceof Error ? error.message : String(error)) }
    }
    redactor = new ConnectionRedactor(snapshotSecrets({ snapshotEnv: snapshot.env, childEnv: spawn.launch.childEnv }))
    const hostLogin = profile.authTokenEnv === undefined && profile.headers === undefined
    if (hostLogin && !hasClaudeAuthIn(spawn.launch.childEnv)) return finish({ kind: 'preflight-refusal', message: 'Chat sessions need Claude authentication on the server; no login or key reaches this launch.' })
    if (!spawn.launch.executablePath) return { kind: 'error', profileId, message: 'No Claude executable is available for the test.' }
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(), budgetMs)
    const onCancel = () => deadline.abort()
    signal?.addEventListener('abort', onCancel, { once: true })
    let owned: OwnedProcess | null = null
    try {
      const list = await Promise.race([
        this.deps.listEvidence?.({ profileId, projectPath, spawn, signal: deadline.signal }) ?? Promise.resolve({ evidence: null, generation: null }),
        new Promise<{ evidence: null; generation: null }>((resolve) => deadline.signal.addEventListener('abort', () => resolve({ evidence: null, generation: null }), { once: true })),
      ]).catch(() => ({ evidence: null, generation: null }))
      if (deadline.signal.aborted) return finish(signal?.aborted ? { kind: 'cancelled' } : { kind: 'timeout', boundMs: budgetMs }, { list })
      const spawnOwnedProcess = this.deps.spawn ?? spawnOwned
      owned = spawnOwnedProcess({ command: spawn.launch.executablePath, args: connectionTestArgv(spawn), launch: resolveLaunch(spawn.launch), generation: 1 })
      // A spawn that never produced a process settles its exit as spawn-failed.
      if (owned.pid === null) {
        const exit = await owned.leaderExit
        const message = exit.kind === 'spawn-failed' ? exit.error.message : 'no process was created'
        return { kind: 'error', profileId, message: redactor.redact(`The test process failed to start: ${message}`) }
      }
      owned.stdin.end()
      // Only a clean end of file completes stdout: a close without it may have cut a value.
      let stdoutEof = false
      owned.stdout.once('end', () => { stdoutEof = true })
      const drained = new Promise<void>((resolve) => { owned!.stdout.once('end', resolve); owned!.stdout.once('close', resolve) })
      const seen: Observed = { result: null, evidence: null, finalEvidence: false, limit: null, resetsAt: null, window: null, text: '' }
      const out = redactor.stream()
      // One decoder across chunks: a character split between reads stays whole for matching.
      const decoder = new StringDecoder('utf8')
      let tail = ''
      // The top-level result frame is the outcome: the CLI (or a child it left
      // behind) may outlive it, and the finally block reaps the group anyway.
      let onResult: () => void = () => {}
      const resulted = new Promise<void>((resolve) => { onResult = resolve })
      const lines = createLineSplitter((line) => {
        observe(seen, line)
        if (seen.result) onResult()
      })
      owned.stdout.on('data', (chunk: Buffer) => {
        lines.write(chunk)
        tail = tailCap(tail + out.push(decoder.write(chunk)), OUTPUT_TAIL)
      })
      const ended = await Promise.race([
        // The result frame, or the leader's exit and the end of its output.
        resulted.then(() => 'result' as const),
        Promise.all([owned.leaderExit, drained]).then(() => 'drained' as const),
        new Promise<'aborted'>((resolve) => {
          if (deadline.signal.aborted) resolve('aborted')
          deadline.signal.addEventListener('abort', () => resolve('aborted'), { once: true })
        }),
      ])
      lines.end()
      // Release reads how capture ended, never the outcome: stdout is complete
      // only after the leader exited unsignalled and stdout reached a clean
      // end of file; a result frame first, a close, a signal, a timeout, or a
      // cancel leaves its last characters undecided. Stderr's end is never
      // observed here, so its tail is always read as interrupted.
      // Bytes still pending in the decoder are an incomplete character: its
      // replacement is never pushed (it would hide the value prefix before
      // it), and the end is undecided however the race ended.
      const exit = owned.exited
      const pendingBytes = decoder.end() !== ''
      const stdoutComplete = ended === 'drained' && stdoutEof && exit?.kind === 'exited' && exit.signal === null && !pendingBytes
      tail = tailCap(tail + out.flush({ interrupted: !stdoutComplete }), OUTPUT_TAIL)
      // Each part is redacted before the cap (I2): a cap that cut a value
      // would leave a fragment no exact match finds. The owned stderr tail is
      // itself a bounded raw buffer, so its front may begin mid-value.
      const rawStderr = owned.stderrTail()
      const stderr = rawStderr ? redactor.redactTail(rawStderr, { frontCut: rawStderr.length >= STDERR_RETAINED, interrupted: true }) : ''
      // A withheld part withholds the whole output (I2: a short value, or a text not literal-only).
      const output = out.withheld() || stderr === WITHHELD ? WITHHELD : tailCap(`${tail}${stderr ? `\n${stderr}` : ''}`, OUTPUT_TAIL)
      if (ended === 'aborted') return finish(signal?.aborted ? { kind: 'cancelled' } : { kind: 'timeout', boundMs: budgetMs }, { list, output })
      const structured = seen.evidence && (seen.evidence.type !== null || seen.evidence.code !== null) ? { type: seen.evidence.type, code: seen.evidence.code } : null
      // A reply wins: a retry the CLI recovered from is not the outcome.
      if (seen.result?.ok) return finish({ kind: 'ok' }, { list, output, loginOnly: hostLogin })
      if (seen.limit) return finish(failureOutcome({ status: seen.limit.status, errorClass: seen.limit.kind, type: structured?.type ?? null }, seen.text), { limit: seen.limit, structured, list, output })
      if (seen.evidence) return finish(failureOutcome(seen.evidence, seen.text), { structured, list, output })
      if (!seen.result) return finish({ kind: 'malformed', detail: 'the CLI ended without a result frame' }, { list, output })
      return finish(failureOutcome({ status: null, errorClass: null, type: null }, seen.text), { list, output })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onCancel)
      // Every exit path kills and reaps the group: timeout, error, cancel, and after success.
      if (owned) await owned.terminate({ graceMs: 500, killMs: 2000 }).catch(() => undefined)
    }
  }
}
