# Tasks

This change lands after `resolve-carried-conditions`: group 5 extends its
condition list in `PlanValidationSection.tsx`. Before starting, rebase every
MODIFIED requirement onto the main specs current at that time.

## 1. Pure delegation model

- [ ] 1.1 Add `delegate` to `PlanContent` with normalization (only `true` switches kept, the field omitted when none is on) and the `planStructureErrors` rule "delegate needs a leadGroup" (D1). Verify the structure rows of G (no Lead role refused, `{start: false}` hashes as absent) and the scenario "Earlier revisions keep their hash" with a committed pre-change revision fixture.
- [ ] 1.2 Add `src/shared/planDelegation.ts` with `operationalDiff(base, next)`, `inheritanceOf(approved, candidate)`, `itemDomain`, and `warningDomain` (D2, D4, D5). Commit rows O1–O20 verbatim as a table-driven test and Q1 (`propertyCases(200)`, seed `0xde1e`, reference from the generator's recorded kinds). Verify that O9 kills M-e (a removed `dependsOn` edge accepted).
- [ ] 1.3 Add `currentDecision` and the `revoke` kind to `src/shared/planValidation.ts`, and route `answered`, `accepted`, `targeted`, the alignment rule, and `validationCarried` through it (D3). Commit rows R1–R6 and Q2 (`propertyCases(200)`, seed `0xde1e2`). Verify that R5 kills M-c (existence instead of the newest decision).

## 2. Storage, inheritance, and the chain reader

- [ ] 2.1 Add migration 23 `plan-lead-delegation` (`plan_revisions.inherits_from`, `plan_validation_decisions.actor_session`) with no backfill. Verify the migration test over a database seeded at version 22: old rows read as not inheriting and as decided by the human.
- [ ] 2.2 Record `inherits_from` in `PlanService.submit` through `inheritanceOf`, after the existing hash dedupe (D4). Verify rows H1–H7 through `plan_submit_for_review`.
- [ ] 2.3 Add the chain-aware `ValidationStore.records(planId, revision)` and move every reader named in design Context to it, including `planComposition.ts`'s carried conditions and the input hash's record ids (D4, I3). Verify rows C1–C4 on one chain and that C3 kills M-d (a landing reader reading the revision's own records only). Also run the existing validation, Start, and landing suites unchanged (I1).

## 3. Lead decisions and the owner's revoke

- [ ] 3.1 Add the `domain` input to `plan_assess` and the owner's assessment form, and refuse a Lead-group alignment assessment on a delegating plan (D2, D6). Verify rows L20 and L21 and the scenario "Missing domain reads as product".
- [ ] 3.2 Add `src/server/plans/validation/leadDecisions.ts` and the `plan_validation_decide` tool. Write through `decide` with the agent actor and session, keeping the human check first for every other caller (D6). Verify rows L1–L19 through the production tool over composed services, with each refusal asserting no row and L1's error envelope. L7 must kill M-a (skip the author rule) and L6 M-b (a missing domain as delivery).
- [ ] 3.3 Add the owner's `revoke` decision to the decision action and target check (D3). Verify R7 through the owner's action and R8 through landing and supervision over a real store.
- [ ] 3.4 Add Q3 (`propertyCases(128)`, seed `0xde1e3`) over the L-table axes through the production tool, with the always-allow negative control. Verify that the control fails the property.

## 4. Operational publication and Lead Start

- [ ] 4.1 Add `delegationOf` beside `leadOf` and use it in every Lead path (D1, I2). Verify rows G1–G5 through each of the three tools, and that G2 kills M-f (delegation read from the target revision).
- [ ] 4.2 Add `src/server/plans/delegation/operationalPublication.ts`, the agent-authority entry into `PlanService.approve`, and the `plan_publish_operational` tool (D7). Verify rows P1–P10, with the event payload carrying the actor and the rationale.
- [ ] 4.3 Add the Lead caller to `ExecutionService.start` and `preview`, the agent actor to `recordExecutionEvent`, and the `plan_start` tool (D8). Verify rows S1–S7, and that S4 kills M-g (preconditions skipped on the Lead Start).
- [ ] 4.4 Update the plan note in `teamPrompt.ts` and the tool descriptions (D10). Verify the prompt and tool-description tests and the scenario "Plan note states the delegation".

## 5. Visibility

- [ ] 5.1 Add `src/server/team/leadPlanActionRows.ts` and the `leadPlanActions` bucket through `planSummaryRows`, `workspaceRead`, `workspaceSummary`, and `TeamMorningSummary.tsx` (D9). Verify rows Y1–Y4 over real stores and a component test of the bucket's plan links.
- [ ] 5.2 Show `delegate` in the plan detail and editor, and each item's domain, decider, and inherited source in `PlanValidationSection.tsx`. Add the owner's **Revoke** control (D9). Verify component tests, and V5 with `bun run build` then the Plans e2e spec: a Lead-decided condition shows its session, and Revoke turns it unresolved.
- [ ] 5.3 Update `docs/architecture/plans.md`, `plan-execution.md`, and `team-page.md` (D10). Grep the docs, the prompt, and tool descriptions for "only the human", "No agent tool", and "agent caller" and list each hit with its disposition (A9). Verify that the `@reads` guards pass.

## 6. Integration

- [ ] 6.1 Run `openspec validate plan-lead-delegation --strict` (V4) and `bun run check --full-properties` on the clean committed head (V1, V2). Record each oracle id with its test title and the mutant it kills.
