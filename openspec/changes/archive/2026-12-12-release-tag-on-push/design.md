# Design

## Context

See proposal.md, "Why". `.github/workflows/create-release-tag.yml` on master (since 3d43cc6d, PR #504):

- runs `on: push: branches: [master]` and has no job-level `if`;
- checks out `${{ github.sha }}` with full history and the `RELEASE_PAT` token;
- computes `BASE` from `package.json` and refuses one that is not plain `MAJOR.MINOR.PATCH`;
- computes `BUILD=$(git rev-list --count "$MERGE_SHA")`, with `MERGE_SHA` set to `${{ github.sha }}`;
- skips when the tag already exists, and otherwise pushes an annotated tag `v$BASE-$BUILD`.

Its first run tagged `v1.0.0-4204` on 3d43cc6d, and `release.yml` published all four platform builds from that tag. The workflow already does what the delta spec says. This change brings the spec up to date and adds a guard against regressions.

The one test reading this workflow (`src/server/__tests__/ciCoverageOnPush.test.ts`) checks only the tag job's runner; it asserts no trigger, tagged commit, or build-number property. `ciCoverageOnPush.test.ts` shows the pattern to follow: read the workflow with `Bun.YAML.parse` and declare it with `@reads`; unlike that file, the guard test spawns only `/bin/bash` on the extracted existing-tag block, with a stub `git` and a temp `$GITHUB_OUTPUT`, and no network or real git. The closeout task scopes the new test to `scripts/__tests__/`, beside `ciDocsTests.test.ts`.

## Goals / Non-Goals

**Goals:**
- The main spec matches the workflow that landed.
- A unit test fails if the trigger goes back to `pull_request_target`, the tagged commit stops being `github.sha`, or the build number stops coming from that commit's count.

**Non-Goals:**
- Running the workflow, or its shell script, in a test. The release run on GitHub is the end-to-end proof, and it was observed for v1.0.0-4204.
- Changing the tag format, the `kawai` updater, or `release.yml`.
- Renaming `MERGE_SHA` in the workflow. It still holds the commit being tagged, so renaming it is cosmetic.

## Decisions

**D1: Rename the requirement rather than only editing its text.** Its old name says "PR-numbered", which has been false since cf0f7fed and would mislead anyone searching the spec. The delta uses RENAMED and then MODIFIED under the new name. The scenario "Merged PR is tagged" keeps its name, because archive refuses a MODIFIED block that drops a scenario, and a merged PR is still the usual way commits reach master. Its body now describes the commit-count tag.
*Alternative:* keep the old name and change only the prose. Rejected: the name would keep saying "PR-numbered".

**D2: A structural test of the workflow file, not a simulation.** The test parses the YAML and checks:
- the `on` map has exactly one key, `push`, with `branches: [master]`;
- no job carries an `if` that reads `github.event.pull_request`;
- the checkout step's `ref` is `${{ github.sha }}` and `fetch-depth` is `0`;
- the version step's env maps the tagged commit to `${{ github.sha }}`, and its script counts that variable with `git rev-list --count`;
- the script holds the plain-base check and the existing-tag skip;
- neither the parsed trigger map nor any job or step names `pull_request_target` or reads a `github.event.pull_request` field.

The check for the old trigger works on the parsed YAML, not the raw text: the shipped workflow's header comment names `pull_request_target: closed` to record why the trigger moved, and the closeout contract that lands this change forbids workflow edits, so a raw-text ban would fail on the file as shipped. (The proposal originally planned a plain-text ban plus a task rewording that comment; the closeout corrected both.)

The scenarios "One push lands several commits", "Later push does not change an earlier tag's number", "Release happens without a version bump", "Base version already carries a suffix" and "Workflow re-run does not duplicate a tag" follow from those properties together. The test cites them on the assertion that carries each one.
*Alternative:* extract the version step into a script and run it against a fixture repository. Rejected for now: it moves release logic out of the workflow for a test, and the logic has not changed since October.

## Risks / Trade-offs

- [The structural test passes on a workflow that GitHub still refuses for another reason] → The release run after merge is the end-to-end check. Tasks require naming that run in the result.
- [A future trigger or step that names the old trigger] → The YAML-level check fails it, and the fix is the edit itself: the trigger must not come back. The historical header comment stays as shipped; it is neither a trigger nor a step.

## Migration Plan

Docs and test only. Archive syncs the delta into `openspec/specs/github-workflows/spec.md`. To roll back, revert the commit. The workflow is unaffected either way.

## Implementation contract

Superseded where it differs by the closeout task's contract (r1#5ce0c8d1e823), which lands this change as an archive with the spec sync: it scopes the test to `scripts/__tests__/` and forbids workflow edits (the workflow's header comment keeps its historical mention of the old trigger). The clauses below are corrected to what landed.

### Acceptance
- A1: `scripts/__tests__/releaseTagWorkflow.test.ts` exists, declares `// @reads: .github/workflows/create-release-tag.yml, .github/workflows/release.yml`, spawns only `/bin/bash` on the extracted existing-tag block, with a stub `git` and a temp `$GITHUB_OUTPUT`, and no network or real git, and passes on master's workflow.
- A2: Each scenario of "Every push to master cuts a commit-numbered release tag", and "Tag creation runs on hosted runners", has a `// @covers: github-workflows › <requirement> › <scenario>` annotation directly above a test that asserts it.
- A3: Each of these edits makes at least one test in the file fail, recorded per edit: the trigger set to `pull_request_target: {types: [closed], branches: [master]}`; the checkout `ref` set to `${{ github.event.pull_request.merge_commit_sha }}`; `rev-list --count` applied to `HEAD` of a re-fetched master instead of the tagged commit; the plain-base check removed.
- A4: The workflow is untouched: `git diff` shows no `.github/workflows/` path, and the trigger check works on the parsed YAML so the shipped header comment does not trip it.
- A5: `openspec validate release-tag-on-push --strict` passes before the archive move, and `openspec validate --specs --strict` passes at the result head.

### Invariants
- I1: The workflow is untouched; on the test side, only requirements about release tagging change in the main `github-workflows` spec.
- I2: The test reads only the workflow file and never contacts GitHub or the network.

### Scope
- `openspec/changes/release-tag-on-push/**` (archived as `2026-12-12-release-tag-on-push`)
- `scripts/__tests__/releaseTagWorkflow.test.ts`
- `openspec/specs/github-workflows/spec.md`, at archive time

### Verification
- V1: The clean committed head passes `bun run check`.
- V2: The result lists the A3 mutants with the failing test title for each, run on a disposable copy and never committed.
- V3: The result names the GitHub run of "Create Release Tag" for v1.0.0-4204 (push event, success) as the end-to-end evidence.

### Excluded
- X1: Edits to `release.yml`, `ci.yml`, the `kawai` updater script, or the tag format.
- X2: The `rename-agentboard-to-kawai` change's `github-workflows` requirements (the change has since archived; its requirements are untouched here).
