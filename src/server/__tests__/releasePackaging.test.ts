// @reads: .github/workflows/release.yml, .github/actions/setup-bun, scripts/release-package.sh, scripts/release-checksums.sh
// releasePackaging.test.ts - the release's packaging during the rename
// transition (rename-agentboard-to-kawai Decision 4, table U rows U6 and U13,
// task 5.6). The build job compiles each platform once into a `kawai-<platform>`
// artifact holding `bin/kawai` and `dist/client`; the publish job's
// `scripts/release-package.sh` writes `kawai-<platform>.tar.gz` and derives
// `agentboard-<platform>.tar.gz` from the same artifact, so both carry the
// same bytes; `scripts/release-checksums.sh` then covers all eight tarballs.
// Nothing here tags, uploads, or publishes.
import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanGitEnv } from '../git/gitCommand'

const repoRoot = path.resolve(import.meta.dir, '../../..')
const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'] as const
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function sh(cmd: string[], cwd = repoRoot): { exitCode: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync({ cmd, cwd, env: cleanGitEnv(), stdout: 'pipe', stderr: 'pipe' })
  return { exitCode: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() }
}

/** The build job's four artifacts, each with a distinct binary and a two-file client bundle. */
function makeArtifacts(skip: string | null = null): string {
  const artifacts = tempDir('kawai-release-artifacts-')
  for (const platform of PLATFORMS) {
    if (platform === skip) continue
    const root = path.join(artifacts, `kawai-${platform}`)
    fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
    fs.mkdirSync(path.join(root, 'dist', 'client', 'assets'), { recursive: true })
    fs.writeFileSync(path.join(root, 'bin', 'kawai'), `binary for ${platform}\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(root, 'dist', 'client', 'index.html'), '<html>client</html>')
    fs.writeFileSync(path.join(root, 'dist', 'client', 'assets', 'app.js'), 'console.log(1)')
  }
  return artifacts
}

/** Every file under `base` as relative path → content hash, plus each binary's mode. */
function tree(base: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const entry of fs.readdirSync(base, { recursive: true })) {
    const full = path.join(base, String(entry))
    const stat = fs.statSync(full)
    if (!stat.isFile()) continue
    out[String(entry)] = `${createHash('sha256').update(fs.readFileSync(full)).digest('hex')} ${(stat.mode & 0o777).toString(8)}`
  }
  return out
}

function extract(tarball: string): string {
  const into = tempDir('kawai-release-extract-')
  expect(sh(['tar', '-xzf', tarball, '-C', into]).exitCode).toBe(0)
  return into
}

describe('release.yml packaging (U6)', () => {
  const workflow = Bun.YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/release.yml'), 'utf8')) as {
    jobs: Record<string, { steps: Array<{ name?: string; run?: string; uses?: string; with?: Record<string, string> }> }>
  }
  const build = workflow.jobs.build!.steps
  const release = workflow.jobs.release!.steps
  const runs = (steps: typeof build) => steps.map((step) => step.run ?? '').join('\n')

  // @covers: github-workflows › Release binaries cross-compile from a single Linux job › All four platforms build on one runner
  test('the build job compiles each platform once into a kawai-<platform> artifact with bin/kawai', () => {
    const script = runs(build)
    expect(script.match(/--compile/g)).toHaveLength(1)
    expect(script).toContain('for target in bun-darwin-arm64 bun-darwin-x64 bun-linux-x64 bun-linux-arm64; do')
    expect(script).toContain('artifact="kawai-${target#bun-}"')
    expect(script).toContain('mv "$artifact" "package/$artifact/bin/kawai"')
    const uploads = build.filter((step) => step.uses?.startsWith('actions/upload-artifact@'))
    expect(uploads.map((step) => [step.with?.name, step.with?.path])).toEqual(
      PLATFORMS.map((platform) => [`kawai-${platform}`, `package/kawai-${platform}/`]),
    )
    expect(script).toContain('./kawai >"$log"')
  })

  // @covers: github-workflows › Release binaries cross-compile from a single Linux job › Frontend is built once
  test('the frontend is built once and copied into every artifact', () => {
    expect(build.filter((step) => step.run?.trim() === 'bun run build')).toHaveLength(1)
    expect(runs(build)).toContain('cp -r dist/client "package/$artifact/dist/client"')
  })

  test('the publish job packages from the artifacts, compiles nothing, and attaches both names', () => {
    const script = runs(release)
    expect(script).toContain('scripts/release-package.sh artifacts release-binaries')
    expect(script).toContain('scripts/release-checksums.sh release-binaries kawai agentboard')
    expect(script).not.toContain('bun build')
    expect(script).not.toContain('--compile')
    const publish = release.find((step) => step.uses?.startsWith('softprops/action-gh-release@'))
    expect(publish?.with?.files?.trim().split('\n').map((line) => line.trim())).toEqual([
      'release-binaries/kawai-*',
      'release-binaries/agentboard-*.tar.gz',
      'release-binaries/SHA256SUMS',
    ])
  })

  test('the release body starts with the upgrade note from release.ts, ahead of the generated changelog', () => {
    const names = release.map((step) => step.name ?? step.uses ?? '')
    const note = release.find((step) => step.name === 'Write the release notes header')
    expect(note?.run?.trim()).toBe('bun scripts/release.ts upgrade-note "v${{ steps.version.outputs.version }}" > release-notes.md')
    expect(names.indexOf('./.github/actions/setup-bun')).toBeLessThan(names.indexOf('Write the release notes header'))
    expect(names.indexOf('Get version from tag')).toBeLessThan(names.indexOf('Write the release notes header'))
    const publish = release.find((step) => step.uses?.startsWith('softprops/action-gh-release@'))
    expect(names.indexOf('Write the release notes header')).toBeLessThan(release.indexOf(publish!))
    expect(publish?.with?.body_path).toBe('release-notes.md')
    expect(String(publish?.with?.generate_release_notes)).toBe('true')
  })
})

describe('scripts/release-package.sh', () => {
  // @covers: github-workflows › Releases publish legacy-named tarballs during the transition › Legacy updater finds its tarball
  // @covers: github-workflows › Releases publish legacy-named tarballs during the transition › Legacy and Kawai tarballs carry the same build
  test('both tarballs carry the same build for every platform', () => {
    const artifacts = makeArtifacts()
    const out = tempDir('kawai-release-out-')
    const run = sh(['sh', 'scripts/release-package.sh', artifacts, out])
    expect(run.exitCode).toBe(0)
    expect(fs.readdirSync(out).sort()).toEqual(
      PLATFORMS.flatMap((p) => [`agentboard-${p}.tar.gz`, `kawai-${p}`, `kawai-${p}.tar.gz`]).sort(),
    )
    for (const platform of PLATFORMS) {
      const kawai = tree(extract(path.join(out, `kawai-${platform}.tar.gz`)))
      const legacy = tree(extract(path.join(out, `agentboard-${platform}.tar.gz`)))
      expect(Object.keys(legacy).sort()).toEqual(['bin/agentboard', 'dist/client/assets/app.js', 'dist/client/index.html'])
      expect(Object.keys(kawai).sort()).toEqual(['bin/kawai', 'dist/client/assets/app.js', 'dist/client/index.html'])
      // Byte-identical binaries (mode included) and client trees, built from this platform's artifact.
      expect(legacy['bin/agentboard']).toBe(kawai['bin/kawai']!)
      expect(kawai['bin/kawai']).toBe(tree(path.join(artifacts, `kawai-${platform}`))['bin/kawai']!)
      expect(kawai['bin/kawai']!.endsWith(' 755')).toBe(true)
      for (const file of ['dist/client/index.html', 'dist/client/assets/app.js']) expect(legacy[file]).toBe(kawai[file]!)
      expect(fs.readFileSync(path.join(out, `kawai-${platform}`), 'utf8')).toBe(`binary for ${platform}\n`)
    }
  })

  test('a missing artifact fails the packaging', () => {
    const run = sh(['sh', 'scripts/release-package.sh', makeArtifacts('linux-arm64'), tempDir('kawai-release-out-')])
    expect(run.exitCode).not.toBe(0)
    expect(run.stderr).toContain('kawai-linux-arm64 must hold bin/kawai and dist/client')
  })

  // @covers: github-workflows › Release artifacts publish SHA256 checksums › Checksums accompany the release
  // @covers: github-workflows › Release artifacts publish SHA256 checksums › Legacy tarballs are covered
  test('U13: the packaged release checksums to eight entries matching each tarball', () => {
    const out = tempDir('kawai-release-out-')
    expect(sh(['sh', 'scripts/release-package.sh', makeArtifacts(), out]).exitCode).toBe(0)
    const run = sh(['sh', 'scripts/release-checksums.sh', out, 'kawai', 'agentboard'])
    expect(run.exitCode).toBe(0)
    const lines = fs.readFileSync(path.join(out, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean)
    const expected = ['kawai', 'agentboard'].flatMap((base) => PLATFORMS.map((platform) => {
      const name = `${base}-${platform}.tar.gz`
      return `${createHash('sha256').update(fs.readFileSync(path.join(out, name))).digest('hex')}  ${name}`
    }))
    expect(lines).toEqual(expected)
  })
})
