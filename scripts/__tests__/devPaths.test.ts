// devPaths.test.ts - The development entry points' data-home paths
// (rename-agentboard-to-kawai task 3.8): the vite dev server's TLS pair is
// `~/.kawai`'s, falling back to the legacy pair while that home is not yet
// migrated; and `scripts/dev-server.ts`, run on a disposable HOME, hands the
// server no LOG_FILE, so the real startup and `config.ts` put the log at
// `~/.kawai/kawai.log` (a stub `bun` on PATH runs the data-home probe in place
// of the watched server).
import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { devHttpsOptions, devTlsFiles } from '../lib/devTls'

const REPO_ROOT = path.resolve(import.meta.dir, '..', '..')
const DEV_SERVER = path.join(REPO_ROOT, 'scripts', 'dev-server.ts')
const PROBE = path.join(REPO_ROOT, 'src', 'server', '__tests__', 'fixtures', 'dataHomeProbe.ts')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-dev-paths-'))
  dirs.push(dir)
  return dir
}

function pair(home: string, dir: string, files: Array<'cert' | 'key'> = ['cert', 'key']): void {
  fs.mkdirSync(path.join(home, dir), { recursive: true })
  for (const file of files) fs.writeFileSync(path.join(home, dir, `tls-${file}.pem`), `${dir} ${file}`)
}

describe('devTlsFiles', () => {
  test('the Kawai pair wins; the legacy pair serves while not migrated; half pairs and no HOME mean plain HTTP', () => {
    const cases: Array<[string, (home: string) => void, string | null]> = [
      ['both pairs', (home) => { pair(home, '.kawai'); pair(home, '.agentboard') }, '.kawai'],
      ['only the legacy pair (not yet migrated)', (home) => pair(home, '.agentboard'), '.agentboard'],
      ['a half Kawai pair beside a legacy pair', (home) => { pair(home, '.kawai', ['cert']); pair(home, '.agentboard') }, '.agentboard'],
      ['half pairs only', (home) => { pair(home, '.kawai', ['key']); pair(home, '.agentboard', ['cert']) }, null],
      ['none', () => {}, null],
    ]
    for (const [name, arrange, dir] of cases) {
      const home = tempDir()
      arrange(home)
      const expected = dir === null ? null : { cert: path.join(home, dir, 'tls-cert.pem'), key: path.join(home, dir, 'tls-key.pem') }
      expect({ name, files: devTlsFiles(home) }).toEqual({ name, files: expected })
    }
    expect(devTlsFiles(undefined)).toBeNull()
    const home = tempDir()
    pair(home, '.agentboard')
    expect(devHttpsOptions(home)).toEqual({ cert: Buffer.from('.agentboard cert'), key: Buffer.from('.agentboard key') })
  })
})

describe('scripts/dev-server.ts on a disposable HOME', () => {
  test('passes no LOG_FILE, so the server started under it logs to ~/.kawai/kawai.log', () => {
    const home = tempDir()
    const bin = path.join(home, 'bin')
    fs.mkdirSync(bin)
    // The stub stands in for `bun --watch src/server/index.ts` and runs the probe instead.
    fs.writeFileSync(path.join(bin, 'bun'), `#!/bin/sh\necho "ARGS $*"\nexec "${process.execPath}" "${PROBE}" open\n`, { mode: 0o755 })
    const run = Bun.spawnSync([process.execPath, DEV_SERVER], {
      cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe',
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    })
    const out = run.stdout.toString()
    expect({ exit: run.exitCode, stderr: run.exitCode === 0 ? '' : run.stderr.toString() }).toEqual({ exit: 0, stderr: '' })
    expect(out).toContain('ARGS --watch src/server/index.ts')
    const line = out.split('\n').find((text) => text.startsWith('PROBE '))!
    expect(JSON.parse(line.slice('PROBE '.length))).toMatchObject({ row: 'H3', logFile: path.join(home, '.kawai', 'kawai.log') })
  })
})
