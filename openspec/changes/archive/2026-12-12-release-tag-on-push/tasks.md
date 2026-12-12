# Tasks

Corrected at closeout (2026-12-12): the closeout contract (r1#5ce0c8d1e823) scopes tests to `scripts/__tests__/` and forbids workflow edits, so 1.1's test path moved, its trigger check works on the parsed YAML, and the old 1.2 (reword the workflow's header comment) is replaced by the no-edit decision. The proposal's D2 and risk note were corrected the same way.

## 1. Workflow guard test

- [x] 1.1 Add `scripts/__tests__/releaseTagWorkflow.test.ts`: a header comment, `// @reads: .github/workflows/create-release-tag.yml`, YAML parsed with `Bun.YAML.parse`; spawns only `/bin/bash` on the extracted existing-tag block, with a stub `git` and a temp `$GITHUB_OUTPUT`, and no network or real git. Assert the D2 properties: the trigger map names only `push` with `branches: [master]`; no job `if`; the checkout `ref` is `${{ github.sha }}` with `fetch-depth: 0`; the version step maps the tagged commit to `${{ github.sha }}` and runs `git rev-list --count` on it; the plain-base refusal and the existing-tag skip are in the script; neither the parsed trigger map nor any job or step names `pull_request_target` or reads a `github.event.pull_request` field (the shipped header comment keeps its historical mention). Verify: A1; it must kill the A3 mutants (trigger, checkout ref, count source, base check).
- [x] 1.2 Keep the workflow untouched: its header comment's historical mention of `pull_request_target: closed` stays, and the trigger guard works on the parsed YAML instead of the raw text. Verify: A4, I1 (the closeout's `git diff --stat origin/master..HEAD` lists no `.github/workflows/` path); the 1.1 trigger assertions pass on the workflow as shipped.
- [x] 1.3 Put `// @covers: github-workflows › Every push to master cuts a commit-numbered release tag › <scenario>` above the asserting test for each of its seven scenarios, and `// @covers: github-workflows › All jobs run on GitHub-hosted runners › Tag creation runs on hosted runners` above a test that checks `runs-on: ubuntu-latest` for the tag job. Verify: A2; `scripts/__tests__/specCoverageGuard.test.ts` passes.

## 2. Verification

- [x] 2.1 On a disposable copy, apply each A3 mutant to the workflow alone and run only the new test file. Record the failing test title per mutant, then discard the copy. Verify: A3, V2.
- [x] 2.2 Run `openspec validate release-tag-on-push --strict` before the archive move, `openspec validate --specs --strict` at the result head, and `bun run check` on the clean committed head. Verify: A5, V1.
- [x] 2.3 Cite the "Create Release Tag" push run that produced v1.0.0-4204 on 3d43cc6d in the result. Verify: V3.

## Archive

- [x] Archive this change as `openspec/changes/archive/2026-12-12-release-tag-on-push`, syncing the RENAMED and MODIFIED blocks into `openspec/specs/github-workflows/spec.md`. The coverage guard then requires the 1.3 annotations, which this change adds.

## Landed evidence

Closeout 2026-12-12 (task task-9121c9cf-74fd-4698-bf33-4d22019c8e97, contract r1#5ce0c8d1e823): the corrected delta's RENAMED and MODIFIED blocks are synced into `openspec/specs/github-workflows/spec.md`, and this change is archived as `2026-12-12-release-tag-on-push`.

- 1.1: `scripts/__tests__/releaseTagWorkflow.test.ts` (seven scenarios of the renamed requirement, one test each).
- 1.2: no workflow path in the result diff; trigger assertions run on the parsed YAML.
- 1.3: the seven annotations in `scripts/__tests__/releaseTagWorkflow.test.ts`; "Tag creation runs on hosted runners" is annotated on `src/server/__tests__/ciCoverageOnPush.test.ts`'s tag-job runner test, as before.
- 2.1: the four A3 mutants, run on a disposable copy; failing titles recorded in the result.
- 2.2: `openspec validate release-tag-on-push --strict` passed before the move; `openspec validate --specs --strict` and `bun run check` pass at the result head.
- 2.3: tag `v1.0.0-4204` exists and points at 3d43cc6d, the merge of PR #504 — the workflow's first `push`-triggered run; `release.yml` published the four platform builds from it.
