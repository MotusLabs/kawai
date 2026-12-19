# Tasks

## 1. Shared classification, line references and denylist

- [ ] 1.1 Add `src/shared/localLinks.ts` with `classifyHref`,
  `splitLineReference`, `linkTargets` (the hast `a` hrefs of unified +
  remark-parse + remark-gfm + remark-rehype with `allowDangerousHtml`, D1)
  and `isDeniedPath` with the D5 defaults as data; add
  `src/server/chat/protectedLocations.ts` composing the configured
  locations from the existing resolvers in either database mode, as one
  snapshot per request that fails whole when a resolver throws (D5);
  export `resolveDbPath` from `db.ts`; declare `remark-rehype` as a
  direct dependency pinned to the locked 11.1.2. Verify:
  `bun run test src/shared/__tests__/localLinks.test.ts` passes, and
  `bun install --frozen-lockfile` adds no package. Also export the
  read-only `logFileTarget()` from `logger.ts` (D5): the absolute
  load-time sink target, or `null` when console-only.
- [ ] 1.2 Commit tables C (C1–C19), L (L1–L13) and D (D1–D54) verbatim as
  table-driven tests, one test per row titled with its oracle id, D21–D54
  on the stated fixtures through `protectedLocations()`, with the
  environment, `KAWAI_CHAT_ENV` text and catalog file passed through
  `parseChatProviderEnv`, `effectiveChatEnv` and `parseCatalogValue`; D23
  also asserts the catalog parser's refusal of `CLAUDE_CONFIG_DIR` in a
  profile `env`. D34, D42 and D47–D54 run in a child `bun` process with
  an explicit `env` that loads the real `logger.ts`, and assert the
  selected destination as well as the verdict. Verify (V1): each row
  passes and these mutants
  each fail at least one named row: `file:` dropped from the local forms
  (C8), the line grammar accepting `:0` (L7), a prefix match instead of a
  segment match (D4, D6, D13), the `groups/` exception dropped (D3), the
  `groups/` exception applied to every rule (D47, D49, D50), the Claude
  directory from the process env only (D22), Codex homes
  limited to the default and `CODEX_HOME` (D26, D27), and the explicit
  data directory protected whole (D33, D40), the log entry from
  `config.logFile` (D47), and an accessor that rereads `LOG_FILE` (D52).
  Record each mutant's failing
  titles.

## 2. Bounded reader

- [ ] 2.1 Add `src/server/chat/linkedFileReader.ts` (`readLinkedFile`, D4
  steps 1–6) with the test-only `onLexicalChecked`, `onOpened`,
  `readProcLink` and `readAt` seams and an injected `protectedLocations`.
  Verify: table F (F1–F22) as
  table-driven tests on real files under a private temporary directory
  pass, F8 with a 2 s guard, and F20 totals the bytes its recording
  `readAt` returned.
- [ ] 2.2 Kill the V3 mutants: the kernel-path denylist check removed (F11,
  F16), the ` (deleted)` check removed (F17), a realpath fallback on a
  `/proc` failure (F12), `O_NONBLOCK` removed (F8 times out), a cut that is
  not on a character boundary (F4), a NUL check over bytes past the limit
  (F18), a whole-file read cut afterwards (F20), a resolver failure
  falling back to the defaults (F21), and a second snapshot for the
  descriptor check (F22). Add property P3 (seed `0x11F11E7`, 200 cases, through
  `propertyCases`). Verify: P3 passes, and the kernel-check mutant fails
  it.

## 3. Route and manager lookup

- [ ] 3.1 Add `ChatSessionManager.getLinkedFile` (D3 steps 1–4, with the
  event lookup shared with `getToolOutput`) and
  `src/server/routes/chatLinkedFile.ts`, mounted in `bootstrap.ts` beside
  the tool-output route. Verify: table R (R1–R17) passes through the
  bootstrap app with a reader spy and a recording `protectedLocations`,
  the R3–R11, R16 and R17 responses have byte-identical bodies and
  identical headers (no 400 status), and R17's cold lookup replays a
  synthetic stored transcript with zero snapshot and reader calls.
- [ ] 3.2 Kill the V2 mutants: the event-type check removed (R6, R7),
  `includes` on the raw text instead of `linkTargets` (R8), the mount
  removed (W1: R1 and R3), an event lookup that crosses sessions (R5), and
  the protection snapshot taken before the gate (R17).
  Add property P1 (seed `0x11F11E5`, 400 cases). Verify: P1 passes, and a
  `linkTargets` that skips reference links fails R12 (V4).

## 4. Client chips, Open and reader

- [ ] 4.1 Change `Markdown.tsx` (D2): without resolvers, a `urlTransform`
  that keeps only local `a` `href` values and returns
  `defaultUrlTransform` for everything else; with resolvers, today's
  transform and `a` override; a default `a` that renders `LocalPathChip`
  for local hrefs; and the optional `onOpenLocalLink` prop. Add
  `localLinkSpans` and `PeerBodyText` for peer bodies. Verify: the
  existing `Markdown.test.tsx` stays green; tables U (U1–U8) and S
  (S1–S10) pass as table-driven tests; A3 tests pass for assistant and
  command-output rows and the session preview. These mutants each fail a
  named row: the unscoped transform (U4), the local exception with
  resolvers (U6), and a peer body rendered through `Markdown` (S2, S4).
- [ ] 4.2 Record in `chatTranscript.ts` whether an entry's newest merged
  event was an `assistant_text`, and pass `onOpenLocalLink` from
  `ChatMessages.tsx` only for such entries, bound to the session and that
  event id. Verify (A4, W2): a rendered transcript test asserts the
  request URL's `event` and `href`, and these mutants each fail it: Open
  on a peer row, the first event id sent instead of the newest, and Open
  on a delta-only entry.
- [ ] 4.3 Add `LinkedFileReader.tsx` (D6): dialog, path, line reference,
  Copy, Reload, Close and Escape; Markdown rendered without
  `onOpenLocalLink`, with the `img` override that renders inert
  placeholders, and with the block-tagging plugin, the top-level
  overrides in `Markdown.tsx` forwarding `data-source-start` and
  `data-source-end` (the table to its wrapper) only under the reader's
  prop, and the D6 target rule;
  text with line numbers and the marked, scrolled line or range; the
  refusal reasons in words. Verify (A7, V5): component tests pass,
  including table N (N1–N11) on its synthetic fixtures through the
  production `Markdown`, asserting the marked top-level DOM elements and a
  recording `scrollIntoView`. These mutants each fail one: `onOpenLocalLink`
  passed to nested Markdown, `<img>` rendered (a request-recording test
  sees a fetch), the no-block rule taking the previous block (N3), marking
  only overlapping blocks (N3, N10), and an override dropping the source
  attributes (N1, N2, N4, N5, N11).
- [ ] 4.4 Add property P2 (seed `0x11F11E6`, 200 cases, with unused
  definitions, undefined references, shared definitions and destinations
  `normalizeUri` changes): the local hrefs the rendered chat Markdown hands
  its `a` override equal the local subset of `linkTargets`. Verify: it
  passes, and these mutants each fail it: a `urlTransform` that re-encodes
  local hrefs, and a `linkTargets` over raw mdast URLs plus every
  definition.

## 5. Spec coverage, docs and end-to-end

- [ ] 5.1 Annotate a test for every scenario of the
  `chat-local-file-links` and `chat-sessions` deltas with
  `// @covers: <capability> › <requirement> › <scenario>`. Verify:
  `scripts/__tests__/specCoverageGuard.test.ts` passes, and every scenario
  name appears in an annotation.
- [ ] 5.2 Add the "Chat local file links" bullet to
  `docs/architecture/chat.md` (classification, mention gate, denylist,
  reader bounds) and name the route in `AGENTS.md`. Verify: a reviewer can
  find each of the four items; the `@reads` guard passes.
- [ ] 5.3 Add `tests/e2e/chat-local-file-links.spec.ts` on the fixture chat
  (V6): a 390×844 Open of a `.md` link shows the rendered document full
  screen; at desktop width a `.ts:3` link shows line 3 marked; after the
  file is deleted, Reload shows "no longer exists"; the page URL never
  becomes the local path. Verify: `bun run build && bun run test:e2e
  tests/e2e/chat-local-file-links.spec.ts` passes with an empty HOME.
- [ ] 5.4 Run `bun run check` on the clean committed tree. Verify: it
  records a pass. The result maps every oracle id (C1–C19, L1–L13,
  D1–D54, R1–R17, F1–F22, U1–U8, S1–S10, N1–N11, P1–P3, W1–W2) to a test
  title and the mutant it kills.
