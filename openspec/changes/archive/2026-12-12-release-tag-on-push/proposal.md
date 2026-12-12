# Proposal

## Why

The `github-workflows` spec no longer describes how release tags are cut. It says `create-release-tag.yml` runs when a pull request merges and tags `v<base>-<PR number>`. That was already wrong after cf0f7fed (2026-10-12), which switched the build number to the merge commit's count on master. Since PR #504 (3d43cc6d, 2026-12-06), the workflow also runs on `push` to master, because GitHub stopped starting `pull_request_target` on public repositories without an Actions policy. Every tag run from 2026-12-03 to 2026-12-06 ended in `startup_failure`, and no release was cut after v1.0.0-4051. The spec should record the behavior that works, so a later edit does not bring the old trigger back.

Nothing tests the workflow either. The failure went unnoticed for three days and sixteen merges. A unit test that reads the workflow file would have flagged a return to `pull_request_target` before merge.

## What Changes

- Rename and rewrite the requirement "Every merge into master cuts a PR-numbered release tag" as "Every push to master cuts a commit-numbered release tag". It runs on `push` to `master`, tags the pushed commit (`github.sha`) as `v<base>-<commit count of that commit>`, and MUST NOT use `pull_request_target`. One push that lands several commits produces one tag, for its head.
- Change the scenario "Tag creation runs on hosted runners" so that a push to master triggers the workflow, not a merged PR.
- Add a unit test that reads `.github/workflows/create-release-tag.yml` as YAML and checks the trigger, the commit it tags, and the build-number form. It carries `@covers` annotations for the changed scenarios.
- The workflow itself already matches. It landed in #504, so no workflow edit is planned — none at proposal time, and none permitted by the closeout contract that lands this change.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `github-workflows`: the release-tag requirement (trigger, tagged commit, build-number source, the ban on `pull_request_target`) and the tag-creation scenario of "All jobs run on GitHub-hosted runners".

## Impact

- `openspec/specs/github-workflows/spec.md`, at archive time.
- A new test file `scripts/__tests__/releaseTagWorkflow.test.ts` (the closeout contract scopes tests to `scripts/__tests__/`, beside `ciDocsTests.test.ts`). It reads both workflow files and spawns only `/bin/bash` on the extracted existing-tag block, with a stub `git` and a temp `$GITHUB_OUTPUT`, and no network or real git.
- No change to `.github/workflows/`, `release.yml`, the `kawai` updater, or the tag format users see. Tags stay `v1.0.0-<count>`, in merge order.
- The `rename-agentboard-to-kawai` change also modified `github-workflows`, but only its build-artifact and checksum requirements; it has since archived. The two changes touch different requirements.
