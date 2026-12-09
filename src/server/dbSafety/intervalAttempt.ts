// One interval backup attempt as the server sees it (background-interval-
// backups D4–D6): spawn the supervisor, send its request, collect its stdout
// under the 64 KiB cap, and judge the lines once the supervisor has exited.
// The server never waits on either child synchronously. Cancellation (the
// 15-minute deadline or `stop()`) sends SIGTERM to the supervisor, which kills
// and reaps the copier; a supervisor still alive 5 s later is killed with
// SIGKILL, and then the copier's reaping is unproven (`reaped: false`), so the
// caller keeps its single-flight slot (D5).
import fs from 'node:fs'
import os from 'node:os'
import {
  CHILD_ROLE_ENV,
  LineCollector,
  MAX_STDERR_BYTES,
  childCommand,
  chunks,
  judgeAttempt,
  type AttemptJudgement,
  type SupervisorRequest,
} from './backupProtocol'

export const INTERVAL_DEADLINE_MS = 15 * 60 * 1000
const SUPERVISOR_KILL_GRACE_MS = 5_000

export type CancelReason = 'stopped' | 'deadline exceeded'

export interface AttemptResult {
  judgement: AttemptJudgement
  supervisorPid: number | null
  /** Set when `cancel()` or the deadline ran before the attempt finished; publication rechecks the live value. */
  cancelled: CancelReason | null
  stderr: string
}

export interface AttemptOptions {
  /** The command that starts a child role; tests point it at a missing executable. */
  command?: string[]
  deadlineMs?: number
}

export class IntervalAttempt {
  readonly done: Promise<AttemptResult>
  private proc: ReturnType<typeof Bun.spawn<'pipe', 'pipe', 'pipe'>> | null = null
  private exited = false
  private cancelReason: CancelReason | null = null
  private killTimer: ReturnType<typeof setTimeout> | null = null

  constructor(request: SupervisorRequest, options: AttemptOptions = {}) {
    this.done = this.run(request, options)
  }

  get cancelled(): CancelReason | null {
    return this.cancelReason
  }

  /**
   * Record the cancellation, then ask a live supervisor to kill and reap the
   * copier, SIGKILLing it if it lingers. The record is kept apart from the
   * signal: a cancellation after the supervisor exits still stops publication,
   * which reads `cancelled` in its synchronous block (D4).
   */
  cancel(reason: CancelReason): void {
    if (this.cancelReason) return
    this.cancelReason = reason
    const proc = this.proc
    if (!proc || this.exited) return
    try { proc.kill('SIGTERM') } catch { /* already gone */ }
    this.killTimer = setTimeout(() => {
      if (!this.exited) try { proc.kill('SIGKILL') } catch { /* already gone */ }
    }, SUPERVISOR_KILL_GRACE_MS)
    this.killTimer.unref?.()
  }

  private async run(request: SupervisorRequest, options: AttemptOptions): Promise<AttemptResult> {
    const spawnFailure = (error: string): AttemptResult => ({
      judgement: { reaped: true, copierPid: null, created: null, outcome: { ok: false, stage: 'spawn', error } },
      supervisorPid: null, cancelled: this.cancelReason, stderr: '',
    })
    let proc: ReturnType<typeof Bun.spawn<'pipe', 'pipe', 'pipe'>>
    try {
      proc = Bun.spawn(options.command ?? childCommand(), {
        env: { [CHILD_ROLE_ENV]: 'supervisor' },
        stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      })
    } catch (error) {
      this.exited = true
      return spawnFailure(error instanceof Error ? error.message : String(error))
    }
    this.proc = proc
    const deadline = setTimeout(() => this.cancel('deadline exceeded'), options.deadlineMs ?? INTERVAL_DEADLINE_MS)
    deadline.unref?.()
    try {
      try {
        proc.stdin.write(`${JSON.stringify(request)}\n`)
        await proc.stdin.end()
      } catch { /* the supervisor's exit and lines tell what happened */ }
      const stderr = collectStderr(proc.stderr)
      const collector = new LineCollector()
      for await (const chunk of chunks(proc.stdout)) {
        collector.push(chunk)
        // Beyond the cap the attempt is over; the copier's exit can no longer be read.
        if (collector.overflow && !this.cancelReason) {
          try { proc.kill('SIGTERM') } catch { /* already gone */ }
        }
      }
      const exitCode = await proc.exited
      this.exited = true
      const judgement = judgeAttempt({ lines: collector.lines, rest: collector.rest(), overflow: collector.overflow }, exitCode)
      return { judgement, supervisorPid: proc.pid, cancelled: this.cancelReason, stderr: await stderr }
    } finally {
      this.exited = true
      clearTimeout(deadline)
      if (this.killTimer) clearTimeout(this.killTimer)
    }
  }
}

async function collectStderr(stream: ReadableStream<Uint8Array>): Promise<string> {
  const parts: Uint8Array[] = []
  let kept = 0
  for await (const chunk of chunks(stream)) {
    if (kept >= MAX_STDERR_BYTES) continue
    const part = chunk.subarray(0, MAX_STDERR_BYTES - kept)
    parts.push(part)
    kept += part.byteLength
  }
  return Buffer.concat(parts).toString('utf8')
}

/** Half the memory available to this process: the cgroup's headroom, else free memory (D8). */
export function stagingMaxBytes(readFile: (file: string) => string = file => fs.readFileSync(file, 'utf8')): number {
  let available = os.freemem()
  try {
    const max = readFile('/sys/fs/cgroup/memory.max').trim()
    const current = Number(readFile('/sys/fs/cgroup/memory.current').trim())
    if (max !== 'max' && Number.isFinite(Number(max)) && Number.isFinite(current)) {
      available = Math.max(0, Number(max) - current)
    }
  } catch { /* no cgroup v2 limit readable: free memory */ }
  return Math.max(1, Math.floor(available / 2))
}
