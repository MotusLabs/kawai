# Tasks

This change lands after `resolve-carried-conditions`: group 5 extends its
condition list in `PlanValidationSection.tsx`, and the plan-validation delta
here modifies that change's requirement "The owner resolves conditions of
every gate from the view". Before starting, rebase every MODIFIED
requirement onto the main specs current at that time. Archiving this change
needs `resolve-carried-conditions` archived first.

## 1. Pure delegation model

- [ ] 1.1 Add `delegate` to `PlanContent` with normalization (only `true` switches kept, the field omitted when none is on) and the `planStructureErrors` rule "delegate needs a leadGroup" (D1). Verify the structure rows of G (no Lead role refused, `{start: false}` hashes as absent) and the scenario "Earlier revisions keep their hash" with a committed pre-change revision fixture.
- [ ] 1.2 Add `src/shared/planDelegation.ts` with `operationalDiff(base, next)`, `inheritanceOf(approved, candidate, pin)`, `itemDomain`, and `warningDomain` (D2, D4, D5). Commit rows O1–O20 verbatim as a table-driven test and Q1 (`propertyCases(200)`, seed `0xde1e`, reference from the generator's recorded kinds). Verify that O9 kills M-e (a removed `dependsOn` edge accepted).
- [ ] 1.3 Add `effectiveDecision` (invariant OP) and the `revoke` kind to `src/shared/planValidation.ts`, and route `answered`, `accepted`, `targeted`, the alignment rule, and `validationCarried` through it (D3). Commit rows R1–R6 and R9–R11 and Q2 (`propertyCases(200)`, seed `0xde1e2`, chains of 1–3 revisions with equal timestamps). Verify that R5 kills M-c (existence instead of the effective decision) and R9 kills M-k (newest decision of any actor wins).

## 2. Storage, inheritance, and the chain reader

- [ ] 2.1 Add migration `plan-lead-delegation` at the next free registry version (37 at base 0c8fbc1a) with `plan_revisions.inherits_from` and `plan_validation_decisions.actor_session`, no backfill. Verify rows M1–M3: the registry passes `checkMigrations`, a database seeded at the version before it upgrades with old rows read as not inheriting and as the human's, and a base build refuses the upgraded database naming the pre-migration backup (the restore rollback in design "Migration Plan").
- [ ] 2.2 Record `inherits_from` in `PlanService.submit` through `inheritanceOf`, after the existing hash dedupe (D4). Verify rows H1–H7 through `plan_submit_for_review`.
- [ ] 2.3 Add the chain-aware `ValidationStore.records(planId, revision)` with one query per table ordered by `created_at, rowid` across the chain, and move every reader named in design Context to it, including `planComposition.ts`'s `conditionsOf` and the input hash's record ids (D4, I3). Verify rows T1–T3b and C1–C5 on one chain. T1 must kill M-h (per-revision concatenation), T3 and T3a M-p (ties broken against insertion order), C3 M-d (a landing reader reading the revision's own records only), and C5 M-i (an input hash over the revision's own ids). Also run the existing validation, Start, and landing suites unchanged (I1).
- [ ] 2.4 Make the dry run read what validating its submission would read: `V(S)` for a draft deduplicated to standing `S`, else the predicted base's view (D4a, invariant DR). Verify rows W1–W5 through `plan_validate` with `draft_id`, each asserting no stored revision, report, or event. W1 must kill M-o (a dry run with empty records) and W2 M-o2 (a deduped dry run reading only `V(S.inherits_from)`).

## 3. Lead decisions and the owner's revoke

- [ ] 3.1 Add the `domain` input to `plan_assess` and the owner's assessment form, and refuse a Lead-group alignment assessment while the current approved revision carries any `delegate` switch (D2, D6). Read the grant inside the assessment transaction (AU). Verify rows L20, L20a, L20b, L20c, L20d, and L21 and the scenario "Missing domain reads as product". L20a must kill M-m (the refusal only under `deliveryDecisions`) and L20d M-s (the grant read before the team resolution).
- [ ] 3.2 Add `src/server/plans/validation/leadDecisions.ts` and the `plan_validation_decide` tool: identity before the transaction, then replay with the actor in the compared payload, then the authority and target checks, all in one transaction, with the owner check over the revision's family (D3, D6). Verify rows L1–L17, L19, and L22–L24 and the LR rows L18–L18e through the production tool over composed services, with each refusal asserting no row and L5's error envelope. L7 must kill M-a (skip the author rule), L6 M-b (a missing domain as delivery), L22 M-l (the owner check confined to the chain), and L24 M-s (the grant read before the team resolution).
- [ ] 3.3 Add the owner's `revoke` decision to the decision action and target check, and the owner-only allowance of `validationTarget` for a superseded revision a running execution reads (D3, invariant OR). Verify R7 through the owner's action, R8 through landing and supervision over a real store, and R12–R12d over composed services. R12 must kill M-r (the owner keeps the standing guard), R12d M-r2 (the allowance on every plan), and R12c M-r3 (the allowance only for delegating content).
- [ ] 3.4 Add Q3 (`propertyCases(128)`, seed `0xde1e3`) over the L-table axes, owner decisions in the family included, through the production tool, with the always-allow negative control. Verify that the control fails the property.

## 4. Operational publication and Lead Start

- [ ] 4.1 Add `delegationOf` beside `leadOf` and wire each Lead path's authority inputs as the AU table in D1 states (I2). Verify rows G1–G5 through each of the three tools, and that G2 kills M-f (a Lead decision reading the delegation from the target revision).
- [ ] 4.2 Add `src/server/plans/delegation/operationalPublication.ts`, the agent-authority entry into `PlanService.approve`, and the `plan_publish_operational` tool: the grant from the content of `N.inherits_from`, skipped for a recorded command id, replay first with the rationale and actor in the compared payload, and `expectedApprovedRevision = N.inherits_from` so the base `approved-revision-unchanged` holds the base current at commit (D7). Verify rows P1–P12, with the event payload carrying the actor and the rationale. P8 must kill M-n (authority checked before replay), P11 M-t (the expected revision taken at commit), and P12 M-u (an owner decision in the view refusing the publication).
- [ ] 4.3 Add the Lead caller to `ExecutionService.start` and `preview`, the agent actor and compared-payload actor to `recordExecutionEvent`, and the `plan_start` tool, with the grant read from the requested revision's content and its currency left to the base `revision-current` (D8). Write Start's command id into the seq-1 row and select `priorExecution` by it, falling back to the base lookup only over seq-1 rows with a null `command_id` (invariant SL). Add the Start link's row to `docs/recovery-matrix.md`, citing S5c. Verify rows S1–S8, S5c–S5g included. S4 must kill M-g (preconditions skipped on the Lead Start), S8 M-j (the grant taken from `delegationOf`), S5c M-q (the newest execution at the revision and hash), and S5g M-q2 (a fallback that includes linked executions).
- [ ] 4.4 Update the plan note in `teamPrompt.ts` and the tool descriptions (D10). Verify the prompt and tool-description tests and the scenario "Plan note states the delegation".

## 5. Visibility

- [ ] 5.1 Add `src/server/team/leadPlanActionRows.ts` and the `leadPlanActions` bucket through `planSummaryRows`, `workspaceRead`, `workspaceSummary`, and `TeamMorningSummary.tsx` (D9). Verify rows Y1–Y4 over real stores and a component test of the bucket's plan links.
- [ ] 5.2 Show `delegate` in the plan detail and editor, and each item's domain, decider, and inherited source in `PlanValidationSection.tsx`. Add the owner's **Revoke** control, offered also on the superseded revision a running execution reads (D9, OR). Verify component tests, and V5 with `bun run build` then the Plans e2e spec: a Lead-decided condition shows its session, and Revoke turns it unresolved.
- [ ] 5.3 Update `docs/architecture/plans.md`, `plan-execution.md`, and `team-page.md` (D10). Grep the docs, the prompt, tool descriptions, and the main specs for "only the human", "only approver", "until the human approves", "No agent tool", "agent caller", and "owner-only", and list each hit with its disposition (A9, K1–K2). Verify that the `@reads` guards pass.

## 6. Integration

- [ ] 6.1 Run `openspec validate plan-lead-delegation --strict` (V4) and `bun run check --full-properties` on the clean committed head (V1, V2). Record each oracle id with its test title and the mutant it kills.
