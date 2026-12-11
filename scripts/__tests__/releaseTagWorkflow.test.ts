// releaseTagWorkflow.test.ts - The release-tag workflow (release-tag-on-push):
// create-release-tag.yml runs on push to master and tags the pushed commit
// v<base>-<build>, where <base> is package.json's plain MAJOR.MINOR.PATCH
// version and <build> is the count of commits reachable from that commit, so
// tags sort in merge order. The workflow never triggers on pull_request_target
// (the trigger map is checked as parsed YAML: the header comment names the old
// trigger for history), refuses a base that already carries a suffix, skips a
// tag that already exists, and runs its tag job on ubuntu-latest. Reads the
// workflow file as YAML; spawns nothing.
// @reads: .github/workflows/create-release-tag.yml
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dir, '../..')
const workflowText = fs.readFileSync(
  path.join(repoRoot, '.github/workflows/create-release-tag.yml'),
  'utf8',
)
const doc = Bun.YAML.parse(workflowText) as Record<string, unknown>
const jobs = doc.jobs as Record<string, Job>

type Step = Record<string, unknown>
type Job = { if?: string; steps: Step[] }

function tagJob(): Job {
  const job = jobs['create-tag']
  if (job === undefined) throw new Error('create-release-tag.yml has no create-tag job')
  return job
}

function stepNamed(name: string): Step {
  const step = tagJob().steps.find((candidate) => candidate.name === name)
  if (step === undefined) throw new Error(`no step named "${name}" in the create-tag job`)
  return step
}

const TAG_CONDITION = "steps.check_version.outputs.should_tag == 'true'"

describe('release-tag workflow trigger', () => {
  // @covers: github-workflows › Every push to master cuts a commit-numbered release tag › Pull-request trigger is not used
  test('the trigger map names only push on master, with no pull_request_target and no github.event.pull_request', () => {
    const trigger = doc.on as Record<string, unknown> | undefined
    expect(trigger).toBeDefined()
    expect(Object.keys(trigger!)).toEqual(['push'])
    expect(trigger!.push).toEqual({ branches: ['master'] })
    // Parsed YAML only: the header comment's historical mention of the old
    // trigger is neither a trigger nor a step.
    const parsed = JSON.stringify({ trigger, jobs })
    expect(parsed).not.toContain('pull_request_target')
    expect(parsed).not.toContain('github.event.pull_request')
    for (const [name, job] of Object.entries(jobs)) {
      expect(job.if, name).toBeUndefined()
    }
  })

  // @covers: github-workflows › Every push to master cuts a commit-numbered release tag › Merged PR is tagged
  test('a merged PR is tagged v<base>-<count of the merge commit>, and the pushed v* tag is what release.yml fires on', () => {
    const version = stepNamed('Resolve version and tag')
    expect(version.env).toEqual({ MERGE_SHA: '${{ github.sha }}' })
    const script = version.run as string
    expect(script).toContain(`BASE=$(node -p "require('./package.json').version")`)
    expect(script).toContain('BUILD=$(git rev-list --count "$MERGE_SHA")')
    expect(script).toContain('VERSION="$BASE-$BUILD"')
    expect(script).toContain('TAG_NAME="v$VERSION"')
    const tag = stepNamed('Create and push tag')
    expect(tag.run as string).toContain('git tag -a "$TAG_NAME"')
    expect(tag.run as string).toContain('git push origin "$TAG_NAME"')
  })

  // @covers: github-workflows › Every push to master cuts a commit-numbered release tag › One push lands several commits
  test('one push landing several commits tags the pushed head: github.sha is that head, and the count is of it', () => {
    const checkout = stepNamed('Checkout pushed commit')
    expect((checkout.with as Record<string, unknown>).ref).toBe('${{ github.sha }}')
    expect(stepNamed('Resolve version and tag').env).toEqual({ MERGE_SHA: '${{ github.sha }}' })
  })
})

describe('release-tag workflow build number', () => {
  // @covers: github-workflows › Every push to master cuts a commit-numbered release tag › Later push does not change an earlier tag's number
  test('the job counts the commit it pinned, with full history, and never re-fetches a newer master', () => {
    const checkout = stepNamed('Checkout pushed commit')
    const with_ = checkout.with as Record<string, unknown>
    expect(with_.ref).toBe('${{ github.sha }}')
    expect(with_['fetch-depth']).toBe(0)
    const script = stepNamed('Resolve version and tag').run as string
    expect(script).toContain('BUILD=$(git rev-list --count "$MERGE_SHA")')
    expect(script).not.toContain('git fetch')
  })

  // @covers: github-workflows › Every push to master cuts a commit-numbered release tag › Release happens without a version bump
  test('no step requires package.json to have changed: the only condition is the tag itself', () => {
    const conditions = tagJob().steps.filter((step) => typeof step.if === 'string')
    expect(conditions).toHaveLength(1)
    expect(conditions[0]!.if).toBe(TAG_CONDITION)
    expect(stepNamed('Create and push tag').if).toBe(TAG_CONDITION)
    expect(workflowText).not.toContain('git diff')
  })

  // @covers: github-workflows › Every push to master cuts a commit-numbered release tag › Base version already carries a suffix
  test('a base that already carries a suffix is refused with an error naming the version', () => {
    const script = stepNamed('Resolve version and tag').run as string
    expect(script).toContain('^[0-9]+\\.[0-9]+\\.[0-9]+$')
    expect(script).toContain('::error::')
    expect(script).toContain('is not a plain MAJOR.MINOR.PATCH base')
    expect(script).toContain('exit 1')
  })

  // @covers: github-workflows › Every push to master cuts a commit-numbered release tag › Workflow re-run does not duplicate a tag
  test('a re-run skips tag creation when the tag already exists, and the tag step only runs then', () => {
    const script = stepNamed('Resolve version and tag').run as string
    expect(script).toContain('if git rev-parse "$TAG_NAME"')
    expect(script).toContain('should_tag=false')
    expect(script).toContain('should_tag=true')
    expect(stepNamed('Create and push tag').if).toBe(TAG_CONDITION)
  })
})
