// dev-server.ts - `bun run dev`'s backend: the server under `bun --watch`,
// with signals forwarded. It sets no LOG_FILE default: the server names its
// log from the data home it settles at startup (`~/.kawai/kawai.log`, or the
// legacy home's `agentboard.log` while that home is served), so the log and
// the database never split (rename-agentboard-to-kawai task 3.8).

const child = Bun.spawn(['bun', '--watch', 'src/server/index.ts'], {
  env: process.env,
  stdin: 'inherit',
  stdout: 'inherit',
  stderr: 'inherit',
})

const forwardSignal = (signal: NodeJS.Signals) => {
  try {
    child.kill(signal)
  } catch {
    // Child may already be exiting.
  }
}

process.on('SIGINT', () => forwardSignal('SIGINT'))
process.on('SIGTERM', () => forwardSignal('SIGTERM'))

const exitCode = await child.exited
process.exit(exitCode)
