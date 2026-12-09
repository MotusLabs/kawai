# Design

## Context

See proposal.md for the motivation. `fixInstruction` in `src/server/plans/execution/instructions.ts` builds every plan-execution fix handoff: the implement instruction, the round count, an optional diagnosis rationale, the failing checks, the blocking findings rendered by `fixFindings`, the count of other findings, and one closing sentence, "Fix only the listed ids with minimal changes. If you can refute one with evidence, dispute it with task_dispute_findings instead of changing code." The sentence is emitted only when at least one finding blocks. No test asserts its wording today.

Two base facts bound the new wording. The findings block (`blockingLines` in `src/server/plans/execution/fixFindings.ts`) renders each blocking finding's evidence and reproduction through the base's limits — 600 characters per field, the whole block 4,000, an ellipsis at each cut — and renders no repro suffix when a finding carries no reproduction; `reviewAsk` tells reviewers a reproduction is optional, so a supported blocking finding can carry evidence and impact only. Rendered evidence can therefore carry the words the new directive drops within those limits, and a reproducer cannot always be quoted from the handoff; the writer must be able to derive one from the evidence.

The same rule appears as "Fix only the finding ids the fix instruction lists as blocking, minimally" in the junior, middle, and senior dev group files. Those files are user-level configuration under `~/.kawai/groups/` since the role groups moved out of the repository (commit 55adb121); this change cannot edit them.

The class rule the new wording points at already exists a few lines above that bullet in the group files ("Turn each review reproduction into a regression test, then test the defect class across relevant variants and boundaries") and in `docs/agent-collaboration.md`, "Correct the invariant, then check that it holds".

## Goals / Non-Goals

**Goals:**
- The fix handoff asks for the same thing as the class rule.
- The scope limit stays: a fix does not grow to findings that do not block.

**Non-Goals:**
- No structured closure field on results, no gate, no refusal.
- No change to which findings are listed, how they render, or to the dispute route.
- No change to the reviewer group files or the convergence signals.

## Decisions

### D1. Replace the sentence, keep its condition

The closing sentence becomes three sentences, still emitted only when a finding blocks:

```text
Fix only the listed ids. For each, name the invariant it violates and commit a reproducer as a test — the finding's reproduction when it carries one, otherwise a reproducer you derive from its evidence — with variants and boundaries of the same class, as one table or property test where that fits. If you can refute one with evidence, dispute it with task_dispute_findings instead of changing code.
```

The ban on the dropped words covers the sentences the builder emits, not the whole handoff: the findings block and every other rendered part keep today's rendering, existing truncation included, so reviewer evidence may quote "minimal changes" as far as the base's limits show it and a finding without a reproduction still renders without a repro suffix. A reproducer is always available because the writer derives one from the finding's evidence when the reviewer attached none; the existing renderer and finding classifier are untouched.

Alternative considered: keep "minimal changes" and add the class request after it. Rejected: the two pull in opposite directions, and the short imperative wins when a reader skims.

Alternative considered: render the class request per finding, beside each id. Rejected: the findings block is cut at a fixed length for long lists, and a repeated sentence spends that budget.

### D2. The wording is pinned by tests, not by a constant shared with docs

Tests pin the wording the spec names: scope limit present; class request present, including the derived reproducer for a finding without a reproduction; the emitted sentences free of "minimal changes" even when a finding's evidence quotes those words; the dispute route present; none of this text when no finding blocks. The findings block, failing checks, others count, diagnosis line, and continue-from line are asserted unchanged (evidence through the base's existing cuts; a missing reproduction renders as today). No test compares the handoff with the group files, because the user-level files cannot be read by a test.

### D3. Group file wording is an owner follow-up

The suggested bullet for the user-level dev group files is: "Fix only the finding ids the fix instruction lists as blocking, and close each as a class (the bullet on review reproductions above); other findings in `task_get` (advisory, unsupported, out of contract) are not required." It is recorded here so the owner can apply it; no task of this change edits those files.

## Risks / Trade-offs

- [Fix diffs grow and take longer per round] → Accepted: the measured cost is in repeated rounds, not in round length. The scope limit still names the ids.
- [The wording changes nothing because devs already read the class rule and ignore it] → The effect is read from `team_metrics` (fix iterations, S2 signals) with the 10-sample floor on both sides. `fix-round-session-affinity` addresses the same loop independently.
- [User-level group files keep "minimally"] → Listed as an owner follow-up in tasks.md; the handoff text reaches every dev regardless.

## Implementation contract

### Acceptance
- A1: A fix instruction built with at least one blocking finding contains the scope limit ("Fix only the listed ids"), the class request (invariant named, a reproducer committed with variants and boundaries — the finding's reproduction when it carries one, else one derived from its evidence), and the dispute sentence. The sentences the builder itself emits never contain "minimal changes", even when a finding's evidence quotes those words; the findings block renders evidence exactly as the base renders it today, including its existing truncation (600 characters per finding, a 4,000-character block, an ellipsis at each cut), and a finding without a reproduction renders as before.
- A2: A fix instruction built with no blocking finding contains none of those sentences and is otherwise unchanged.
- A3: No line under `docs/` describes a plan-execution fix as minimal.

### Invariants
- I1: The failing checks, the findings block, the others count, the diagnosis rationale, and the continue-from commit render exactly as before.

### Scope
- `src/server/plans/execution/instructions.ts`
- `src/server/__tests__/**`
- `docs/agent-collaboration.md`
- `docs/architecture/plan-execution.md`

### Verification
- V1: Tests on `fixInstruction` cover A1 and A2 and carry `// @covers` for the six scenarios of the delta spec.
- V2: Mutant "the old sentence restored" fails the A1 test; mutant "the sentences emitted without a blocking finding" fails the A2 test.
- V3: `bun run check` passes on the clean committed head.

### Excluded
- X1: The user-level group files under `~/.kawai/groups/`.
- X2: Any change to result submission, findings classification, or review handoffs.
