// releaseChecksums.test.ts - SHA256SUMS generation for the release job. The
// updater refuses any update whose tarball hash is not in this file, so the
// script must fail closed: no tarball, no manifest, no release. During the
// rename transition the release passes both base names, `kawai` and the
// legacy `agentboard`, and every one of the eight tarballs must be present
// (rename-agentboard-to-kawai table U row U13).
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { cleanGitEnv } from '../git/gitCommand'

const repoRoot = path.resolve(import.meta.dir, '../../..')
const script = path.join(repoRoot, 'scripts/release-checksums.sh')

const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'] as const
const BASES = ['kawai', 'agentboard'] as const
const ALL = BASES.flatMap((base) => PLATFORMS.map((platform) => `${base}-${platform}.tar.gz`))

type ChecksumRun = { exitCode: number; stderr: string; checksums: string | null }

/** Runs the script for both base names against a temp release dir holding the given tarballs. */
function runScript(tarballs: readonly string[], mode: 'normal' | 'unreadable' = 'normal'): { dir: string } & ChecksumRun {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-checksums-'))
  for (const name of tarballs) {
    fs.writeFileSync(path.join(dir, name), `tarball-bytes-for-${name}\n`)
    if (mode === 'unreadable' && name === 'kawai-linux-x64.tar.gz') fs.chmodSync(path.join(dir, name), 0o000)
  }
  const proc = Bun.spawnSync({
    cmd: ['sh', script, dir, ...BASES],
    cwd: repoRoot,
    env: cleanGitEnv(),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const checksumsPath = path.join(dir, 'SHA256SUMS')
  return {
    dir,
    exitCode: proc.exitCode,
    stderr: proc.stderr.toString(),
    checksums: fs.existsSync(checksumsPath) ? fs.readFileSync(checksumsPath, 'utf8') : null,
  }
}

const sha256 = (file: string): string => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

describe('release-checksums', () => {
  // @covers: github-workflows › Release artifacts publish SHA256 checksums › Legacy tarballs are covered
  test('all eight tarballs yield a manifest entry each, matching their bytes', () => {
    const run = runScript(ALL)
    try {
      expect(run.exitCode).toBe(0)
      expect(run.checksums).not.toBeNull()
      const lines = run.checksums!.split('\n').filter(line => line.length > 0)
      expect(lines).toEqual(ALL.map((name) => `${sha256(path.join(run.dir, name))}  ${name}`))
    } finally {
      fs.rmSync(run.dir, { recursive: true, force: true })
    }
  })

  // @covers: github-workflows › Release artifacts publish SHA256 checksums › Incomplete checksums block publishing
  test('a missing Kawai or legacy tarball fails the run instead of publishing a partial manifest', () => {
    for (const missing of ['kawai-linux-arm64.tar.gz', 'agentboard-darwin-x64.tar.gz']) {
      const run = runScript(ALL.filter((name) => name !== missing))
      try {
        expect(run.exitCode).not.toBe(0)
        expect(run.stderr).toContain(`${missing} is missing`)
        // What was written never claims the missing tarball.
        expect(run.checksums).not.toContain(missing)
        expect(run.checksums!.split('\n').filter(line => line.length > 0)).toHaveLength(ALL.indexOf(missing))
      } finally {
        fs.rmSync(run.dir, { recursive: true, force: true })
      }
    }
  })

  test('an unreadable tarball fails the run', () => {
    const run = runScript(ALL, 'unreadable')
    try {
      expect(run.exitCode).not.toBe(0)
      expect(run.stderr).toContain('could not hash kawai-linux-x64.tar.gz')
    } finally {
      // Restore permissions so rmSync can descend.
      fs.chmodSync(path.join(run.dir, 'kawai-linux-x64.tar.gz'), 0o644)
      fs.rmSync(run.dir, { recursive: true, force: true })
    }
  })

  test.each([[[]], [['dir-only']]])('usage errors fail without touching a directory (%j)', (args: string[]) => {
    const proc = Bun.spawnSync({
      cmd: ['sh', script, ...args],
      cwd: repoRoot,
      env: cleanGitEnv(),
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(proc.exitCode).not.toBe(0)
    expect(proc.stderr.toString()).toContain('usage:')
  })
})
