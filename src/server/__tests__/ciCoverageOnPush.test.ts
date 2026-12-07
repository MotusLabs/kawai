// ciCoverageOnPush.test.ts - The CI workflow (check-dedup 4.1,
// ci-push-coverage-only) runs the quality gates and e2e on pull requests
// only, with the unit suite once and no coverage pass; a push to master runs
// only the coverage job, whose upload survives a failed pass and expires after
// 7 days. The release build's platform artifacts expire after 1 day, and the
// runner probe targets local-k8s. The release and tag jobs run on hosted
// runners, and one release job builds the frontend once and cross-compiles
// all four platforms. Reads the workflow files as YAML; spawns nothing.
// @reads: .github/workflows/ci.yml, .github/workflows/release.yml, .github/workflows/local-runner-test.yml, .github/workflows/create-release-tag.yml
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dir, '../../..')

type Step = Record<string, unknown>
type Job = { if?: string; 'runs-on'?: string; steps: Step[] }

function workflowJobs(file: string): Record<string, Job> {
  const text = fs.readFileSync(path.join(repoRoot, file), 'utf8')
  const doc = Bun.YAML.parse(text) as Record<string, unknown>
  return doc.jobs as Record<string, Job>
}

const PR_ONLY = "github.event_name == 'pull_request'"
const PUSH_ONLY = "github.event_name == 'push'"

function stepNamed(job: Job, name: string): Step {
  const step = job.steps.find((candidate) => candidate.name === name)
  expect(step).toBeDefined()
  return step!
}

function stepsRunning(jobs: Record<string, Job>, command: string): Array<{ job: string; step: Step }> {
  return Object.entries(jobs).flatMap(([job, { steps }]) =>
    steps.filter((step) => typeof step.run === 'string' && step.run.includes(command)).map((step) => ({ job, step })),
  )
}

describe('CI on pull requests', () => {
  // @covers: github-workflows › Pull-request CI runs the unit suite once › Pull request
  test('the quality-gates job runs on pull requests only, with the unit suite once and no coverage pass', () => {
    const jobs = workflowJobs('.github/workflows/ci.yml')
    expect(jobs.ci.if).toBe(PR_ONLY)
    const suite = stepsRunning(jobs, 'bun run test:ci')
    expect(suite).toHaveLength(1)
    expect(suite[0].job).toBe('ci')
    expect(suite[0].step).not.toHaveProperty('if')
    expect(stepsRunning({ ci: jobs.ci }, 'test:coverage')).toEqual([])
  })

  test('the e2e job runs on pull requests only', () => {
    const condition = workflowJobs('.github/workflows/ci.yml').e2e.if ?? ''
    expect(condition).toContain(PR_ONLY)
    expect(condition).toContain("needs.changes.outputs.docs_only != 'true'")
  })
})

describe('CI on pushes', () => {
  // @covers: github-workflows › Pull-request CI runs the unit suite once › Push to master
  test('only the coverage job runs on a push', () => {
    const jobs = workflowJobs('.github/workflows/ci.yml')
    const pushJobs = Object.entries(jobs).filter(([, job]) => !(job.if ?? '').includes(PR_ONLY))
    expect(pushJobs.map(([name]) => name)).toEqual(['coverage'])
    expect(jobs.coverage.if).toBe(PUSH_ONLY)
    expect(stepNamed(jobs.coverage, 'Test (coverage)').run).toBe('bun run test:coverage')
    expect(stepsRunning({ coverage: jobs.coverage }, 'test:ci')).toEqual([])
  })

  // @covers: github-workflows › Pull-request CI runs the unit suite once › Coverage upload on a failed pass
  test('the coverage upload survives a failed pass and expires after 7 days', () => {
    const job = workflowJobs('.github/workflows/ci.yml').coverage
    const upload = stepNamed(job, 'Upload coverage artifact')
    expect(upload.if).toBe('always()')
    expect((upload.with as Record<string, unknown>)['retention-days']).toBe(7)
    const names = job.steps.map((step) => step.name)
    expect(names.indexOf('Upload coverage artifact')).toBeGreaterThan(names.indexOf('Test (coverage)'))
  })
})

describe('artifact retention and runners', () => {
  // @covers: github-workflows › Release binaries cross-compile from a single Linux job › Platform artifacts expire after a day
  test('each release platform upload expires after one day', () => {
    const uploads = workflowJobs('.github/workflows/release.yml').build.steps.filter((step) =>
      String(step.uses ?? '').startsWith('actions/upload-artifact@'),
    )
    expect(uploads.map((step) => (step.with as Record<string, unknown>).name).sort()).toEqual([
      'agentboard-darwin-arm64',
      'agentboard-darwin-x64',
      'agentboard-linux-arm64',
      'agentboard-linux-x64',
    ])
    for (const step of uploads) expect((step.with as Record<string, unknown>)['retention-days']).toBe(1)
  })

  // @covers: github-workflows › All jobs run on GitHub-hosted runners › CI runs on hosted runners
  test('every CI job runs on a GitHub-hosted runner', () => {
    for (const [name, job] of Object.entries(workflowJobs('.github/workflows/ci.yml'))) {
      expect(String(job['runs-on']), name).toMatch(/^ubuntu-/)
    }
  })

  // @covers: github-workflows › All jobs run on GitHub-hosted runners › Runner probe targets the local pool
  test('the runner probe requests local-k8s', () => {
    expect(workflowJobs('.github/workflows/local-runner-test.yml').test['runs-on']).toBe('local-k8s')
  })

  // @covers: github-workflows › All jobs run on GitHub-hosted runners › Release runs on hosted runners
  test('the release build and publish jobs run on ubuntu-latest', () => {
    const jobs = workflowJobs('.github/workflows/release.yml')
    expect(Object.keys(jobs).sort()).toEqual(['build', 'release'])
    for (const [name, job] of Object.entries(jobs)) expect(job['runs-on'], name).toBe('ubuntu-latest')
  })

  // @covers: github-workflows › All jobs run on GitHub-hosted runners › Tag creation runs on hosted runners
  test('the tag job runs on ubuntu-latest', () => {
    const jobs = workflowJobs('.github/workflows/create-release-tag.yml')
    expect(Object.keys(jobs)).toEqual(['create-tag'])
    expect(jobs['create-tag']['runs-on']).toBe('ubuntu-latest')
  })
})

describe('release build', () => {
  const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']

  // @covers: github-workflows › Release binaries cross-compile from a single Linux job › All four platforms build on one runner
  test('one Linux job cross-compiles and packages all four platforms', () => {
    const build = workflowJobs('.github/workflows/release.yml').build as Job & { strategy?: unknown }
    expect(build['runs-on']).toBe('ubuntu-latest')
    expect(build.strategy).toBeUndefined()
    const compile = stepNamed(build, 'Build and package all platform binaries').run as string
    expect(compile).toContain('--compile --target "$target"')
    for (const platform of PLATFORMS) expect(compile).toContain(`bun-${platform}`)
    expect(compile).toContain('mv "$artifact" "package/$artifact/bin/agentboard"')
    expect(compile).toContain('cp -r dist/client "package/$artifact/dist/client"')
    for (const platform of PLATFORMS) {
      const upload = stepNamed(build, `Upload agentboard-${platform}`).with as Record<string, unknown>
      expect(upload.name).toBe(`agentboard-${platform}`)
      expect(upload.path).toBe(`package/agentboard-${platform}/`)
    }
  })

  // @covers: github-workflows › Release binaries cross-compile from a single Linux job › Frontend is built once
  test('the frontend is built once, before the platform loop reuses it', () => {
    const build = workflowJobs('.github/workflows/release.yml').build
    const frontendSteps = stepsRunning({ build }, 'bun run build')
    expect(frontendSteps).toHaveLength(1)
    const names = build.steps.map((step) => step.name)
    expect(names.indexOf('Build frontend')).toBeGreaterThanOrEqual(0)
    expect(names.indexOf('Build frontend')).toBeLessThan(names.indexOf('Build and package all platform binaries'))
    const compile = stepNamed(build, 'Build and package all platform binaries').run as string
    expect(compile).not.toContain('vite build')
    expect(compile).not.toContain('bun run build')
  })
})
