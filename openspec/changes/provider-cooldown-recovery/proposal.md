# Provider cooldown recovery from fresh usage

## Why

A provider can regain quota before its original reset estimate. For
`five_hour`, `seven_day`, `seven_day_opus` and `seven_day_sonnet` limits,
Kawai still blocks workers until the applicable reset, fallback or routing
read boundary, even after a live reading shows headroom for the same window.

## What Changes

- End a final time-window limit's cooling at receipt of authoritative
  availability for the same provider and exact window. A pulled report
  also needs proof that its request was issued or its reading was observed
  after the limit. A later final limit starts cooling again. Model-scoped
  events affect only their originating profiles.
- Keep the recovery time with the limit event so current routing, as-of
  cooldown reads and historical cooling time agree across restart.
- Wake the existing dispatcher when recovery commits. Recheck queued work and
  advance cooldown-generated schedules linked to the event, including a
  parked holder's own resume. Existing routing constraints and mail ownership
  still decide delivery.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `profile-limit-handling` changes the canonical cooldown requirement
  (providers-and-workers D8) and the scheduling of parked and group-less
  direct work whose wait is tied to a recovered time-window limit.
- `team-process-metrics` counts cooling through the recovery receipt and
  preserves the hours the routing policy actually treated as cooling.

## Impact

This affects provider usage receipt, the durable limit store, mailbox
dispatch and park scheduling, and the cooling-time input to limit tax.
`team_capacity` and waiting reasons continue to read routing state.
The refresh traces these paths at `7fe23b2c`. Quota History landed the
shared reader and `LimitEventStore.cooldownAt` in `48a0bcbb` and was archived
by `b346af14`. This change adds the recovery receipt to that existing
cutoff read. Codex already retries `serverOverloaded` inside the turn
(`a94d92fb`, archived in `4b9cc4fb`). It records no quota event, including
when recovery exhausts its retry window. An actual Codex quota failure
uses the existing quota path. The OpenRouter credit overlay, usage display
and provider poll cadence keep their existing policies.

## Decisions to confirm before implementation

- **Earlier-reset evidence.** A current `allowed` report with finite
  usage in `[0, 100)` for the matching window is required. An earlier
  reset timestamp that has already passed can corroborate that report.
  A timestamp alone, a full window, or a non-allowed report leaves
  cooling in place.
- **Restart and manual control.** Keep one durable time per recovered event.
  A report can recover a still-active event from before a restart. Legacy
  parked or released mail without an exact limit-event link keeps its
  schedule. Separately scheduled limit-resumes for unheld human sessions
  retain their existing policy.
