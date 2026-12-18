# Proposal

## Why

Agents, Codex above all, link local files in chat as Markdown links with
absolute paths, often with a line suffix:
`[readiness-contract-r2.md](/tmp/plan07-readiness-contract.OKrXri/readiness-contract-r2.md)`
or `[x.ts:42](/home/coder/kawai/.worktrees/.../x.ts:42)`. The chat renders
every link as a new-tab anchor, so the browser resolves the path against
Kawai's own origin
(`https://<kawai-host>/tmp/plan07-.../readiness-contract-r2.md`) and opens
a dead page that looked like a working link. In one week of Codex
transcripts there were more than a thousand such links: about half point
at source files in the session's worktree, and about a hundred at review
documents under `/tmp` that a human is meant to read, on a phone as often
as at a desk.

## What Changes

- In chat Markdown (and the session log preview, which must render Markdown
  the same way), a link whose target is a local path (`/…`, `~/…`,
  `file://…`, or a relative path, with an optional line reference such as
  `:42`, `:42-50`, `:42:7` or `#L42`) no longer renders as a browser link.
  It renders as a path chip that shows the link text, the path and the
  line, with a Copy control. Web links (`http:`, `https:`, `mailto:`),
  in-page anchors, images and the plan workspace reader are unchanged.
  Only Markdown links change: paths in inline code or plain text stay as
  they are.
- Peer message bodies stay literal text, as today, except that each
  Markdown link to a local path in the body becomes a Copy-only chip.
  Nothing else in a peer body is rendered as Markdown, and no image
  loads.
- On an assistant message, the chip also has an Open control. It opens a
  reader sheet (full screen on a narrow screen) showing the file: Markdown
  rendered with its images shown as inert placeholders (never fetched) and
  scrolled to and marking the block holding the linked line (or the next
  block after a blank line), any other UTF-8 text in
  monospace scrolled to the linked line. A line with no rendered content is
  stated. Open appears once the message's text block has finished
  streaming.
- A new read-only, session-scoped route serves the file. It serves a path
  only when that exact link target appears in the cited assistant message
  of that session (the "mentioned" rule); any other request gets one
  not-found response without touching the requested file. It refuses
  protected locations:
  Kawai's credential store and data, SSH and cloud credentials, `.env`
  files, `/proc`, `/sys` and `/dev`, and Claude and Codex credential files.
  By the owner's decision on card-eb49d8ba (F1, option 1), it also covers
  the configured credential and Kawai data locations, and opens nothing
  when it cannot resolve them. Role files under `~/.kawai/groups/` stay
  readable, but that exemption lifts only the Kawai home rule. These are
  checked against the
  path the kernel reports for the opened file, so a symlink cannot route
  around it. It serves only regular UTF-8 text files, reading at most
  1 MiB plus one byte and serving at most 1 MiB.
- Files are ephemeral: a link whose file is gone says so in the reader
  ("no longer exists"). Nothing is copied or kept.
- The chat Markdown requirement's link scenario narrows to web links.

## Capabilities

### New Capabilities

- `chat-local-file-links`: how chat renders Markdown links to local files,
  and the scoped, read-only reader that opens them.

### Modified Capabilities

- `chat-sessions`: the "Assistant markdown renders with visible formatting"
  requirement's link scenario covers web links only; local-path links
  follow `chat-local-file-links`.

## Impact

- Client: `src/client/components/Markdown.tsx` (local-path chips by
  default, with an optional Open handler the chat passes for assistant
  messages; the plan workspace reader keeps its own resolvers), `src/client/components/chat/ChatMessages.tsx`, and
  a new chip, peer body renderer and reader sheet under
  `src/client/components/chat/`.
- Shared: a new pure module that classifies hrefs, parses line suffixes,
  lists a message's link targets, and holds the default protected
  locations; a server module adds the configured ones per request.
- Dependencies: `package.json` and `bun.lock` (the `remark-rehype` pin).
- Server: a new route,
  `GET /api/chat/sessions/:sessionId/linked-file`, that looks the event up
  the same way the tool-output route does, plus a bounded file reader.
- No new package: `unified`, `remark-parse` and `remark-gfm` are direct
  dependencies, and `remark-rehype` (already installed at 11.1.2 through
  react-markdown) becomes a direct one at that version, so the server
  reads link targets the way the chat renders them. No database change,
  no new setting.
- Out of scope, for a follow-up: an "open in editor" (code-server) button.
  Also out of scope: durable document attachments, an Open control
  anywhere but assistant messages in the chat (peer and command-output
  rows and the session log preview get Copy only), and paths in inline
  code.
