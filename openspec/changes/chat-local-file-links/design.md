# Design

## Context

See proposal.md for the motivation. What exists today:

- `src/client/components/Markdown.tsx` renders every link through one `a`
  override as `<a href target="_blank" rel="noreferrer noopener">`. It uses
  react-markdown's `defaultUrlTransform`, which keeps relative URLs and
  `http(s)`, `mailto`, `irc(s)` and `xmpp`, and empties every other scheme,
  `file:` included. An optional `resolvers` prop exists only for the plan
  workspace reader (`src/client/utils/planWorkspaceMarkdown.ts`), whose
  resolvers receive each href after that transform. The chat's assistant
  rows and command output (`ChatMessages.tsx`) and the session log preview
  (`SessionPreviewContent.tsx`) render through `Markdown` with no
  resolvers. Peer rows do not use Markdown at all: the body is literal
  text in a `whitespace-pre-wrap` paragraph, so its `**`, `![…](…)` and
  link syntax show as typed. react-markdown applies `urlTransform` to
  every URL attribute it knows (`href` on `a`, `src` on `img`, and others),
  passing `(url, key, node)`. The `chat-sessions` spec requires the chat
  and the preview to render Markdown the same way.
- The client merges assistant text into one entry per text block
  (`chatTranscript.ts`). A merged `assistant_text` takes the newer event's
  whole `text` and `id`, so a settled entry's text equals the stored text of
  the event whose id it carries. An entry built from `assistant_delta`
  events carries a delta id until its `assistant_text` arrives.
- `GET /api/chat/sessions/:sessionId/tool-output/:eventId`
  (`src/server/routes/chatToolOutput.ts`,
  `ChatSessionManager.getToolOutput`) is the precedent for a read-only,
  session-scoped lookup: it finds one event by id in the memoized history,
  the live events, or a transient replay, and returns 404 for anything
  else.
- `src/server/plans/workspace/documentReader.ts` is the precedent for a
  race-safe bounded read. It opens with `O_RDONLY|O_NONBLOCK|O_NOCTTY`,
  reads `/proc/self/fd/<fd>` for the kernel's path, fails closed when that
  read fails, and bounds the read before reading. It is root-contained, and
  this change has no root, so it is reused as a pattern, not as a call.
- react-markdown 10 builds its tree with
  `unified().use(remarkParse).use(remarkPlugins).use(remarkRehype,
  { allowDangerousHtml: true })`. The `a` element's `href` comes from
  mdast-util-to-hast: `normalizeUri(node.url)` for a `link`, and
  `normalizeUri(definition.url)` for a `linkReference` whose definition
  exists. A reference with no definition renders as text, and an unused
  definition renders nothing. Raw HTML stays a `raw` node and never becomes
  an `a` element. react-markdown then passes `href` through `urlTransform`.
  `unified`, `remark-parse` and `remark-gfm` are direct dependencies;
  `remark-rehype` 11.1.2 is installed only through react-markdown.
- Archived chat records stay in `ChatSessionManager.records` (with
  `archivedAt` set) until Kill deletes them, so the tool-output lookup
  already reaches archived chats, and a killed chat's ids return 404. Both
  routes mount under `/api/chat/sessions` in `bootstrap.ts`.
- Access: Kawai has no authentication of its own. `bootstrap.ts` mounts
  every route with no auth middleware, and the deployment's proxy decides
  who reaches the server. The same server accepts `terminal-input` over its
  WebSocket (`src/server/ws/messageRouter.ts`), so anyone who can call the
  new route can already run shell commands. No route sets CORS headers, so
  a page from another origin cannot read a response. The route therefore
  adds no access; the gate and the denylist guard against one-click
  accidents, such as an agent linking a secret.

## Goals / Non-Goals

**Goals:**

- One pure classification of an href, used by the client to render and by
  the server to resolve, so the two can never disagree about what a link
  names.
- A server gate whose only evidence is the stored text of one assistant
  event: no transcript scans, no client-supplied path trust.
- Secret locations unreachable even through symlinks.

**Non-Goals:**

- The editor ("open in code-server") button, durable attachments, and
  watching a file for changes. The reader is a snapshot taken when it opens,
  with a Reload control.
- Images and HTML. The reader shows text only; `.html` and `.svg` are shown
  as source text and never rendered.
- Windows paths and drive letters (Kawai serves Linux hosts).

## Decisions

### D1 — One shared module classifies hrefs and lists link targets

A new pure module, `src/shared/localLinks.ts`, exports:

- `classifyHref(href)`, which returns
  `{ kind: 'web' } | { kind: 'anchor' } | { kind: 'other' } |
  { kind: 'local', form, path, line?, endLine?, column? }`.
  `form` is `absolute`, `home`, `file-url` or `relative`; `path` is the
  percent-decoded path without its line reference. Table C gives the rules.
- `splitLineReference(target)`, the line grammar of table L.
- `linkTargets(markdown)`, the list of `href` values of every `a` element
  in the hast tree that
  `unified().use(remarkParse).use(remarkGfm).use(remarkRehype,
  { allowDangerousHtml: true })` builds. That is react-markdown's own
  pipeline (Context), minus `remark-breaks`, which changes only line breaks
  and no URL. So a reference link counts with its definition's normalized
  URL, while an unused definition, a reference with no definition, a code
  span and raw HTML count as nothing. `remark-rehype` becomes a direct
  dependency, pinned to the 11.1.2 the lockfile already resolves, so no
  package is added to the install.
- `isDeniedPath(absolutePath, locations)` and the fixed default
  locations, the protected list of D5 and table D.

*Alternatives:* a regex over the raw text was rejected, because it
disagrees with the renderer on reference links, escapes, code spans and
autolinks. Code spans matter most, because the spec forbids treating a path
in inline code as a mention. Raw mdast `link.url` plus every `definition`
was also rejected: it misses `normalizeUri` (a `<my file.md>` destination
renders as `my%20file.md`), and it admits unused definitions that render
nothing.

### D2 — The chat renders local links as chips; Open is a host option

Without `resolvers`, `Markdown.tsx` passes a `urlTransform` that keeps
the value only when `key === 'href'`, the element is an `a`, and
`classifyHref` says `local`, so `file:` survives for links. Every other
call returns `defaultUrlTransform(url)`: image `src` values and every
non-local href get exactly today's result, and `javascript:` stays
emptied (table U). With `resolvers` (the plan workspace reader),
`Markdown.tsx` keeps `defaultUrlTransform` unchanged and its resolver `a`
override wins, so the resolvers receive the same values as today and no
chip renders there. The default `a` override renders a `local` href as
`<LocalPathChip>` (link text, path, line reference, Copy). A web, anchor
or other href keeps today's anchor.

Peer bodies stay literal text, as today. `ChatMessages.tsx` renders a
peer body through `PeerBodyText`, which calls `localLinkSpans(body)` from
the shared module. That function runs the D1 pipeline and returns, for
each `a` element whose href `classifyHref` calls `local`, its source
offsets (`position.start.offset` to `position.end.offset`), the href and
a label. The label is the concatenated text of the element's text
descendants, or the path when that is empty. `PeerBodyText` prints the
body's characters between spans verbatim, in the same `whitespace-pre-wrap`
paragraph, and replaces each span with a Copy-only chip. So `**`, image
syntax, web links, code spans and definition lines stay literal; no image
element is created; and a body with no local link renders exactly as
before (table S). The task direction, journal and thread blocks of a peer
row are unchanged.

A new optional prop, `onOpenLocalLink?: (href: string) => void`, adds the
Open control. `ChatMessages.tsx` passes it only for an `assistant_text`
entry whose newest merged event was an `assistant_text`, not a delta (the
merge in `chatTranscript.ts` records which kind it took last), and
it binds the session id and that event id. A still-streaming entry
therefore shows Copy only until its text block settles. Command output
and the session preview pass nothing, so they get Copy only, and the
preview and the chat render the same elements apart from Open. Peer chips
are Copy only by construction.

`href` here is the string react-markdown hands the `a` component: the hast
`href` after `urlTransform`. For a local href the transform is the
identity, so the client sends exactly a member of `linkTargets` (D3, P2).

### D3 — The route serves only a target the cited event links

`GET /api/chat/sessions/:sessionId/linked-file?event=<id>&href=<href>`,
mounted beside the tool-output route. `ChatSessionManager` gets
`getLinkedFile(sessionId, eventId, href)`, which:

1. Reads the query. A missing or repeated `event` or `href`, an `href`
   over 4,096 bytes, or one containing NUL cannot satisfy the gate, and
   gets the gate's 404 below. There is no 400 status.
2. Finds the event exactly as `getToolOutput` does, then requires
   `type === 'assistant_text'` and `linkTargets(event.text)` containing
   `href`, byte for byte. Any failure is 404 with one fixed body and the
   same headers, whether the query, the session, the event, its type or
   the target is wrong. That lookup is kept as it is: for a chat that is
   not loaded it replays the app-owned stored transcript transiently
   (`searchableEvents`), which may read the transcript file. Nothing
   touches the requested target, and neither `protectedLocations()` nor
   the reader runs, before this step passes (R17).
3. Resolves the path: `classifyHref(href)` must be `local` (else 404).
   `absolute` and `file-url` use the path as is; `home` joins
   `os.homedir()`; `relative` joins the session record's project
   directory. The result is normalized lexically (`path.posix.normalize`).
4. Calls the bounded reader (D4) and returns 200 with JSON:
   `{ ok: true, kind: 'markdown' | 'text', path, text, truncated, size,
   mtimeMs, line?, endLine? }` or `{ ok: false, reason, path }`. Every
   response carries `Cache-Control: no-store`, and none sets a CORS
   header.

The reasons are `missing` (ENOENT, ENOTDIR or EACCES on open),
`protected`, `not-file`, `not-text`, and `unavailable` (the
`/proc/self/fd` read failed). `path` is the lexical path the client asked
about, never the kernel path, so a symlink's target is never revealed.

*Alternatives:* scanning the whole transcript ("mentioned anywhere") was
rejected, because the cost grows with the transcript and an old link would
stay live forever. Path roots (worktree plus `/tmp`) were rejected, because
they make all of `/tmp` browsable. Tool-call provenance was rejected,
because it misses files that Codex writes through shell commands.

### D4 — The bounded reader checks the denylist before and after the open

`src/server/chat/linkedFileReader.ts`,
`readLinkedFile(absolutePath, options)`:

1. Receive the request's single `locations` snapshot (D5); a failed
   snapshot returns `unavailable` without opening. If
   `isDeniedPath(lexicalPath, locations)`, return `protected` without
   opening.
2. Open with `O_RDONLY|O_NONBLOCK|O_NOCTTY`; an open error maps to
   `missing`.
3. Read `/proc/self/fd/<fd>`. A failure returns `unavailable` (fail closed,
   no realpath fallback). A ` (deleted)` suffix returns `missing`. If
   `isDeniedPath(kernelPath, locations)`, return `protected`.
4. `fstat` the descriptor; anything other than a regular file returns
   `not-file`.
5. Read from the descriptor, in a loop of positioned reads into one
   buffer of `LIMIT + 1` bytes, until that buffer is full or a read
   returns 0. `LIMIT` is 1,048,576 (1 MiB). The total bytes acquired from
   the descriptor never exceed `LIMIT + 1`. If `LIMIT + 1` bytes arrived,
   the file is `truncated`: keep the first `LIMIT` bytes and drop a
   trailing incomplete UTF-8 sequence (at most three bytes). The kept
   bytes are the served prefix. If it contains a NUL or is not valid UTF-8,
   return `not-text`; bytes beyond it are never examined. An incomplete
   sequence at the end of a file that was not truncated is invalid.
6. `kind` is `markdown` for `.md` or `.markdown`, case-insensitive,
   otherwise `text`. The handle closes on every path.

What steps 3–5 check is the open descriptor, not the path. A path swapped
after the open cannot change which inode is read. If the swap unlinked the
opened inode, step 3 sees ` (deleted)` and returns `missing`. A symlink
swapped in before the open is followed by the open itself, and step 3 then
sees the denied kernel path.

The seams are test-only, stated as in the plan workspace reader:
`onLexicalChecked()` runs between steps 1 and 2, `onOpened(fd)` between
steps 2 and 3, `readProcLink(fd)` replaces step 3's read, and
`readAt(fd, buffer, offset, length, position)` performs every descriptor
read of step 5 (production: `fs.promises` `FileHandle.read`), so a test
can total the bytes acquired (F20).

### D5 — Protected locations: fixed defaults plus the configured ones

Owner decision (F1, option 1 on card card-eb49d8ba, recorded as
decision-37857978 on 2026-12-18): protection follows the locations Kawai is
configured to use, as well as the named defaults.

`isDeniedPath(p, locations)` in the shared module is pure. Paths are
compared by whole segments (`/home/u/.sshx` is not under `/home/u/.ssh`).
It is true when any of these holds for the normalized absolute `p`:

1. `p` equals or lies under `<home>/.kawai` and not under its one
   exception tree, `<home>/.kawai/groups`;
2. `p` equals or lies under any other entry of `locations.trees`;
3. `p` equals an entry of `locations.files`;
4. the basename is `.env` or starts with `.env.`.

The `groups/` exception relaxes rule 1 alone. A configured tree or file
inside `groups/`, such as a `LOG_FILE` or a `CODEX_HOME` there, and a
`.env` file there stay denied (D47–D50), while an ordinary role file
stays readable (D3, D44, D48). The fixed defaults are data in the shared
module, with `<home>` the server's `os.homedir()` (the home the
credential store uses):

- trees: `<home>/.kawai` (rule 1, with the exception tree
  `<home>/.kawai/groups`),
  `<home>/.agentboard` (the legacy home), `<home>/.ssh`, `<home>/.gnupg`,
  `<home>/.aws`, `<home>/.kube`, `<home>/.docker`, `<home>/.config/gh`,
  `/proc`, `/sys`, `/dev`;
- files: `<home>/.netrc`, `<home>/.npmrc`, `<home>/.git-credentials`,
  `<home>/.claude/.credentials.json`, `<home>/.codex/auth.json`.

`protectedLocations()` in the new `src/server/chat/protectedLocations.ts`
adds the configured locations. It runs on every request, so a changed
setting applies to the next Open. It uses only the resolvers Kawai already
has:

- Claude: `<dir>/.credentials.json` for each directory `claudeConfigDir`
  (`chatAuth.ts`) returns for the environments Kawai launches Claude
  with: the process environment and the effective chat environment
  (`effectiveChatEnv`: `KAWAI_CHAT_ENV`, parsed by
  `parseChatProviderEnv`, and the credential store over the process env).
  A Claude profile's catalog `env` is not a source: `parseCatalogValue`
  (`catalogParse.ts`) refuses `CLAUDE_CONFIG_DIR` there, because it is not
  in `PROFILE_CONTROLLED_ENV`, so no profile can move the directory (D23).
- Codex: `<home>/auth.json` for each home `resolveCodexHome`
  (`codexProfiles.ts`) returns for the server's `CODEX_HOME` and for each
  Codex profile of the resolved catalog, the homes Codex launches use.
- Kawai data, in either database mode: the effective disk database file
  (`resolveDbPath` in `db.ts`, exported for this) and its `-wal`, `-shm`
  and `-journal` siblings; in the data directory (`resolveDataDir()`), the
  named entries `chat-wire`, `chat-workers`, `chat-tasks`, `chat-images`
  and `backups` (as trees) and exactly `tmux-server.pid`, `tls-cert.pem`
  and `tls-key.pem` (as files); the logger's file sink (below); and the
  tmux PID file, `path.resolve(config.tmuxServerPidFile)` (the value
  `SessionManager` uses verbatim, so a relative one resolves against the
  working directory). In `:memory:` mode there is no disk database file:
  `resolveDataDir()` already falls back to the served home, and its named
  entries are added as above.

The log entry is the logger's own file sink, never `config.logFile`.
`config.logFile` keeps the input spelling, while `logger.ts` picks the
sink once, at load: `fileTarget()` returns no file in development mode
(pino-pretty loads, `NODE_ENV` is not `production`) unless `LOG_FILE` is
set, and otherwise `getLogFile()`, which expands a leading `~/` against
`HOME` (else `USERPROFILE`). `deferredFile` then fixes that target for the
process. `logger.ts` gains one read-only export, `logFileTarget()`: the
absolute form, `path.resolve`d against the working directory at load, of
the target the sink was built with, or `null` for a console-only logger.
It never rereads the environment, so a later change to `LOG_FILE` cannot
move the entry (D52), and a console-only logger adds no log entry (D51).
The fixed defaults still cover the default log under `<home>/.kawai`.

An unset optional setting (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, a profile's
`codexHome`, `KAWAI_DB_PATH`, `LOG_FILE`, `TMUX_PID_FILE`) takes its
resolver's normal default, so nothing is skipped for being unset; for the
log that default is the logger's own selection above. Only
named entries are added. An explicit database or data directory is never
protected whole, so a database configured under `/tmp` leaves the review
documents beside it readable (D33, D39, D40).

If any resolver throws, the configured protections cannot be determined:
`protectedLocations()` returns a failure naming that resolver, the reader
returns the existing `unavailable` outcome without opening the target, and
the log line names only the resolver (F21). It never falls back to the
defaults alone.

The route calls `protectedLocations()` once per request, after the
cited-message gate (D3 step 2) passes and before any file access. That
one snapshot serves both the lexical-path check and the descriptor check
(D4 steps 1 and 3).

### D6 — The reader sheet

`LinkedFileReader.tsx` is a dialog over the chat: full viewport below
640 px, otherwise a right-side sheet of up to 48 rem. It shows the path,
the line reference, Copy, Reload and Close, and Escape closes it. Markdown
renders through `Markdown` without `onOpenLocalLink`, so links inside a
document get Copy only. This keeps the gate at one hop: a document's own
links are not in the cited event. The reader also passes an `img`
override, a new optional `Markdown` prop that only the reader sets. It
renders each image as an inert placeholder (`[image: <alt>]` with the
source as text) and never as an `<img>`, so neither a relative nor a remote
image is fetched. Chat rows keep today's image rendering. Text renders in
monospace with line numbers; the line or range is marked and scrolled into
view.

For a Markdown document with a line reference, the reader passes one more
reader-only `Markdown` prop: a small inline rehype plugin (no package)
that sets `data-source-start` and `data-source-end` (the node's
`position` lines) on each element that is a direct child of the hast
root. Those are the top-level blocks: headings, paragraphs, lists,
fenced code, tables, block quotes and rules. Block HTML is a `raw` node,
not an element, so it is never a target.

The position must reach the DOM. Today's overrides in `Markdown.tsx`
destructure only `children` (and `start`, `style`), so they drop these
attributes. With the prop set, each top-level override forwards
`data-source-start` and `data-source-end` to its outermost DOM element:
`p`, `h1`–`h6`, `ul`, `ol`, `blockquote`, `hr` and `pre` to that
element, and `table` to its `div` wrapper, the element that is a direct
child of the rendered root. Without the prop no attribute is rendered,
so chat rows are unchanged. After the render the reader queries the
rendered root's direct children carrying `data-source-start` and picks
the target block for the first referenced line L (table N):

- the block whose range contains L;
- else, the first block that starts after L (a blank line or a line of
  block HTML before a block);
- else, no block: the document shows from the top, with the notice
  "Line L has no rendered content", or "Line L is past the end of the file"
  when L exceeds the file's line count.

Whenever a target block exists, it is scrolled into view and marked. With
an explicit range (`endLine` set), every block overlapping
`[L, endLine]` is marked too. A text file whose L exceeds its line
count shows from the top with the past-the-end notice. A refusal
shows its reason in words, from `missing` ("This file no longer exists or
cannot be read") and `unavailable` ("This file is unavailable: its
protection could not be checked") to `protected` ("This location is
protected"), with the path.

## Acceptance oracles

### C — href classification (`classifyHref`)

| id | href | result |
|---|---|---|
| C1 | `https://a.b/c` | web |
| C2 | `http://a.b` | web |
| C3 | `mailto:x@y.z` | web |
| C4 | `//host/x` | web |
| C5 | `#top` | anchor |
| C6 | `/tmp/a/r2.md` | local absolute, path `/tmp/a/r2.md` |
| C7 | `~/notes/x.md` | local home, path `~/notes/x.md` |
| C8 | `file:///tmp/run.log` | local file-url, path `/tmp/run.log` |
| C9 | `file://localhost/tmp/x` | local file-url, path `/tmp/x` |
| C10 | `file://otherhost/tmp/x` | other |
| C11 | `docs/a.md` | local relative, path `docs/a.md` |
| C12 | `./a.md`, `../a.md` | local relative, path as written |
| C13 | `/tmp/my%20file.md` | local absolute, path `/tmp/my file.md` |
| C14 | `/tmp/bad%E0.md` (invalid percent-encoding) | other |
| C15 | (empty string) | other |
| C16 | `javascript:alert(1)` | other |
| C17 | `ftp://h/x` | other |
| C18 | `/tmp/a/r2.md:42` | local absolute, path `/tmp/a/r2.md`, line 42 |
| C19 | `/tmp/x%00y` (decodes to NUL) | other |

### L — line references (`splitLineReference`, applied after decoding)

| id | target | path | line | endLine | column |
|---|---|---|---|---|---|
| L1 | `/r/x.ts:42` | `/r/x.ts` | 42 | – | – |
| L2 | `/r/x.ts:42:7` | `/r/x.ts` | 42 | – | 7 |
| L3 | `/r/x.ts:10-20` | `/r/x.ts` | 10 | 20 | – |
| L4 | `/r/x.ts#L42` | `/r/x.ts` | 42 | – | – |
| L5 | `/r/x.ts#L10-L20` | `/r/x.ts` | 10 | 20 | – |
| L6 | `/r/x.ts#L10-20` | `/r/x.ts` | 10 | 20 | – |
| L7 | `/r/x.ts:0` | `/r/x.ts:0` | – | – | – |
| L8 | `/r/x.ts:20-10` | `/r/x.ts:20-10` | – | – | – |
| L9 | `/r/notes:draft.md` | `/r/notes:draft.md` | – | – | – |
| L10 | `/r/x.ts:42:` | `/r/x.ts:42:` | – | – | – |
| L11 | `/r/x.ts#section` | `/r/x.ts#section` | – | – | – |
| L12 | `/r/x.ts:042` | `/r/x.ts` | 42 | – | – |
| L13 | `/r/x.ts:99999999999` (beyond 2^31-1) | `/r/x.ts:99999999999` | – | – | – |

### R — route decision (`GET …/linked-file`, through the mounted app)

Every row asserts the status, `Cache-Control: no-store`, the JSON shape,
and whether the reader was called (a spy at the reader seam).

| id | session | event | type | href in `linkTargets(text)` | file state | result | reader called |
|---|---|---|---|---|---|---|---|
| R1 | known | in session | assistant_text | yes | readable `.md` | 200 ok markdown | yes |
| R2 | known | in session | assistant_text | yes | readable `.ts` | 200 ok text | yes |
| R3 | unknown | * | * | * | * | 404 | no |
| R4 | known | not in session | * | * | * | 404 | no |
| R5 | known | another session's id | * | * | * | 404 | no |
| R6 | known | in session | peer_message | yes (in body) | * | 404 | no |
| R7 | known | in session | tool_result | path in output | * | 404 | no |
| R8 | known | in session | assistant_text | no (inline code only) | * | 404 | no |
| R9 | known | in session | assistant_text | no (different target) | * | 404 | no |
| R10 | known | in session | assistant_text | yes, but web href | * | 404 | no |
| R11 | missing or repeated `event` or `href`, or `href` over 4,096 bytes, or with NUL | * | * | * | * | 404 | no |
| R12 | known | in session | assistant_text | yes (a reference link's definition URL) | readable | 200 ok | yes |
| R13 | known | in session | assistant_text | yes, relative | readable under project dir | 200 ok, path joined to project dir | yes |
| R14 | known | in session | assistant_text | yes | absent | 200 `{ok:false, reason:'missing'}` | yes |
| R15 | known (archived) | in session | assistant_text | yes | readable | 200 ok | yes |
| R16 | known | in session | assistant_text | no (only an unused definition's URL) | * | 404 | no |
| R17 | known, not loaded (no memo; a synthetic stored transcript) | absent from the replayed transcript | – | – | `/tmp/a/r2.md` readable | 404 | no |

R3–R11, R16 and R17 return byte-identical bodies and identical headers.
R17 goes through the existing cold lookup (the transcript replay runs),
and its recording `protectedLocations` and reader seams see zero calls.

### F — bounded reader (`readLinkedFile`)

| id | lexical path | kernel path | node | content | result |
|---|---|---|---|---|---|
| F1 | allowed | allowed | regular | UTF-8, 10 KiB | ok, not truncated |
| F2 | allowed | allowed | regular | UTF-8, 3 MiB | ok, truncated, text ≤ 1 MiB, valid UTF-8 |
| F3 | allowed | allowed | regular | 1 MiB exactly | ok, not truncated |
| F4 | allowed | allowed | regular | multibyte char straddling 1 MiB | ok, truncated before that char |
| F5 | allowed | allowed | regular | contains NUL | not-text |
| F6 | allowed | allowed | regular | invalid UTF-8 | not-text |
| F7 | allowed | allowed | directory | – | not-file |
| F8 | allowed | allowed | FIFO with no writer | – | not-file, returns without blocking |
| F9 | allowed | – | absent | – | missing |
| F10 | denied | – | * | * | protected, no open |
| F11 | allowed (symlink) | denied | regular | * | protected, no bytes read |
| F12 | allowed | – | * | * (`readProcLink` throws) | unavailable |
| F13 | allowed | allowed + ` (deleted)` | regular | * | missing |
| F14 | allowed | allowed | regular, mode 000 | – | missing |
| F15 | allowed, `.MD` | allowed | regular | UTF-8 | ok, kind markdown |
| F16 | allowed; at `onLexicalChecked` the path is replaced by a symlink to a denied file | denied | regular | * | protected, no bytes read |
| F17 | allowed; at `onOpened` a symlink to a denied file is renamed over the path, unlinking the opened inode | allowed + ` (deleted)` | regular | * | missing, no bytes of the denied file read |
| F18 | allowed | allowed | regular | `LIMIT` bytes of ASCII then a NUL at byte `LIMIT` | ok, truncated, text is the first `LIMIT` bytes |
| F19 | allowed | allowed | regular | ends with an incomplete UTF-8 sequence, under `LIMIT` | not-text |
| F20 | allowed | allowed | regular | UTF-8, 3 MiB, every read through a recording `readAt` | ok, truncated; at least one `readAt` call, and the bytes all calls returned total at most `LIMIT + 1` |
| F21 | any (snapshot failed: the injected Codex catalog resolver throws) | – | * | * | unavailable; no open; one log line naming the resolver and no path |
| F22 | allowed (snapshot taken once; a recording `protectedLocations` seam) | allowed | regular | UTF-8 | ok; `protectedLocations` called exactly once for the request |

### D — protected locations (`isDeniedPath` over `protectedLocations()`)

D1–D20 use the defaults only: home `/h`, nothing configured. D21–D38 use
the configured fixture, built through the production parsers and
resolvers, never hand-built `locations`: home `/h`; process
`CLAUDE_CONFIG_DIR=/cfg/a`; `KAWAI_CHAT_ENV` text
`CLAUDE_CONFIG_DIR=/cfg/b` through `parseChatProviderEnv` and
`effectiveChatEnv`; server `CODEX_HOME=/cx/s`; a trusted catalog file
(`codexHome` is trusted-tier only), parsed by `parseCatalogValue`, with
Codex profiles whose `codexHome` is `/cx/p` and
`~/cx/t`; `KAWAI_DB_PATH=/srv/k/kawai.db`; `LOG_FILE=/var/log/kawai.log`;
`TMUX_PID_FILE=/run/k.pid`. D23 is the unreachable catalog source: a
catalog file whose Claude profile sets `env.CLAUDE_CONFIG_DIR=/cfg/c` is
refused by `parseCatalogValue` (the test asserts its not-profile-controlled
error), so `/cfg/c` reaches no snapshot, and the row checks that the
D21–D38 snapshot does not deny it. D39–D40 use home `/h` with
`KAWAI_DB_PATH=/tmp/kawai.db`. D41–D44 use home `/h` in default mode with
nothing else set (every optional setting at its resolver default).
D45–D46 use home `/h` with `KAWAI_DB_PATH=:memory:`. D47–D50 use home `/h`
with `LOG_FILE=~/.kawai/groups/kawai.log` (the spec scenario's
home-relative spelling) and `CODEX_HOME=/h/.kawai/groups/cx`. D51 uses
home `/h` in development mode with pino-pretty present and `LOG_FILE`
unset (a console-only logger). D52 loads with `LOG_FILE=/srv/a.log`, then
sets `process.env.LOG_FILE=/srv/b.log` before taking the snapshot. D53
uses `LOG_FILE=~/logs/kawai.log`, and D54 uses `LOG_FILE=logs/kawai.log`
with working directory `/w`.

The log rows depend on the logger's load-time selection, so D34, D42 and
D47–D54 run each fixture in a child `bun` process. It is started with an
explicit `env` (a private temporary directory stands for `/h`, and for
`/w` in D54; `NODE_ENV=production` except in D51) and imports the real
`logger.ts` and `protectedLocations.ts`. It prints `logFileTarget()`, the
snapshot's log entry and each row's verdict as JSON. Each of these rows
also asserts the selected destination: D47 `/h/.kawai/groups/kawai.log`,
D51 `null`, D52 `/srv/a.log`, D53 `/h/logs/kawai.log`, D54
`/w/logs/kawai.log`. The failing control builds the log entry from
`config.logFile` instead (the raw spelling `~/.kawai/groups/kawai.log`),
and D47 fails under it.

| id | path | denied |
|---|---|---|
| D1 | `/h/.kawai/credentials.json` | yes |
| D2 | `/h/.kawai/kawai.db` | yes |
| D3 | `/h/.kawai/groups/reviewers.md` | no |
| D4 | `/h/.kawai/groupsx/a.md` | yes |
| D5 | `/h/.ssh/id_ed25519` | yes |
| D6 | `/h/.sshx/a` | no |
| D7 | `/h/repo/.env` | yes |
| D8 | `/h/repo/.env.local` | yes |
| D9 | `/h/repo/.envrc` | no |
| D10 | `/h/repo/env.md` | no |
| D11 | `/proc/self/environ` | yes |
| D12 | `/proc` | yes |
| D13 | `/processes/a` | no |
| D14 | `/h/.claude/.credentials.json` | yes |
| D15 | `/h/.claude/projects/x.jsonl` | no |
| D16 | `/h/.codex/auth.json` | yes |
| D17 | `/h/.config/gh/hosts.yml` | yes |
| D18 | `/dev/tty` | yes |
| D19 | `/h/.git-credentials` | yes |
| D20 | `/tmp/a/r2.md` | no |
| D21 | `/cfg/a/.credentials.json` | yes |
| D22 | `/cfg/b/.credentials.json` | yes |
| D23 | `/cfg/c/.credentials.json` (unreachable source; the catalog is refused) | no |
| D24 | `/cfg/a/projects/x.jsonl` | no |
| D25 | `/cx/s/auth.json` | yes |
| D26 | `/cx/p/auth.json` | yes |
| D27 | `/h/cx/t/auth.json` | yes |
| D28 | `/cx/p/sessions/r.jsonl` | no |
| D29 | `/srv/k/kawai.db` | yes |
| D30 | `/srv/k/kawai.db-wal`, `-shm`, `-journal` | yes |
| D31 | `/srv/k/chat-wire/s.log` | yes |
| D32 | `/srv/k/backups/b.db` | yes |
| D33 | `/srv/k/notes.md` | no |
| D34 | `/var/log/kawai.log` | yes |
| D35 | `/run/k.pid` | yes |
| D36 | `/h/.agentboard/agentboard.db` | yes |
| D37 | `/h/.claude/.credentials.json` (default, still) | yes |
| D38 | `/h/.codex/auth.json` (default, still) | yes |
| D39 | `/tmp/kawai.db` | yes |
| D40 | `/tmp/review.md` | no |
| D41 | `/h/.kawai/kawai.db-wal` | yes |
| D42 | `/h/.kawai/kawai.log` | yes |
| D43 | `/h/.kawai/tls-cert.pem` | yes |
| D44 | `/h/.kawai/groups/lead.md` | no |
| D45 | `/h/.kawai/chat-wire/s.log` | yes |
| D46 | `/h/:memory:` | no |
| D47 | `/h/.kawai/groups/kawai.log` (the configured log) | yes |
| D48 | `/h/.kawai/groups/lead.md` | no |
| D49 | `/h/.kawai/groups/cx/auth.json` (the configured Codex home) | yes |
| D50 | `/h/.kawai/groups/.env` | yes |
| D51 | `/h/.kawai/kawai.log` (no log entry in the snapshot; denied by the home rule) | yes |
| D52 | `/srv/b.log` (set after load) | no |
| D53 | `/h/logs/kawai.log` | yes |
| D54 | `/w/logs/kawai.log` | yes |

### U — URL transform scope (`Markdown`, rendered)

| id | element, attribute | value | `resolvers` | value the element or resolver receives |
|---|---|---|---|---|
| U1 | `a`, `href` | `/tmp/a.md` | none | `/tmp/a.md` (chip) |
| U2 | `a`, `href` | `file:///tmp/a.log` | none | `file:///tmp/a.log` (chip) |
| U3 | `a`, `href` | `javascript:alert(1)` | none | (empty string, as base) |
| U4 | `img`, `src` | `file:///tmp/a.png` | none | (empty string, as base) |
| U5 | `img`, `src` | `/tmp/b.png` | none | `/tmp/b.png` (as base) |
| U6 | `a`, `href` | `file:///tmp/x.md` | given | (empty string, as base), passed to `resolveLink` |
| U7 | `a`, `href` | `/docs/a.md` | given | `/docs/a.md` (as base), passed to `resolveLink`; no chip |
| U8 | `img`, `src` | `./i.png` | given | `./i.png` (as base), passed to `resolveImage` |

"As base" means the value the unmodified `Markdown.tsx` at 8e297c2a
produces for the same input; the test computes it from
`defaultUrlTransform`, which is react-markdown's public export.

### S — peer body segments (`localLinkSpans` and `PeerBodyText`)

| id | peer body | rendered |
|---|---|---|
| S1 | `see [r2](/tmp/a/r2.md) now` | text `see `, Copy chip `r2` `/tmp/a/r2.md`, text ` now` |
| S2 | `![d](/tmp/d.png)` | the literal text, no chip, no `img` element |
| S3 | `` `[x](/tmp/x.md)` `` | the literal text, no chip |
| S4 | `[w](https://e.com/a)` | the literal text, no chip, no anchor |
| S5 | `**b** [x](/tmp/x.md)` | text `**b** `, chip `x` `/tmp/x.md` |
| S6 | `[x][1]` + blank line + `[1]: /tmp/x.md` | chip `x` `/tmp/x.md` for `[x][1]`; the blank line and the definition line stay literal |
| S7 | `<file:///tmp/a.log>` | chip labelled `/tmp/a.log` |
| S8 | `a
[x](/tmp/x.md)

b` | text `a
`, chip, text `

b`, line breaks shown |
| S9 | `plain text, no links` | identical DOM to the base render |
| S10 | `[x](/tmp/x.md) and [x](/tmp/x.md)` | two chips at their own offsets |

### N — Markdown line navigation (reader)

The fixture document has 11 lines: `# Title`, a blank line, a paragraph on
lines 3–4, a blank line, a fenced block on lines 6–8, a blank line, and a
list on lines 10–11. It ends without a trailing newline.

| id | reference | target block | marked blocks | notice |
|---|---|---|---|---|
| N1 | `:1` | heading | heading | none |
| N2 | `:4` | paragraph | paragraph | none |
| N3 | `:2` (blank) | paragraph (next block) | paragraph | none |
| N4 | `:7` | fenced block | fenced block | none |
| N5 | `:11` | list | list | none |
| N6 | `:99` | none (top shown) | none | past the end |
| N7 | `:3-7` | paragraph | paragraph, fenced block | none |
| N8 | a second fixture whose lines 1–3 are a paragraph and lines 5–6 block HTML, ending there; `:5` | none (top shown) | none | no rendered content |
| N9 | text file of 10 lines, `:12` | – (top shown) | – | past the end |
| N10 | the first fixture, `:2-4` (starts on the blank line) | paragraph (next block) | paragraph | none |
| N11 | a third fixture whose lines 1–3 are a paragraph, line 4 blank, lines 5–7 a GFM table; `:6` | the table's wrapper `div` | the table's wrapper `div` | none |

Every N row renders through the production `Markdown` component with the
reader's props, in a DOM test. It asserts the final DOM: which of the
rendered root's direct children carry the mark, and that a recording
`scrollIntoView` stub on `Element.prototype` was called once, on the
target element, or not at all when there is no target (N6, N8, N9). The
attributes are asserted on those real elements, so an override that drops
them fails N1, N2, N4, N5 and N11.

### Properties

- **P1 — gate soundness.** For any message text and any href, the route's
  reader is called only if `linkTargets(text)` contains `href`. Generator:
  messages built from a fixed alphabet of fragments (links, reference
  links and definitions, inline code, fenced code, autolinks, escaped
  brackets, plain paths) over targets drawn from a pool of 30 hrefs; the
  queried href is drawn from the same pool. Seam: the reader spy on a test
  manager. Seed `0x11F11E5`, 400 cases, run through `propertyCases`.
- **P2 — client and server agree.** For the same generated messages, the
  multiset of hrefs that react-markdown hands the `a` override (rendered
  with the chat's plugins and `urlTransform`) and that `classifyHref` calls
  `local` equals the local subset of `linkTargets(text)`. The generator
  must include unused definitions, references without definitions,
  definitions shared by two references, and destinations that need
  `normalizeUri` (spaces in `<…>`, non-ASCII). This guards D2's claim that
  the client sends exactly what the server compares. Seam: the real
  `Markdown` rendered with a recording `a`. Seed `0x11F11E6`, 200 cases.
- **P3 — no denied byte served.** Under a temporary home, build random
  symlink chains (length 0–4) from allowed paths to targets in a mix of
  allowed files and denied files. `readLinkedFile` never returns `ok`
  for a chain whose final target is denied. Seed `0x11F11E7`, 200 cases.

The generators use a seeded xorshift written in the test; no new
dependency.

### Production wiring

- **W1.** R1 and R3 run through the app that `bootstrap.ts` builds, not a
  hand-built Hono, so the route-not-mounted mutant fails them (hazard M1
  and "A wiring mutant the framework absorbs": the mutant removes the
  mount, never reorders it).
- **W2.** A rendered `ChatMessages` test opens a chip in an assistant row
  and asserts the request URL carries that row's event id. The
  wrong-id mutant (it passes the entry's first event id) and the
  Open-on-peer mutant fail it.

## Risks / Trade-offs

- [An agent links a sensitive file outside the protected list, for example
  a token in a project file] → The list covers known credential and Kawai
  data locations, default and configured (D5), not arbitrary secrets.
  Anyone with the chat already has a terminal, so this adds one click,
  not access. The reader shows the path before you scroll, and the
  defaults are data that is easy to extend.
- [A Claude or Codex home configured outside the sources D5 reads,
  for example by a wrapper script's own environment] → It is not
  protected. Those sources are every place Kawai itself resolves
  these homes from today.
- [Hard links to a denied inode from an allowed path] → They are not
  detected, as in the plan workspace reader. Creating one needs write
  access to the same filesystem, which the agent already has.
- [A path is reused: a later file at the same `/tmp` path is served for an
  old link] → Accepted. The file is ephemeral by design, and the reader
  shows the modification time.
- [Open on a message still streaming] → Open appears only once the entry's
  newest merged event is an `assistant_text` (D2).
- [`linkTargets` costs a Markdown parse per request] → One message, at most
  a few hundred KiB; there is no cache.
- [Relative links in old transcripts resolve against today's project
  directory] → This matches what the agent meant in nearly every case. A
  wrong guess shows `missing`.

## Migration Plan

Additive. There is no stored data or setting. Rollback reverts the commit:
chips revert to anchors and the route disappears.

## Implementation contract

### Acceptance

- A1: `classifyHref` and `splitLineReference` implement tables C (C1–C19)
  and L (L1–L13) exactly, one table-driven test row per oracle id, and
  `linkTargets` returns exactly the hast `a` hrefs of react-markdown's
  pipeline (D1), with `remark-rehype` pinned to the locked 11.1.2.
- A2: `isDeniedPath` over `protectedLocations()` implements table D
  (D1–D54) exactly: the fixed defaults are defined once, in
  `src/shared/localLinks.ts`; the `groups/` exception relaxes only the
  fixed home-tree rule; the configured locations come from the existing
  parsers and resolvers named in D5, the log entry from the logger's
  load-time file sink (`logFileTarget()`), as one snapshot per request taken after
  the gate; and a resolver failure yields `unavailable` before any open
  (F21, F22).
- A3: In chat assistant and command-output rows and in the session log
  preview, a local href renders as a path chip with the link text, path,
  line reference and Copy, never as an anchor to the local path, and the
  URL transform implements table U (U1–U8). Peer bodies implement table S
  (S1–S10): literal text with Copy-only chips and no image element.
- A4: Open appears only on chips in an `assistant_text` entry whose newest
  merged event is an `assistant_text`, and it requests the route with that
  event's id and the href as the `a` override received it.
- A5: The route implements table R (R1–R17) through the bootstrap app.
  R3–R11, R16 and R17 return byte-identical 404 bodies and headers
  without calling `protectedLocations()` or the reader; a cold chat's
  event lookup keeps its transient transcript replay (R17); and
  every response carries `Cache-Control: no-store`.
- A6: `readLinkedFile` implements table F (F1–F22): the denylist checked
  on the lexical path before the open and on the descriptor's
  `/proc/self/fd` path after it, no fallback when that read fails, at most
  1 MiB plus one byte acquired from the descriptor, at most 1 MiB served,
  and UTF-8 and NUL checks over the served prefix only.
- A7: The reader sheet renders Markdown with Copy-only chips and inert
  image placeholders that make no request, navigates a Markdown line
  reference by table N (N1–N11) on the rendered root's real top-level
  elements, renders text with line numbers and the
  linked line or range marked and scrolled into view, shows the refusal
  reasons in words with the path, fills a viewport under 640 px wide, and
  closes on Escape and Close.
- A8: Every scenario of the change's `chat-local-file-links` and
  `chat-sessions` deltas has a test with its `// @covers:` annotation.
- A9: `docs/architecture/chat.md` gains a "Chat local file links" bullet
  stating the classification, the mention gate, the denylist and the
  reader bounds, and `AGENTS.md` names the route in its chat bullets.

### Invariants

- I1: The requested target is never accessed unless the cited
  `assistant_text` event of the named session links that exact href (P1,
  R17). Finding the event may replay the session's own stored transcript.
- I2: No byte of a file whose lexical or kernel path is denied reaches the
  client (P3, F10, F11, F16).
- I3: The client never renders a local href as a navigable anchor, and
  `javascript:` and other unsafe schemes stay emptied (C16, A3).
- I4: The route never writes, copies or caches a file, and responses are
  `no-store`.

### Scope

- `src/shared/localLinks.ts`
- `src/shared/__tests__/localLinks*.test.ts`
- `src/client/components/Markdown.tsx`
- `src/client/components/chat/ChatMessages.tsx`
- `src/client/stores/chatTranscript.ts`
- `src/client/components/chat/LocalPathChip.tsx`
- `src/client/components/chat/LinkedFileReader.tsx`
- `src/client/components/chat/PeerBodyText.tsx`
- `src/client/__tests__/Markdown.test.tsx`
- `src/client/__tests__/*localLink*.test.tsx`
- `src/client/__tests__/*linkedFile*.test.tsx`
- `src/server/chat/linkedFileReader.ts`
- `src/server/chat/protectedLocations.ts`
- `src/server/db.ts`
- `src/server/logger.ts`
- `src/server/chat/ChatSessionManager.ts`
- `src/server/routes/chatLinkedFile.ts`
- `src/server/bootstrap.ts`
- `src/server/__tests__/*linkedFile*.test.ts`
- `package.json`
- `bun.lock`
- `tests/e2e/chat-local-file-links.spec.ts`
- `docs/architecture/chat.md`
- `AGENTS.md`

### Verification

- V1: Table-driven tests for C, L and D, one test per row, titled with the
  oracle id. Mutants to kill: `file:` dropped from the local forms (C8),
  the line grammar accepting `:0` (L7), a prefix match instead of a segment
  match (D4, D6, D13), the `groups/` exception dropped (D3), the `groups/`
  exception applied to every rule (D47, D49, D50), the Claude directory
  taken from the process env only (D22), Codex homes limited
  to the default and `CODEX_HOME` (D26, D27), and the explicit data
  directory protected whole (D33, D40), the log entry taken from
  `config.logFile` instead of `logFileTarget()` (D47), and an accessor
  that rereads `LOG_FILE` (D52). D34, D42 and D47–D54 run in a child
  process that loads the real `logger.ts` and asserts its selected
  destination.
- V2: Route tests for R1–R17 through the bootstrap app with a reader spy
  and a recording `protectedLocations`. Mutants: the type check removed
  (R6, R7), `includes` on the raw text instead of `linkTargets` (R8), the
  mount removed (W1, R1, R3), an `event` id lookup across sessions (R5),
  and the protection snapshot taken before the gate (R17).
- V3: Reader tests for F1–F22 on real files under a temporary directory,
  with the `onLexicalChecked`, `onOpened`, `readProcLink`, `readAt` and
  injected `protectedLocations` seams for F16, F17, F12, F20, F21 and
  F22. Mutants: the kernel-path denylist check removed (F11, F16),
  the ` (deleted)` check removed (F17), a realpath fallback on a `/proc`
  failure (F12), `O_NONBLOCK` removed (F8 times out at 2 s), a cut not on a
  character boundary (F4), a NUL check over the bytes past `LIMIT`
  (F18), a whole-file read cut afterwards (F20), a resolver failure
  falling back to the defaults (F21), and a second snapshot taken for the
  descriptor check (F22).
- V4: Properties P1, P2 and P3 with their seeds and case counts. Mutants:
  `linkTargets` reading raw mdast `link.url` plus every `definition` (P2:
  unused definitions and `normalizeUri`), `linkTargets` skipping
  references (R12, P2), and the client `urlTransform` re-encoding local
  hrefs (P2).
- V5: Component tests for tables U, S and N and for A4 and W2. Mutants:
  the unscoped transform keeping local `src` (U4), the local exception
  applied with resolvers (U6), the peer body rendered through `Markdown`
  (S2, S4), Open on peer rows, the first event id sent instead of the
  newest, `onOpenLocalLink` passed to nested Markdown, the reader
  rendering `<img>` (a request-recording test fails), the no-block
  rule taking the previous block (N3), marking only blocks that overlap
  the reference (N3, N10), and a top-level override that drops the source
  attributes (N1, N2, N4, N5, N11).
- V6: A Playwright spec on the fixture chat: an assistant message links a
  temporary `.md` file and a `.ts:3` file. On a 390×844 viewport, Open
  shows the rendered document full screen; at desktop width the `.ts`
  file shows with line 3 marked; after the file is deleted, Reload shows
  "no longer exists". The page URL never changes to the local path.

### Excluded

- X1: An editor (code-server) link or any URL template setting.
- X2: Persisting, caching or attaching linked files.
- X3: Chips or Open for paths in inline code or plain text.
- X4: Open on peer, command-output or preview rows, and following links
  inside the reader.
- X5: Image or HTML rendering in the reader, and any change to image
  rendering in chat rows.
