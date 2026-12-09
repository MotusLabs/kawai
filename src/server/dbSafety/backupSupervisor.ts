// The interval backup's supervisor role (background-interval-backups D1, D3),
// started by the server as this executable with `KAWAI_DB_BACKUP_CHILD=
// supervisor`. It never opens SQLite and does no synchronous I/O beyond small
// pipe writes, so its event loop stays free to enforce the copier's lock
// bound: when the copier writes `acquiring`, the supervisor arms a SIGKILL at
// `acquireBusyMs + lockBudgetMs + 500` ms and only then writes `armed`, so the
// bound covers the copier's first SQLite call. It relays the copier's lines
// tagged `from: 'copier'`, reaps the copier, and reports its exit as
// `copier-exit`, the server's only evidence that the copier is gone (D5).
// SIGTERM (the server's deadline or stop) and a changed parent kill the copier.
import fs from 'node:fs'
import {
  CHILD_ROLE_ENV,
  MAX_STDERR_BYTES,
  MAX_STREAM_BYTES,
  LineCollector,
  childCommand,
  chunks,
  parseCopierLine,
  parseSupervisorRequest,
  supervisorKillMs,
  type SupervisorLine,
} from './backupProtocol'

const PPID_POLL_MS = 500

function emit(line: Record<string, unknown>): void {
  const bytes = Buffer.from(`${JSON.stringify(line)}\n`)
  for (let offset = 0; offset < bytes.length;) {
    try {
      offset += fs.writeSync(1, bytes, offset)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error
      Bun.sleepSync(1)
    }
  }
}

const own = (line: SupervisorLine) => emit({ from: 'supervisor', ...line })

async function readRequest(): Promise<string> {
  const reader = Bun.stdin.stream().getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const index = text.indexOf('\n')
    if (index >= 0) return text.slice(0, index)
    const chunk = await reader.read()
    if (chunk.done) return text
    text += decoder.decode(chunk.value, { stream: true })
    if (text.length > MAX_STREAM_BYTES) return ''
  }
}

async function main(): Promise<void> {
  const request = parseSupervisorRequest(await readRequest())
  if (!request) {
    own({ ev: 'fail', stage: 'request', error: 'missing or invalid supervisor request' })
    process.exit(2)
  }
  let copier: ReturnType<typeof Bun.spawn<'pipe', 'pipe', 'pipe'>>
  try {
    copier = Bun.spawn(childCommand(), {
      env: { [CHILD_ROLE_ENV]: 'copier' },
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
    })
  } catch (error) {
    own({ ev: 'fail', stage: 'spawn', error: error instanceof Error ? error.message : String(error) })
    process.exit(0)
  }
  own({ ev: 'spawned', copierPid: copier.pid })
  let killTimer: ReturnType<typeof setTimeout> | null = null
  let killed = false
  const kill = (phase: 'lock' | 'cancel' | 'parent' | 'protocol') => {
    if (killed || copier.exitCode !== null || copier.signalCode !== null) return
    killed = true
    copier.kill('SIGKILL')
    own({ ev: 'supervisor-killed', phase })
  }
  process.on('SIGTERM', () => kill('cancel'))
  const parent = process.ppid
  const poll = setInterval(() => { if (process.ppid !== parent) kill('parent') }, PPID_POLL_MS)

  copier.stdin.write(`${JSON.stringify(request.copier)}\n`)
  copier.stdin.flush()

  const stderr = (async () => {
    let kept = 0
    for await (const chunk of chunks(copier.stderr)) {
      if (kept >= MAX_STDERR_BYTES) continue
      const part = chunk.subarray(0, MAX_STDERR_BYTES - kept)
      kept += part.byteLength
      try { fs.writeSync(2, part) } catch { /* stderr is best effort */ }
    }
  })()

  const collector = new LineCollector()
  for await (const chunk of chunks(copier.stdout)) {
    const lines = collector.push(chunk)
    if (collector.overflow) { kill('protocol'); continue }
    for (const text of lines) {
      let value: unknown
      try { value = JSON.parse(text) } catch { value = undefined }
      const line = parseCopierLine(value)
      if (!line) {
        own({ ev: 'fail', stage: 'report', error: `unrecognized copier line: ${text.slice(0, 200)}` })
        kill('protocol')
        continue
      }
      emit({ from: 'copier', ...line })
      if (line.ev === 'acquiring' && !killTimer && !killed) {
        // Arm before answering: the copier makes no SQLite call before `armed`.
        killTimer = setTimeout(() => kill('lock'), supervisorKillMs(request.copier))
        if (request.stall !== 'withhold-armed') {
          copier.stdin.write('armed\n')
          copier.stdin.flush()
          own({ ev: 'armed' })
        }
      } else if (line.ev === 'released' && killTimer) {
        clearTimeout(killTimer)
        killTimer = null
      }
    }
  }
  if (request.stall === 'exit-before-reap') process.exit(0)
  const code = await copier.exited
  if (killTimer) clearTimeout(killTimer)
  clearInterval(poll)
  await stderr
  const signal = copier.signalCode === null ? null : String(copier.signalCode)
  own({ ev: 'copier-exit', code: signal ? null : code, signal })
  process.exit(0)
}

await main()
