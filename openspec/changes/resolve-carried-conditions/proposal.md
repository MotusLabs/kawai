# Proposal

## Why

An alignment assessment can carry conditions gated `ready`, `start`, or
`acceptance`. The Plans view's Validation section offers **Resolve
condition** only for `ready` conditions; `start` and `acceptance`
conditions render as text with no control. The server already accepts a
`resolve-condition` decision on any condition of the revision, from the
human owner only, so the gap is the view alone. Two owners are stranded:

- An approved revision with a current Ready report and an unresolved
  `start` condition cannot start. Start refuses as
  `start-conditions-resolved` and says "Resolve them in the plan's
  validation view", where no control exists. Reproduced on Kawai
  `v1.0.0-4507`; the same rendering rule is on master.
- A running change held by an unresolved `acceptance` condition waits for
  ever. Its attention item reads **Resolve condition** and links to the
  plan, where no control exists either.

## What Changes

- The Validation section offers **Resolve condition** for each unresolved
  `start` and `acceptance` condition of the revision's effective
  assessment: the newest alignment assessment, when it is
  `aligned-with-conditions`. That is the assessment whose conditions
  Start and landing read. The dialog names the condition's text and gate
  and requires the owner's rationale, as the `ready` dialog does.
- `ready` conditions keep today's control on every assessment, unchanged.
- A resolved condition, of any gate, shows that it is resolved and the
  owner's rationale, read from the revision's decisions, so the
  resolution stays visible after a reload.
- No server change. The decision kind, its target grammar
  (`<assessment id>#<n>`), its owner-only authorization, and its
  idempotence under a command id are reused as shipped.
- The gates keep their timing, and Start stays a separate owner action:
  - A decision recorded after a report makes that report out of date
    (plan-validation, "Readiness is derived from the report"). A `start`
    resolution on an approved revision therefore turns its standing Out
    of date, naming assessments or decisions. The owner validates again,
    and the new report carries the condition as resolved. Start then
    passes `validation-current` and `start-conditions-resolved`. The
    view says so beside the resolved condition.
  - An `acceptance` resolution releases a held change without
    revalidation, because landing and supervision read the revision's
    decisions live.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `plan-validation`: adds the requirement "The owner resolves conditions
  of every gate from the view": the condition controls for every gate,
  the effective assessment rule, the resolved-condition display, and the
  report a `start` resolution needs before Start.

## Impact

- `src/client/components/team/PlanValidationSection.tsx`: the condition
  rows, using the shared `carriedConditionsOf` from
  `src/shared/planValidation.ts` to pick the effective assessment's
  carried targets.
- Tests: table-driven cases in `src/client/__tests__/planValidationUi.test.tsx`,
  a server test proving an owner resolution releases an `acceptance`
  hold through the live read, and a walkthrough in
  `tests/e2e/plan-validation.spec.ts` taking two `start` conditions
  through Start.
- `docs/architecture/plans.md` ("Plan validation" bullet) names the
  condition controls by gate.
- No database, protocol, agent tool, or server behaviour change.
