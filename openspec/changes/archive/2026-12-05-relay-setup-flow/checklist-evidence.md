# Checklist evidence

The tests behind each ticked item of `tasks.md`, reconciled at the archive
(task-7ce811c6) against the landed tree of PR #485 (merge `169519ea`). Every
title below is a literal test title in the named file, and the accepted
result `result-af95ce70` cited it for that item. Receipts, the mutant
campaign and the verification records are in `verification.md`.

## 1. Setup write path and provider editor

### 1.1 Design challenge

No test applies.

### 1.2 Catalog-edit API

9 tests.

- `src/server/__tests__/catalogEdit.test.ts`
  - `SW1 malformed base URL: refused whole naming baseUrl; file bytes unchanged`
  - `SW2 two saves race on one stamp: the second conflicts with the current stamp; nothing partial lands`
  - `SW2 a stale stamp after an outside edit conflicts and writes no credential`
  - `SW3 a crash between the temp write and the rename keeps the previous catalog; restart leaves no temp file`
  - `SW3 a failed rename in-process removes its temp file and leaves the target unchanged`
  - `SW6 a save into an existing user file changes only the edited entry`
  - `SW2 a lock held by a live process refuses the save as a conflict; nothing is written`
  - `SW3 the startup sweep removes a dead writer temp and keeps a live writer temp`
- `src/server/__tests__/providerSetupRoutes.test.ts`
  - `SW2 through the route: a stale stamp answers 409 and overwrites nothing`

### 1.3 Replace-mode guard

8 tests.

- `src/server/__tests__/catalogEdit.test.ts`
  - `SW5 the first save previews every shipped id that stops being offered; unconfirmed writes nothing`
  - `SW5 a profiles.json-only user level is already replace mode: no preview`
  - `SW5 droppedIds resolves through the production catalog`
  - `I4 a later save that removes a model key previews it and writes nothing unconfirmed`
  - `I4 the sibling profiles.json counts: a Codex id it defines is not reported as dropped`
- `src/server/__tests__/providerSetupRoutes.test.ts`
  - `the first save lists shipped Codex ids among the dropped; default is never listed and stays offered`
  - `sibling-only: a user level holding only profiles.json is already in replace mode; its ids count, a save dropping none writes directly`
- `src/client/__tests__/providerSetup.test.tsx`
  - `SW5 the replace preview lists the dropped ids; only Confirm resubmits with them`

### 1.4 Provider editor

5 tests.

- `src/server/__tests__/catalogEdit.test.ts`
  - `SW4 a token value and a header value land in the store only; the entry holds names`
- `src/client/__tests__/providerSetup.test.tsx`
  - `SW4 one flow: names in the entry, values only in the credentials map`
  - `a conflict and a refusal are shown, naming the field`
  - `MA1/LP6 the picker marks an absent profile, shows the rejection as an alert once, and offers the editor`
  - `Settings → Chat lists the sources with the rejection alert and offers the editor`

### 1.5 Checkpoint SFW1 and SW2 through the real routes

6 tests.

- `src/server/__tests__/providerSetupRoutes.test.ts`
  - `the saved provider is offered; values only in the store; the user level is in effect`
  - `SW2 through the route: a stale stamp answers 409 and overwrites nothing`
  - `startup clears a dead holder lock and its staging files, and keeps a live writer staging file`
  - `startup leaves a live holder lock in place, and a save meanwhile answers 409 without writing`
  - `a save that finds a dead holder lock clears it, saves, and releases the lock`
- `src/server/__tests__/oneFlowSetup.test.ts`
  - `the saved entry and imported values carry a created session to the relay with the bound header`


## 2. Source listing, preview, rejection routing

### 2.1 Source listing on the profiles payload

5 tests.

- `src/server/__tests__/providerSetupRoutes.test.ts`
  - `LP1 a project catalog file failing validation is named with its full reason; other profiles stay offered`
  - `the listing marks replace mode and the user tier`
- `src/client/__tests__/providerSetup.test.tsx`
  - `LP1/LP6 a rejected file renders as an alert with its reason and supported setting`
  - `MA1/LP6 the picker marks an absent profile, shows the rejection as an alert once, and offers the editor`
  - `helpers: a rejected file's reason is not repeated as a warning; the mark text`

### 2.2 Remaining listing scenarios

3 tests.

- `src/server/__tests__/providerSetupRoutes.test.ts`
  - `LP2 a variable only the store provides is listed as set, source store (never the raw seed)`
  - `LP3 a migration skip is listed naming the variable`
  - `LP4 a launch-env entry under a registered name is listed with the supported setting`

### 2.3 Preview endpoint and dialog

5 tests.

- `src/server/__tests__/profilePreview.test.ts`
  - `LP7 a nearer layer overriding a field shows the winning layer and warns`
  - `LP8 no credential or header value appears anywhere in the preview payload`
  - `LP9 an empty bound header variable is marked missing; creation stays available`
  - `an unknown profile is refused by name; a Codex profile previews its runtime only`
- `src/client/__tests__/providerSetup.test.tsx`
  - `LP9 the preview marks a missing header and shows the wire model, warning, and catalog mark`

### 2.4 P5 generated test and SFW2

2 tests.

- `src/server/__tests__/profilePreview.test.ts`
  - `seeded catalogs × profiles × paths: every non-credential field equals the production composition (100 cases)`
  - `every non-credential field equals what creation hands the runtime`

### 2.5 Rejection messages

3 tests.

- `src/server/__tests__/providerSetupRoutes.test.ts`
  - `LP5 a catalog setting ANTHROPIC_CUSTOM_HEADERS names the headers field and the credential store`
- `src/client/__tests__/providerSetup.test.tsx`
  - `LP1/LP6 a rejected file renders as an alert with its reason and supported setting`
  - `MA1/LP6 the picker marks an absent profile, shows the rejection as an alert once, and offers the editor`


## 3. Connection test through the real launch path

### 3.1 Connection test module

4 tests.

- `src/server/__tests__/connectionTest.test.ts`
  - `CT1 argv, env, settings, executable, and model equal creation's composed structures`
  - `CT7 a headers-only profile with its header variable set runs without a token gate`
  - `CT8 a missing declared token refuses before anything spawns, despite a header and a host login`
- `src/server/__tests__/connectionTestComposed.test.ts`
  - `the fake CLI receives creation's environment, model, and settings; the class is success`

### 3.2 Lifecycle

5 tests.

- `src/server/__tests__/connectionTest.test.ts`
  - `CT2 a relay that never answers: at the budget the group is killed and reaped; class timeout`
  - `CT3 a success reaps the group and leaves nothing behind but the fake's own record`
  - `CT3 a recovered retry and a subagent failure do not outrank the reply: class success`
  - `CT5 a second test for the same provider while one runs is busy, not queued`
  - `D9-12 a cancelled test reaps and reports cancelled`

### 3.3 Purity

4 tests.

- `src/server/__tests__/connectionTest.test.ts`
  - `CT4 a 429 with a stated reset reports the limit class and the reset`
  - `CT4 a 402 reports the credit class; a 403 with rate_limit is a limit too`
- `src/server/__tests__/connectionTestComposed.test.ts`
  - `seeded outcomes leave rows, events, and wire logs unchanged (100 cases)`
  - `the recorder spy observes the live recorder: a session's limit failure on the same manager records once`

### 3.4 Codex scope

2 tests.

- `src/server/__tests__/connectionTest.test.ts`
  - `CT6 a Codex profile is not supported, its login check still runs, nothing spawns`
- `src/client/__tests__/providerSetup.test.tsx`
  - `the test card shows the class, evidence, and reset; Codex shows not supported`

### 3.5 Redaction before every sink

10 tests.

- `src/server/__tests__/connectionTest.test.ts`
  - `CT9 a relay echoing the token and header value: the card and output show them redacted`
  - `CT9 a spawn exception embedding the environment carries no credential value`
  - `CT9 short credential values (1-3 characters) echoed by the relay never reach the card`
  - `CT9 the output cap never leaves a fragment of a token echoed on stderr, at every cut offset`
- `src/server/__tests__/connectionRedactor.test.ts`
  - `seeded unshaped sentinels split across chunks and overlapping never survive (200 cases)`
- `src/server/__tests__/connectionTestByteModel.test.ts`
  - `seeded multibyte, chained, nested, and short values at every byte split and end never reach the card (200 cases)`
- `src/server/__tests__/connectionRedactorEscapes.test.ts`
  - `seeded values with special characters, echoed through nested encoders, never reach the stream, tail, or text at any split or end (200 cases)`
- `src/server/__tests__/connectionTestComposed.test.ts`
  - `a plain 403 echo: a backslash, quote, or tab value is unreadable at every decode level; plain values stay redacted output`
  - `a json 403 echo: a backslash, quote, or tab value is unreadable at every decode level; plain values stay redacted output`
- `src/server/__tests__/connectionTestCapture.test.ts`
  - `a tail cap cutting just after an escape that spells a value character still withholds the output`

### 3.6 Checkpoint SFW3 with a fake CLI on a loopback relay

3 tests.

- `src/server/__tests__/connectionTestComposed.test.ts`
  - `the fake CLI receives creation's environment, model, and settings; the class is success`
  - `seeded outcomes leave rows, events, and wire logs unchanged (100 cases)`
- `src/server/__tests__/connectionTest.test.ts`
  - `CT2 a relay that never answers: at the budget the group is killed and reaped; class timeout`


## 4. Classifier and live classification

### 4.1 Ordered D9 rule list

10 tests.

- `src/server/__tests__/connectionDiagnostics.test.ts`
  - `every seeded cell matches exactly the reference class (400 cases)`
  - `D9-8 prose "Failed to authenticate" with a served list reads auth-unknown; the list is a note only`
  - `D9-1 the gate refusal wins before any request outcome, whatever header or login resolves`
  - `D9-7 a 403 with a documented virtual-key type shows that evidence`
  - `D9-9 each schema-valid 400/405/409/422 reads relay-error with the response shape`
  - `header gaps ride beside any class; the documented table has one class per type`
  - `I2 evidence names only allowlisted types: an unlisted relay type is never echoed`
  - `a timeout at the process-kill boundary stays timeout, whatever partial output raced the kill`
  - `a cached list that expires mid-test is no longer evidence: the note says not consulted`
- `src/server/__tests__/connectionTest.test.ts`
  - `D9-11 a header value with a line break refuses composition, naming the header only`

### 4.2 P4 in both contexts

7 tests.

- `src/server/__tests__/connectionDiagnostics.test.ts`
  - `seeded rows through the classifier in both contexts (200 cases)`
  - `the package predicate outputs are unchanged for the limit rows`
  - `a relay 403 without a limit class is a diagnostic in the live context`
  - `a 403 with rate_limit is a limit: no live diagnostic applies`
  - `429 and 402 stay limits, never connection diagnostics`
- `packages/agent-runtime/__tests__/claudeFailureEvidence.test.ts`
  - `a limit-shaped 403 keeps its limit event exactly as before, and its evidence rides along`
- `src/server/__tests__/liveFailureDiagnostic.test.ts`
  - `a limit-shaped 403 keeps its limit event and carries no class`

### 4.3 Runtime evidence fields on the package error event

5 tests.

- `packages/agent-runtime/__tests__/claudeFailureEvidence.test.ts`
  - `assistant and retry evidence carry the class`
  - `a 403 with a documented body: the error event and the result carry status, class, and type; no limit event`
  - `an api_retry 403 then a failed result: the retry evidence rides on the error event`
  - `the failed assistant message wins over an earlier retry; a failure without frames has no evidence`
  - `a retry the request recovered from is not the turn's evidence; a subagent's failure is never the turn's`

### 4.4 Live classification on the transcript error row

10 tests.

- `src/server/__tests__/liveFailureDiagnostic.test.ts`
  - `a 403 with a documented restriction type: virtual-key-restriction on the row, no limit event`
  - `a prose-only 403 reads auth-unknown; the credential value in the text is redacted`
  - `a limit-shaped 403 keeps its limit event and carries no class`
- `src/server/__tests__/runtimeEventsDiagnostic.test.ts`
  - `a 403 with a documented restriction type carries virtual-key-restriction`
  - `a prose-only 403 carries auth-unknown`
  - `a limit-shaped failure carries no class (the limit path owns it); no evidence is the old row`
  - `the spawn context redacts the message and the evidence; the list note rides along`
- `src/client/__tests__/providerSetup.test.tsx`
  - `a classified error row shows the class and evidence; an unclassified one stays as before`
- `src/server/__tests__/liveFailureComposed.test.ts`
  - `a failed turn after a successful one reads the primed cache; a later rotation's list never reaches it`
  - `a spawn whose generation has no cached list carries no list evidence (a stale generation's list is not used)`


## 5. Model availability

### 5.1 Models-list adapter

7 tests.

- `src/server/__tests__/modelsList.test.ts`
  - `MA2 an error, a redirect, or a timeout is unknown: no mark, the preview notes catalog unavailable`
  - `MA3 truncated, malformed, more than 10 pages, or more than 10,000 ids is unknown`
  - `MA5 a base URL with a path queries {base URL}/v1/models with the path preserved`
  - `a complete paginated list is listed`
  - `the list request carries the token as the CLI sends it and the bound headers`
  - `MA3 a page whose pagination flag is not a boolean marks nothing in the picker`
- `src/server/__tests__/connectionTestComposed.test.ts`
  - `MA2 a failing list marks nothing and creation still succeeds`

### 5.2 Availability cache key and TTLs

4 tests.

- `src/server/__tests__/modelsList.test.ts`
  - `MA6 a store change and a catalog (header) change each miss the cache`
  - `MA7 the same provider under a different project layer keeps a separate entry`
  - `TTL: a listed result expires after 5 minutes, an unknown after 60 seconds`
- `src/server/__tests__/connectionTestComposed.test.ts`
  - `MA1 a complete list lacking the wire ID marks the profile; MA6 a store change misses the cache`

### 5.3 Wire-ID comparison and picker marks

6 tests.

- `src/server/__tests__/modelsList.test.ts`
  - `MA1 a complete list lacking the wire ID marks that profile only; the request used the composed credentials`
  - `MA4 a tier alias is checked as its resolved wire ID, never the raw label`
  - `MA3 a page whose pagination flag is not a boolean marks nothing in the picker`
- `src/server/__tests__/connectionTestComposed.test.ts`
  - `MA1 a complete list lacking the wire ID marks the profile; MA6 a store change misses the cache`
- `src/client/__tests__/providerSetup.test.tsx`
  - `MA1/LP6 the picker marks an absent profile, shows the rejection as an alert once, and offers the editor`
  - `MA2 a failed or malformed availability read marks nothing`


## 6. Final validation

### 6.1 Affected existing workflows

3 tests.

- `src/client/__tests__/newSessionAgentLabel.test.tsx`
  - `UI1: agent option has provider-neutral text and preserves its value`
- `src/server/__tests__/catalogMemo.test.ts`
  - `K1: another project path under the same .kawai directories shares one resolution`
- `src/server/__tests__/recoveryMatrix.test.ts`
  - `every row names an existing test file and exact title, or a gap with its reason`

### 6.2 Documentation

No test applies.

### 6.3 Final campaign

No test applies.

### 6.4 Sync and archive after review

1 test.

- `scripts/__tests__/specCoverageGuard.test.ts`
  - `every annotation resolves, sits above a test, and archives are covered`
