# Retirement record — provider-relay-setup

Written 2026-12-06 at archive time by the retirement task
(task-f3ebc99a-0847-485a-ae9d-e1ae6a3eb4d6, r1#6269bc1ba420) from the
owner's disposition on the completed Fixture Relay reconciliation. This is
a **historical, unsynced retirement**: the umbrella directory above moved
here verbatim (every artifact byte-identical, including `.openspec.yaml`,
the four delta specs, and the untouched 41-item checklist), with **no spec
sync** — the deltas live on only as historical evidence. The main specs
and every earlier archive are unchanged. Receipts are cited, not re-derived.

## Authority

- **Owner decision** — **decision-a581b075-2bca-4a77-86fb-b4c9577c533b**
  (2026-12-06T07:32:47Z, decided by the owner) on decision card
  **card-6ab1ff26-f0e3-4def-b162-76f52cbb3180** of plan
  plan-2eb5f292-a41f-4b63-b5d4-2dbc623b5f59, answering the Fixture Relay
  reconciliation (task-a7ca2bea-cd75-4f8b-af4a-739e099e1db6). The selected
  option (i): "Retire the umbrella. Keep the install-modes work held for a
  fresh owner-approved change when released." The decision authorizes this
  documentation disposition only; releases and implementation remain
  separately gated.
- **Retirement contract** — the archived Fixture Relay design's A6 and
  implementation contract (`../2026-12-06-fixture-relay/design.md`), whose
  reconciliation note listed both owner options. The umbrella artifacts
  below are historical evidence, not active direction.
- **Reconciliation receipts** — note-76856f77 and note-6d6d0298 on
  task-a7ca2bea; audit note-5b3beb69 on archive task-06ecf0ef
  (task-06ecf0ef-4fa0-4486-b6dc-02d410c52c0e).

## Original umbrella (historical)

- Pinned content: umbrella tree **9db17371f42f52ddb28133e6ee4827f8fcf76a63**
  — identical at the original pin commit f52963d0, at this archive's base
  3d43cc6d, and in the moved directory above (all eight files rename
  R100).
- Artifacts: `proposal.md`, `design.md`, `.openspec.yaml` (schema
  spec-driven, created 2026-10-25, no skip_specs — the unsynced state is
  carried by this record and the coverage exemption, not by metadata),
  four delta specs (`specs/claude-session-profiles/`,
  `specs/profile-limit-handling/`, `specs/provider-credentials/`,
  `specs/provider-setup/`), and `tasks.md`.
- The checklist (`tasks.md`) is **historical**: its 41 rows were never
  ticked. Executable work was delivered by the slices below and reconciled
  against receipts in the archived Fixture Relay checklist (1.1–3.1
  ticked; 3.2–3.3 completed by the A6 reconciliation). Nothing here
  re-opens or re-scopes it.

## Landed slices (the five archive receipts of note-76856f77)

| Slice | Umbrella task evidence | Archive commit |
| --- | --- | --- |
| provider-relay-secret-registry | 1.1–1.2 | 23d97d0133c407e7211d8742c04754b2ec151c8b (verification follow-up 104dd76f49387f3d003cb60384e50d5bf6e50799) |
| provider-credential-store | 2.1–2.6 | 6f1e3ddf283ed3233e9b83dbb8c397172f6dc212 |
| relay-headers | 4.1–4.3 | 9d51030b25bc9e7746bd30653d2123e8fcf62b20 |
| relay-setup-flow | 6.1, editor 6.2, listing 7.1, 7.2–7.4, 8.1–10.3 | 224880117be5d45b8eac39135319b302ec49d430 |
| fixture-relay | 11.1, landed docs 11.2, 11.3 replaced by reconciliation | 8e545dd367d2dbcff0a2b403e79d3d58c91af542 |

All five dated archive directories exist under `openspec/changes/archive/`
(2026-11-23-provider-relay-secret-registry, 2026-11-29-provider-credential-store,
2026-12-02-relay-headers, 2026-12-05-relay-setup-flow, 2026-12-06-fixture-relay).

## Held rows and lineage (unchanged by this retirement)

The canonical partition in `../2026-12-06-fixture-relay/design.md`
("Relay partition inventory") remains the held scope's authority. Nothing
held is executable, and the owner decision covers retirement only.

- **39 held partition rows**: requirements "Profile catalog files are
  discovered and merged" (MODIFIED), "The install mode decides how the
  shipped tier composes", "A user-level entry may disable an id", "The
  shipped catalog carries Anthropic and OpenAI only", "Removed shipped
  profiles degrade without a template", "An empty declared worker list
  never falls back to the default profile", the REMOVED "The shipped
  catalog includes OpenRouter" (rows 1–8, 18–32, 40–49, 52), and the
  split-half scenarios "Template adoption restores ids", "Adoption imports
  values only into the store", "Retained entries are marked", "A damaged
  install-state record is named", and "A disabled entry's variables stay
  withheld" (rows 90, 93, 96, 98, 83).
- **Held task portions**: 3.1–3.5, 5.1–5.5, and the held parts of 6.2
  (template adoption), 7.1 (install-mode label, retained marks, damaged
  record), and 11.2 (install-mode, retained, degrade docs).
- **Lineage preserved**: task-c6bfbd04 (r57, blocked),
  task-65da4225, task-a12940da (umbrella implementation, open), branch
  `feat/relay-install-modes` at bddbdb42 (30 ahead / 637 behind f52963d0),
  and Lead decisions task-cd6ffb9f, task-62609b66, task-42c653e6,
  task-ec54bc33. `feat/relay-credential-store` and
  `feat/relay-credential-store-recovery` are fully merged. The REMOVED
  OpenRouter block's main-spec target exists since #498 archived
  openrouter-provider; it stays with the held trim.

**A fresh owner-approved change on release is the path for install
modes**: when the hold on task-c6bfbd04 releases, the install-modes work
returns through a new OpenSpec change authored against the then-current
main — not through this retired umbrella, whose deltas are frozen
historical evidence.

## Coverage effects (why the exemption exists)

Two consequences of retiring the umbrella while the landed main specs
stand, both recorded in audit note-5b3beb69 and reproduced at this
archive with the repository's own guard parser:

1. **Two retired annotation aliases.** Held row 83's umbrella scenario
   "A disabled entry's variables stay withheld" exists only in this
   archive's `specs/provider-credentials/spec.md` — the landed main spec
   records the parse-layer mechanism as "A dropped entry's variables stay
   withheld". The two test annotations citing the alias
   (`src/server/__tests__/registeredNamesWithholding.test.ts`,
   `src/server/__tests__/registeredNameSurvivesRemoval.test.ts`) were
   removed; each adjacent annotation citing the landed dropped-entry
   scenario is retained, and no test body changed. Archived deltas index
   for nothing, so keeping the alias lines would leave unresolved
   references.
2. **One named archive exemption.** `openspec/coverage.json` exempts
   `provider-relay-setup`. Without it, an ordinary dated archive of the
   full delta would impose 91 required scenarios (every ADDED/MODIFIED
   delta row whose name still exists in main); 85 are annotated by landed
   work, and the remaining **six uncovered rows are held catalog-merge
   scenarios** of "Profile catalog files are discovered and merged" whose
   headings already occur in main: "Nearest file wins", "Per-key
   extension", "Neutralizing an inherited value", "Provider overlay",
   "Overlay of a shipped provider's base URL", "Mounted catalog replaces
   the image default". Annotating held scenarios would imply executable,
   main-spec behavior the owner has held; the exemption keeps the
   obligation off while the guard's grammar and every earlier archive's
   obligations stay intact.
