# Closure record — fixture-relay

Written 2026-12-06 at archive time by the archive task
(task-06ecf0ef-4fa0-4486-b6dc-02d410c52c0e, r1#c55d53b85797) from the
implementation task's published verification record
(task-a7ca2bea-cd75-4f8b-af4a-739e099e1db6). Receipts are cited, not
re-derived. The artifacts above are otherwise archived unchanged apart
from the evidenced checklist ticks in `tasks.md`.

## Published verification (r3)

- Direction: the implementation task's published revision is
  **r3#a2c5aea07c58**. This record and the reconciled checklist follow its
  published conditions, not tasks.md 2.2's older inline text (its literal
  "pinned Bun 1.4.3" and single-CI-step wording predate the r3
  publication).
- Accepted result: **result-87c30182** at
  f14466c830d08751191837ec94a07cd84396ddb3 ("Fix round 4 of 5 complete on
  r3#a2c5aea07c58").
- Counted review: **findings-34d6d71a** (round 5) approved that result
  against base 9cd68c07912d38bd657ded67092cf9353e31c28a. F2 resolved by
  the committed generated-CLI mismatch and matching controls; all 71
  affected tests and the exact-head CI passed, with a verified
  full-profile certificate and the V2 peer exception. F6 (P2) is advisory
  and carries the runtime correction below. A6 remains due after archive
  (tasks 3.2–3.3).
- CI: run **47574294156** succeeded on the reviewed head f14466c8,
  including both e2e steps. Kawai verified PR #501's updated head
  e12c406ecd57c151cb07842af66a8020f752490e through run **47577715981**
  and landed the merge **88169c3a** — this archive's base.
- Bun pin: **1.4.5** (`.bun-version` at the landed base; the
  full-property certificate ran under it). tasks.md 2.2's "Bun 1.4.3" is
  stale checklist text, not the published rule.
- V2 branch exception: verify-result's branch exit counts only under the
  Relay r4 rule (task-05c3fe81, V4) — branches must be the sole non-pass
  fact and each failing or warning peer must conflict at the same paths
  with the current base and candidate, or merge cleanly with both. The
  one exception is pinned to peer task-632fae93 at 90f63670: that peer
  head, the single extra path `src/server/chat/developmentFixture.ts`,
  and the peer's blocked state (merge-tree against origin/master 9cd68c07
  and 302414c1).
- V3 CI placement: the main e2e run and the chat fixture e2e run are
  separate steps of the same `e2e` job (`.github/workflows/ci.yml` at
  the base: "Run e2e tests", then "Run chat fixture e2e tests").
  `new-session-defaults.spec.ts` has no fixture gate and runs in the
  main e2e step; `chat-profiles.spec.ts`, `settings-provider.spec.ts`,
  and this change's `relay-setup.spec.ts` run in the chat fixture step.

## Runtime attribution (F6 correction; FR-D1)

FR-D1 was decided at checkpoint 1 as option (b) — the development fixture
performs the session's request with the launch environment the driver
composed (implementation journal note-16805a64). Basis: CI's fixture step
installs no Claude Code CLI, so option (a) could not pass FR-1..FR-7 in
CI as A1 requires; the disposable probe proved the production composition
(credential store + provider catalog + `claudeSpawnLaunch`) carried the
bound header and token to the loopback relay.

- **FR-3** exercises real launch header composition
  (`claudeSpawnLaunch` → `options.env`) through the **in-process
  development fixture to the HTTP edge**. It does not exercise the CLI's
  own request path; that stays covered by
  `tests/e2e/relay-headers-sentinel.spec.ts`, where a CLI exists.
- **FR-2** exercises the **generated stub executable** through the
  **real connection-test spawn path** (`KAWAI_CLAUDE_PATH` names a stub
  CLI the spec writes into its disposable directory; `injected:false`).
  Likewise not the real CLI.
- Both rows stop at the HTTP edge; the spec header and the docs disclose
  this, as A3 requires.

## Oracle evidence

- A4 header-composition mutant (`ClaudeProfiles.ts:313`,
  `ANTHROPIC_CUSTOM_HEADERS` value replaced) on head 979818a2: rerun with
  `--grep "FR-1|FR-3"` under the same mutant — FR-1 passed, **FR-3
  FAILED** (the relay saw no composed request), log SHA-256 prefix
  `1343ab137ba1a4be` (journal note-60e86210). Full-spec run20 failed
  FR-2 first (serial describe then skips the rest), prefix
  `cf0bb12135717faf`.
- Diagnostic-drop mutant (`provider/runtimeEvents.ts` error case,
  diagnostic spread removed): full-spec run22 **FAILED FR-4** — the error
  row showed no diagnostic; hash prefix `857fe7625a55a1ec`; FR-1..FR-3
  passed first.
- FR-4 settlement limitation (Lead decision **note-46766b47**, choice A):
  the row proves active delivery from the session's raw wire capture and
  asserts mail's production settlement — held `uncertain`, reason
  `receipt-unconfirmed-after-delivery`, claimed, park_count 0, no resume
  rows, no limit event. Known limit: `resolve()` skips mail that is
  neither delivered nor parked (`limitOutcomes.ts:339`), so in the
  unmutated run only the limit-event and cooldown checks can catch a
  misclassified 403. The rejected alternative (per-session fixture
  transcripts with unique SDK ids) is backlog task-db30fffa.

## Checklist reconciliation

Tasks 1.1 through 3.1 are ticked in `tasks.md` against the receipts above,
plus:

- 1.1: FR-D1 (b), implementation journal note-16805a64.
- 1.5: the fixture step on the reviewed head (CI 47574294156) ran the
  lister over the real tree and passed; the real-tree guard
  (`scripts/__tests__/e2eFixtureSpecs.test.ts`) passed in the
  full-property check (certificate d6f593be1d62). The run id is the
  receipt named here; the lister's stdout lives in that CI step's log,
  not in this repository.
- 3.1: this archive (no delta specs, `skip_specs: true`, no spec sync);
  validation receipts recorded below.

No checkbox 1.1–3.1 was ticked without a receipt; none was missing.

## Archive validation receipts

- `openspec validate --specs --strict` under the CI-compatible CLI
  (@fission-ai/openspec **1.12.0**, isolated install): **75 passed,
  0 failed**, exit 0. This is 3.1's verification.
- The stricter installed CLI **2.3.0**: 71 passed, 4 failed —
  plan-supervision, profile-limit-handling, review-convergence,
  tool-call-metrics, each the ">500-character requirement" warning
  escalated to a failure. Compared against the archive base per V1: the
  base tree at 88169c3a fails the same four specs the same way (exit 1),
  so those failures pre-exist and are untouched by this move. No main
  spec changed.

## Post-archive (open — the Lead's phase)

- 3.2 slice-graph archive audit: confirm every slice in the design's
  slice graph has archived and re-check the canonical partition against
  the umbrella's current text, with a slice → archive-commit table in the
  journal. Sibling archives already recorded on the default branch:
  `provider-relay-secret-registry` 23d97d01 (follow-up 104dd76f),
  `provider-credential-store` 6f1e3ddf, `relay-headers` 9d51030b,
  `relay-setup-flow` 22488011. The held umbrella directory was
  byte-identical to f52963d0ab20d5ff9693fcd941e3c3f17970aa26 at this
  archive's base 88169c3a; re-check after landing.
- 3.3 the FR2/A6 reconciliation proposal for the owner: landed rows with
  evidence, held rows unchanged, option (i) retire the umbrella or
  option (ii) narrow it to the held install-modes scope, and each
  option's effect on the umbrella's `@covers` annotations. Nothing under
  `provider-relay-setup/**` changes until the owner decides; the owner
  also decides the umbrella's disposition (I2).
