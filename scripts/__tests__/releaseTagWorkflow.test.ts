// releaseTagWorkflow.test.ts - The release-tag workflow (release-tag-on-push):
// create-release-tag.yml runs on push to master and tags the pushed commit
// v<base>-<build>, where <base> is package.json's plain MAJOR.MINOR.PATCH
// version and <build> is the count of commits reachable from that commit, so
// tags sort in merge order. The workflow never triggers on pull_request_target
// (the trigger map is checked as parsed YAML: the header comment names the old
// trigger for history), refuses a base that already carries a suffix, skips a
// tag that already exists, and runs its tag job on ubuntu-latest. release.yml
// must keep accepting the produced tag on push. Reads both workflow files as
// YAML; runs the existing-tag block with bash through Bun.spawn against a
// stub `git` and a temp $GITHUB_OUTPUT file.
// @reads: .github/workflows/create-release-tag.yml, .github/workflows/release.yml
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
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

const releaseText = fs.readFileSync(
  path.join(repoRoot, '.github/workflows/release.yml'),
  'utf8',
)
const releaseDoc = Bun.YAML.parse(releaseText) as Record<string, unknown>

function releaseTagFilters(): string[] {
  const on = releaseDoc.on as { push?: { tags?: string[] | string } } | undefined
  const tags = on?.push?.tags
  if (typeof tags === 'string') return [tags]
  if (!Array.isArray(tags) || tags.length === 0) {
    throw new Error('release.yml does not declare on.push.tags')
  }
  return tags
}

// Whether a tag matches a release.yml push tag filter: each filter is a glob
// where '*' matches any run of characters.
function tagFilterMatches(tag: string): boolean {
  return releaseTagFilters().some((pattern) => {
    const regex = pattern
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')
    return new RegExp(`^${regex}$`).test(tag)
  })
}

// Invariant: release.yml fires on every tag shape the workflow produces,
// v<MAJOR.MINOR.PATCH>-<count>. Its push trigger is pinned exactly to
// { tags: ['v*'] } — deep equality rules out '!' exclusions, tags-ignore and
// added filters, none of which semantic matching can cover completely — and
// the produced shapes all match while the unprefixed one does not.
function assertReleaseAcceptsProducedTags(): void {
  const push = (releaseDoc.on as { push?: unknown } | undefined)?.push
  expect(push).toEqual({ tags: ['v*'] })
  for (const tag of ['v1.0.0-1', 'v1.0.0-4204', 'v2.10.3-99999']) {
    expect(tagFilterMatches(tag), tag).toBe(true)
  }
  expect(tagFilterMatches('1.0.0-4204')).toBe(false)
}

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
    // The pushed tag (v<base>-<build>) is what release.yml fires on.
    assertReleaseAcceptsProducedTags()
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
    // Without a version bump the push still receives its tag and still fires
    // release.yml (its full four-platform release).
    assertReleaseAcceptsProducedTags()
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
  test('a re-run skips tag creation when the tag already exists, and the tag step only runs then', async () => {
    const script = stepNamed('Resolve version and tag').run as string
    // Invariant: for each tag state, running the existing-tag block writes
    // exactly one should_tag line, with the right value, to the file named by
    // $GITHUB_OUTPUT. Output on stdout does not count, so the oracle reads the
    // file, not the streams.
    const block = script.match(/if git rev-parse "\$TAG_NAME"[\s\S]*?\n\s*fi/)
    if (!block) throw new Error('existing-tag check not found in the version script')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-tag-block-'))
    try {
      const stubDir = path.join(dir, 'bin')
      fs.mkdirSync(stubDir)
      const stub = path.join(stubDir, 'git')
      fs.writeFileSync(stub, '#!/usr/bin/env bash\nexit "$GIT_STUB_EXIT"\n')
      fs.chmodSync(stub, 0o755)
      const runBlock = async (tagExists: boolean): Promise<string[]> => {
        const outputFile = path.join(dir, tagExists ? 'output-exists.txt' : 'output-missing.txt')
        const proc = Bun.spawn({
          cmd: ['/bin/bash', '-c', block[0]],
          env: {
            PATH: `${stubDir}:${process.env.PATH ?? ''}`,
            TAG_NAME: 'v1.0.0-4204',
            GITHUB_OUTPUT: outputFile,
            GIT_STUB_EXIT: tagExists ? '0' : '1',
          },
          stdout: 'pipe',
          stderr: 'pipe',
        })
        await new Response(proc.stdout).text()
        await new Response(proc.stderr).text()
        expect(await proc.exited, 'existing-tag block exit').toBe(0)
        return fs.readFileSync(outputFile, 'utf8').split('\n').filter((line) => line !== '')
      }
      expect(await runBlock(true)).toEqual(['should_tag=false'])
      expect(await runBlock(false)).toEqual(['should_tag=true'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
    expect(stepNamed('Create and push tag').if).toBe(TAG_CONDITION)
  })
})
