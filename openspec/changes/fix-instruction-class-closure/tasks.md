# Tasks

One small change, one writer. The change has no decision table, so Verify bullets cite the contract clauses of design.md and name the mutant each must kill. A test covering a spec scenario names it with `// @covers`.

## 1. Fix handoff wording

- [ ] 1.1 In `src/server/plans/execution/instructions.ts`, replace the closing sentence of `fixInstruction` with the text of design D1, under the same condition (at least one blocking finding). Verify (A1, I1): a test in `src/server/__tests__/fixFindings.test.ts` (or a new `fixInstruction.test.ts` beside it) builds an instruction with two blocking findings — one carrying a reviewer reproduction, one with no reproduction whose evidence starts with the quoted old words ("minimal changes") and runs to 700 characters with a distinctive tail after character 600 — and asserts the scope limit, the class request (the attached reproduction for the first, a reproducer derived from the evidence for the second), the dispute sentence, and that the generated sentences contain no "minimal changes"; that the findings block keeps the baseline rendering (the quoted words present within the first 600 characters, the tail cut to the base's ellipsis, the 4,000-character block limit preserved with its existing cut marker, the second finding without a repro entry); and that the checks, others count, diagnosis line, and continue-from line are unchanged; kills the mutant "the old sentence restored".
- [ ] 1.2 Add the no-blocking-finding case. Verify (A2): the same test file builds a CI-only fix instruction and asserts none of the three sentences appear; kills the mutant "the sentences emitted without a blocking finding".
- [ ] 1.3 Add `// @covers: plan-execution › A fix handoff asks for each listed finding to be closed as a class › <scenario>` above the tests for all six scenarios. Verify: `scripts/__tests__/specCoverageGuard.test.ts` passes.

## 2. Docs

- [ ] 2.1 Align the fix wording under `docs/`: the "Fixing" bullet of `docs/agent-collaboration.md`'s "Review protocol" already says "Fix those, minimally, and nothing else" (today at lines 287–289) and must move to the class wording; check also "Correct the invariant, then check that it holds" and the plan-execution bullet in `docs/architecture/plan-execution.md`, and leave them when they say nothing of the kind. Verify (A3): `grep -rn -iE "minimal( changes|ly)" docs/` lists no line about fix rounds, and the `@reads` tests declaring those files pass.

## 3. Integration check

- [ ] 3.1 Run `bun run check` on the clean committed head. Verify (V3): the recorded pass names that tree.

## Workflow follow-up

- Owner: replace "minimally" in the fix bullet of `~/.kawai/groups/junior-devs.md`, `middle-devs.md`, and `senior-devs.md` with the wording of design D3.
- After at least 10 plan-execution tasks have closed under the new text, compare `fix_iterations` and the S2 signal count with the preceding window.
- Archive the change after its review.
