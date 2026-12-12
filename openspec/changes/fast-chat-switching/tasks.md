# Tasks

The original sections 1 (probe), 2 (window budget, D1), 4 (compression, D3)
and 6 (connection liveness, D5) are removed: D1 and D5 landed in
`bounded-chat-snapshot` (PRs #520, #531; elision later revised by
`quiet-tool-rows`, PR #535), D3 and the compression probe in
`slow-link-initial-load` (PRs #522, #550), and the backpressure probe in
`bounded-chat-snapshot`. design.md's Context names each landing.

## 1. Resume on reattach (D2)

- [ ] 1.1 Add `held` to `chat-attach`, `historyEpoch` to `chat-snapshot` and `chat-history-page` replies, and `resume` to `chat-snapshot` (`src/shared/`). Mint the epoch at memo population and replace it on a retryable Codex replacement, a replay after release, and process restart. Add the pure `resumeDecision` beside `historyWindow`, and make `getSnapshot` take `held` after computing the window exactly as at the base (with `fromId` from `historyFrom`).
  - Verify: table R rows R1–R12 are committed verbatim. R2 and R3 kill "missing epoch resumes" and "missing id treated as index 0"; R4 kills the missing lower bound; R5 and R6 with their boundary cases (`S = h₀ − 1`, `S = h₁ + 1`) and R7a/R7b (`S = h₀`, `S = h₁`) kill an off-by-one bound in either direction; R8a and R8b kill "empty delta sends full" and "empty delta skips the trim"; R9 kills "expanded reopen ignores `historyFrom`"; R10 kills "endpoint presence proves the range"; R11 kills "a late result across the new start is resumed"; R12 kills a budget wrongly applied to an expanded delta. The plain reconnect `historyFrom` lower bound widens without fallback, asserted beside R.
- [ ] 1.2 Add `rawOrder`, `entryOrigin` and the held `historyEpoch` to `ChatTranscript`, maintained by `applyChatEvents`, and add the pure `applyResume`. Make `chatStore`'s snapshot handler use it when `resume` is present.
  - Verify: table A rows A1–A5 are committed verbatim. A5 kills "an empty delta leaves the transcript untrimmed"; A1 kills "`throughSequence` set before the fold" and "trimmed ids kept in `seen`"; A2 and A3 kill "mismatch applied anyway".
- [ ] 1.3 Make `chatAttachment.ts` add `held` on a non-reconnect attach of a chat it still holds with a known `historyEpoch`, keep sending `historyFrom` exactly as at the base on both branches, and re-attach without `held` (with `historyFrom` when expanded) after a discarded resume.
  - Verify: store tests cover the A2/A3 re-attach (killing a stale transcript left in place), a reconnect that still sends `historyFrom` with no `held`, and table M rows M1–M5 (M1 kills "`held` replaces `historyFrom`": an old server then drops the loaded history).
- [ ] 1.4 Keep the raw fields through the page prepend in `chatHistoryPages.ts`: the page's raw order, entry origins and `seen` marks go into the held transcript, its first raw id is the start, the epoch is refreshed from the page reply, and `throughSequence` never moves.
  - Verify: a store test loads a page whose first entry merges several raw events, resumes a reopen, then loads the next page; it asserts the raw start id as `held.startId` and no skipped or duplicated entry, and kills the mutant that uses the first entry id as the start.
- [ ] 1.5 Add property P2 (seed `0x5eed`, 500 declared cases under `propertyCases`).
  - Verify: it kills the trim by entry id instead of `entryOrigin`, resume over a replaced memo, and the removal of R11.
- [ ] 1.6 Add production wiring test OW1 through `ChatConnections` and a real `ChatSessionManager` over a fixture transcript, including an expanded reopen (R9), the M1 and M3 attaches, and a plain reconnect `historyFrom` older than the budgeted start.
  - Verify: it kills the attach handler dropping `held`, the skipped epoch check, and a client that stops sending `historyFrom` beside `held`.

## 2. Archived memo release (D4)

- [ ] 2.1 Add `noteWatched` calls in `ChatConnections` on attach, detach and connection close. Add the per-session release timer (new file beside the manager) armed on watched-to-unwatched, on archive while unwatched, and on memo population for an unwatched archived chat, with the table L re-check, an injectable scheduler, and the ten-minute deadline. At the fire, replay the source transiently and release only when the replay succeeds and equals the memo event by event, re-checking table L after the await; otherwise keep the memo whole and unarmed until the next arming event.
  - Verify: table L rows L1–L9 are committed verbatim. L2 kills "watched chat released"; L3 and L4 kill "driver or load ignored"; L6 binds release to eviction (the memo is gone and the next attach replays equal entries under a fresh `historyEpoch`); L7 kills "live-only entries released"; L8 kills "retryable memo released"; L9 kills "a memo populated by a cancelled attach is never timed"; L10 and L11 kill "release without a verified replay" (a deleted or rewritten source); L12 kills "no re-check after the verification await"; L13 pins the cold-chat behaviour once a released chat's source is lost.
- [ ] 2.2 Test a released chat end to end: restore shows its earlier conversation once followed by new turns; a memo holding live-only entries is kept and still shown; search finds its text and the tool-payload route serves a withheld payload without repopulating the memo; a non-archived chat is never released.
  - Verify: each test kills, respectively, skipped eviction, release despite live-only entries, a read that returns nothing or reloads the memo, and a release of a live chat.
- [ ] 2.3 Add production wiring test OW3 (hand-advanced scheduler, through `ChatConnections` and the manager), including the cancelled attach whose load populates the memo after the detach, and a fixture transcript deleted after its memo loaded (L10).
  - Verify: it kills `noteWatched` never called, population never arming the timer, and the verification replay skipped (L10 then shows the unavailable notice instead of the memo).

## 3. Close-out

- [ ] 3.1 Update `docs/architecture/chat.md` and `AGENTS.md` with the held resume and the memo release, and add `docs/recovery-matrix.md` rows for the resume's full-snapshot fallback (citing R2–R6, R10, R11) and the verified archived memo release (citing L6, L10–L12, OW3).
- [ ] 3.2 Measure a cold reopen against a resumed reopen on the busiest real chat: bytes on the wire and switch time.
- [ ] 3.3 Run `bun run check` on the clean committed tree, and map each oracle id (R, A, M, L, P2, OW1, OW3) to its test title in the result.
