// legacyEnvWorkerProbe.ts - One process whose main thread and one worker
// thread both load the real `config.ts`, as the server's log-match and
// session-refresh workers do (rename-agentboard-to-kawai, runtime-naming "One
// warning per legacy variable"). The main thread loads config, starts this
// file again as a worker, waits until the worker has loaded config too, and
// prints `PROBE {"worker":true}`; the parent counts the warnings on stderr.
import { isMainThread, parentPort } from 'node:worker_threads'

await import('../../config')

if (isMainThread) {
  const worker = new Worker(import.meta.path)
  await new Promise<void>((resolve, reject) => {
    worker.addEventListener('message', () => resolve())
    worker.addEventListener('error', (event) => reject(new Error(event.message)))
  })
  await worker.terminate()
  console.log(`PROBE ${JSON.stringify({ worker: true })}`)
  process.exit(0)
} else {
  parentPort!.postMessage('loaded')
}
