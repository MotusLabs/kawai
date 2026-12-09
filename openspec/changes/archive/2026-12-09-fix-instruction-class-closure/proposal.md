# Proposal

## Why

Fix rounds close the cited counterexample and leave the invariant open. In a sample of 36 failed reviews across 25 tasks (2026-12-01 to 2026-12-08), 20 of 81 failing findings were repeats, and at least 12 of those re-failed the same contract clause with a new counterexample. The relay redaction invariant failed five consecutive rounds: suffix overlap, chunk boundary, UTF-8 replacement character, then a backslash in serialized JSON. Over the same week agents recorded 474 hours in fix stages against 89 in execution, and fix iterations per task rose from 1.35 to 1.85.

The rule against this already exists in prose. The dev group files say to test the defect class across variants, and `docs/agent-collaboration.md` has "Correct the invariant, then check that it holds". But Kawai's own fix instruction, the last text a dev reads before fixing, says "Fix only the listed ids with minimal changes", and the dev group files repeat it. The sentence was written to stop scope creep. It reads as an instruction to patch the cited case.

## What Changes

- The fix instruction keeps its scope limit (only the listed blocking ids) and drops "with minimal changes" from the sentences it generates. Findings and other rendered text keep their existing rendering — the base's truncation included — so reviewer evidence may quote the dropped words within it. In their place the generated sentences ask, for each listed finding, that the fix states the violated invariant and commits a reproducer as a test — the finding's reproduction when it carries one, otherwise a reproducer the writer derives from its evidence — together with variants and boundaries of the same class, as one table or property test where that fits.
- The instruction keeps the dispute route unchanged: a finding the dev can refute is disputed, not fixed.
- The dev group files are user-level configuration (`~/.kawai/groups/`), outside the repository, so their "minimally" line is an owner follow-up and not part of this change. The handoff text reaches every dev regardless.
- No new result field, gate, or refusal. A structured closure entry per finding was considered and left out: submit-time paperwork errors already cost three unreviewed result rounds in the sampled week.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `plan-execution`: a new requirement beside "A failed round returns the change for fixes" states what the fix handoff asks of the dev: the listed ids bound the scope, and each finding is to be closed as a class (invariant named, a reproducer committed — the finding's when attached, else one derived from its evidence — with variants), not as a single case.

## Impact

- `src/server/plans/execution/instructions.ts` (`fixInstruction`) and its tests.
- `docs/agent-collaboration.md` and `docs/architecture/plan-execution.md`, only if their wording needs aligning.
- Outside the repository (follow-up for the owner): the user-level `~/.kawai/groups/junior-devs.md`, `middle-devs.md`, and `senior-devs.md` carry the same "minimally" line.
- Expected effect, to be read from `team_metrics` once enough tasks have closed after the change: fewer fix iterations, fewer S2 (moving clause) signals. Larger fix diffs are the expected cost. The sample behind this proposal is one week and skewed toward large changes, so the comparison needs the 10-sample floor on both sides.
- Independent of `fix-round-session-affinity`, which addresses the same loop from the staffing side. This one is smaller and can land first.
