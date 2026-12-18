# Spec Delta

## Purpose

How the chat view renders Markdown links whose targets are local files, and
the scoped, read-only reader that opens such a file from an assistant message.

## ADDED Requirements

### Requirement: Local-path links render as path chips
In chat Markdown, the session log preview, and peer message bodies, a Markdown
link to a local path (absolute, `~/`, `file:` URL, or relative) SHALL render
as a path chip showing the link text, the path, any line reference, and a Copy
control. A peer body SHALL otherwise stay literal text. Images, web links,
`#` anchors, paths outside link syntax, and the plan workspace reader SHALL
keep their existing rendering.

#### Scenario: An absolute-path link becomes a chip
- **WHEN** assistant text contains `[r2.md](/tmp/plan07.OKrXri/r2.md)`
- **THEN** the message shows a chip with the text `r2.md` and the path `/tmp/plan07.OKrXri/r2.md`, and no element in it navigates the browser to `/tmp/plan07.OKrXri/r2.md` on the Kawai origin

#### Scenario: Copy copies the path without the line reference
- **WHEN** the user activates Copy on the chip for `[x.ts:42](/home/coder/repo/src/x.ts:42)`
- **THEN** the clipboard holds `/home/coder/repo/src/x.ts`

#### Scenario: Web links and anchors are unchanged
- **WHEN** assistant text contains `[docs](https://example.com/a)` and `[top](#top)`
- **THEN** both render as they did before this change, and the web link opens in a new tab without access to the chat window

#### Scenario: Paths outside link syntax are unchanged
- **WHEN** assistant text contains `` `/tmp/x.md` `` and the plain text /tmp/y.md
- **THEN** the inline code renders as inline code, the plain text renders as text, and neither becomes a chip

#### Scenario: A file URL becomes a chip
- **WHEN** assistant text contains `[log](file:///tmp/run.log)`
- **THEN** the message shows a chip with the path `/tmp/run.log`

#### Scenario: Images keep their existing URL handling
- **WHEN** assistant text contains `![a](file:///tmp/a.png)` and `![b](/tmp/b.png)`
- **THEN** each image gets the same `src` it got before this change (the `file:` source emptied, the path kept), and neither becomes a chip

#### Scenario: The plan workspace reader keeps its link handling
- **WHEN** a document shown in the plan workspace reader links `/docs/a.md` and `file:///tmp/x.md`
- **THEN** the reader's link resolvers receive the same values as before this change, and no path chip appears

#### Scenario: A peer body keeps its literal text around a chip
- **WHEN** a peer message body is `See **this** [r2](/tmp/a/r2.md) and ![d](/tmp/d.png)` followed by a second line
- **THEN** the body shows `See **this** ` as literal text, a Copy-only chip for `/tmp/a/r2.md`, then ` and ![d](/tmp/d.png)` and the second line as literal text, with its line breaks kept and no image element

### Requirement: Line references in local links are recognized
A local link target SHALL be read as a path followed by an optional line
reference: `:L`, `:L:C`, `:L-M`, `#LL`, `#LL-LM`, or `#LL-M`, where L, M and C
are positive integers and M is at least L. The chip SHALL show the line or
range apart from the path, and opening the file SHALL scroll to the first
line. A suffix that does not match this grammar SHALL stay part of the path.

#### Scenario: A colon line suffix is split from the path
- **WHEN** the link target is `/repo/src/x.ts:42`
- **THEN** the chip shows the path `/repo/src/x.ts` and line 42

#### Scenario: A GitHub-style range is split from the path
- **WHEN** the link target is `/repo/src/x.ts#L10-L20`
- **THEN** the chip shows the path `/repo/src/x.ts` and lines 10 to 20

#### Scenario: A non-matching suffix stays in the path
- **WHEN** the link target is `/repo/notes:draft.md`
- **THEN** the chip shows the path `/repo/notes:draft.md` and no line

### Requirement: Assistant messages open linked files in a reader
A chip in a settled assistant message (its text block has finished
streaming) SHALL offer Open, which shows the file in a reader sheet: a `.md`
or `.markdown` file rendered with images never loaded, scrolled to and
marking the block holding the linked line (else the next block), other text in monospace with line numbers
scrolled to that line. A line with no rendered content SHALL be stated. The
sheet SHALL fill a narrow screen. Other chips SHALL offer Copy only.

#### Scenario: A Markdown document opens rendered
- **WHEN** the user activates Open on an assistant chip whose file is a readable `.md` file
- **THEN** a reader sheet shows the document as rendered Markdown with its resolved path, and the chat stays open behind it

#### Scenario: A source file opens at the linked line
- **WHEN** the user activates Open on the chip for `/repo/src/x.ts:42` and the file has 100 lines
- **THEN** the sheet shows the file in monospace with line numbers, line 42 is visible and marked

#### Scenario: A Markdown document opens at the linked block
- **WHEN** the user opens `/tmp/a/review.md:4` and lines 3 to 4 of that file form one paragraph
- **THEN** that paragraph is scrolled into view and marked

#### Scenario: A line between blocks goes to the next block
- **WHEN** the user opens `/tmp/a/review.md:2`, line 2 is blank, and the next block starts on line 3
- **THEN** the block starting on line 3 is scrolled into view and marked

#### Scenario: A line past the end is stated
- **WHEN** the user opens `/tmp/a/review.md:99` and the file has 11 lines
- **THEN** the document shows from the top, no block is marked, and the reader says line 99 is past the end of the file

#### Scenario: The reader fills a narrow screen
- **WHEN** the user opens a chip on a viewport 390 pixels wide
- **THEN** the reader covers the full viewport and its close control is visible without scrolling

#### Scenario: A streaming message offers Copy only
- **WHEN** an assistant text block that links `/tmp/a/r2.md` is still streaming
- **THEN** its chip offers Copy and no Open control, and Open appears once the block has finished

#### Scenario: Images in an opened document are not loaded
- **WHEN** the reader shows a Markdown document containing `![diagram](./d.png)` and `![badge](https://example.com/b.svg)`
- **THEN** each image shows as an inert placeholder with its alt text and source, and the browser makes no request for either image

#### Scenario: Peer messages and the preview offer Copy only
- **WHEN** a peer message, and the session log preview, contain a local-path link
- **THEN** each chip offers Copy and no Open control

### Requirement: Only a link the cited message contains is served
The server SHALL serve a linked file only when the request names a chat
session, an assistant message of it, and a target that is, byte for byte, a
link destination the chat renders for that message. Any other request,
malformed ones included, SHALL get one not-found response without accessing
the requested target; finding the event MAY replay the stored transcript.
Relative targets SHALL resolve against the session's project directory;
`~/` against the server's home.

#### Scenario: A target the message links is served
- **WHEN** assistant event E of session S contains `[r2](/tmp/a/r2.md)`, the file exists, and the client requests session S, event E, target `/tmp/a/r2.md`
- **THEN** the server returns the file's content

#### Scenario: A target the message does not link is refused
- **WHEN** event E links `/tmp/a/r2.md` and the client requests session S, event E, target `/tmp/a/other.md`
- **THEN** the server responds not found and does not access the requested target

#### Scenario: A path mentioned only as text is refused
- **WHEN** event E contains `/tmp/a/r2.md` only inside inline code and the client requests that target for event E
- **THEN** the server responds not found

#### Scenario: Another session's event is refused
- **WHEN** event E belongs to session S and the client requests session T, event E
- **THEN** the server responds not found

#### Scenario: A request without its parameters is refused alike
- **WHEN** the client requests session S with no `event` parameter, or with no `href` parameter
- **THEN** the server responds with the same not-found response as for an unlinked target, and does not access the requested target

#### Scenario: An unknown event of a cold chat is refused alike
- **WHEN** session S is not loaded, the client requests session S, an event id its stored transcript does not contain, and target `/tmp/a/r2.md`
- **THEN** the server replays the stored transcript, responds with the same not-found response as for an unlinked target, and does not access `/tmp/a/r2.md`

#### Scenario: A non-assistant event is refused
- **WHEN** a peer message event P links `/tmp/a/r2.md` and the client requests event P
- **THEN** the server responds not found

### Requirement: Secret locations are never served
The server SHALL refuse a protected file on the requested and the opened
path: Kawai data (the home, the legacy home, the configured database, log and
data files), Claude and Codex credentials at default and configured
locations, `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.kube`, `~/.docker`,
`~/.config/gh`, `~/.netrc`, `~/.npmrc`, `~/.git-credentials`, `.env` and
`.env.*` files, `/proc`, `/sys`, `/dev`. The home's `groups/` is exempt from
the home rule alone. Unresolvable locations open nothing.

#### Scenario: The credential store is refused
- **WHEN** an assistant message links `~/.kawai/credentials.json` and the user opens it
- **THEN** the reader shows that the location is protected and no file content reaches the client

#### Scenario: A symlink to a secret is refused
- **WHEN** an assistant message links `/tmp/a/link.md`, a symlink to `~/.ssh/id_ed25519`
- **THEN** the reader shows that the location is protected and no file content reaches the client

#### Scenario: The process environment is refused
- **WHEN** an assistant message links `/proc/self/environ`
- **THEN** the reader shows that the location is protected and the server opens nothing

#### Scenario: A configured Claude credential file is refused
- **WHEN** the server's environment or `KAWAI_CHAT_ENV` sets `CLAUDE_CONFIG_DIR` to `/srv/claude-a` and an assistant message links `/srv/claude-a/.credentials.json`
- **THEN** the reader shows that the location is protected and no file content reaches the client

#### Scenario: A configured Codex home's auth file is refused
- **WHEN** a Codex profile's home resolves to `/srv/codex-p` and an assistant message links `/srv/codex-p/auth.json`
- **THEN** the reader shows that the location is protected and no file content reaches the client

#### Scenario: A configured database is protected but its neighbours are not
- **WHEN** the database path is configured as `/tmp/k/kawai.db` and an assistant message links `/tmp/k/kawai.db-wal` and `/tmp/k/review.md`
- **THEN** the reader shows the first as protected and shows the second document

#### Scenario: Unresolvable protections open nothing
- **WHEN** an assistant message links `/tmp/a/r2.md` and resolving the configured Codex homes fails
- **THEN** the reader shows that the file is unavailable, the server opens no file, and the server log names the failed resolver without a path

#### Scenario: Role files stay readable
- **WHEN** an assistant message links `~/.kawai/groups/reviewers.md` and the file exists
- **THEN** the reader shows the document

#### Scenario: A configured file inside groups stays protected
- **WHEN** `LOG_FILE` is `~/.kawai/groups/kawai.log` and an assistant message links that file and `~/.kawai/groups/reviewers.md`
- **THEN** the reader shows the first as protected and shows the second document

### Requirement: Only regular UTF-8 text is served, bounded
The server SHALL serve only a regular file. It SHALL read at most 1 MiB plus
one byte from it and serve at most 1 MiB; a longer file SHALL be served as its
first 1 MiB, cut back to a character boundary and marked truncated. The
served content SHALL be valid UTF-8 without NUL bytes; bytes beyond it are
never checked.
Directories, devices, FIFOs, sockets, and binary files SHALL be refused with a
reason. Opening SHALL never block on a FIFO or take a terminal.

#### Scenario: A binary file is refused
- **WHEN** an assistant message links a PNG file and the user opens it
- **THEN** the reader shows that the file is not text

#### Scenario: A long log is truncated
- **WHEN** an assistant message links a 3 MiB UTF-8 log and the user opens it
- **THEN** the reader shows the first 1 MiB and a notice that the file was truncated

#### Scenario: Only the served prefix is checked
- **WHEN** an assistant message links a 3 MiB file whose first 1 MiB is UTF-8 text and whose later bytes include NUL bytes
- **THEN** the reader shows the first 1 MiB marked truncated, and the server read no more than 1 MiB plus one byte of the file

#### Scenario: A directory is refused
- **WHEN** an assistant message links `/tmp/a/` and the user opens it
- **THEN** the reader shows that the target is not a file

### Requirement: Missing files are reported as gone
When a linked file does not exist or cannot be opened, the reader SHALL say
that the file no longer exists or is unreadable and show the path, so an
ephemeral file that was removed is not mistaken for a broken link. Kawai SHALL
NOT copy or keep linked files.

#### Scenario: A removed temporary file
- **WHEN** an assistant message links `/tmp/plan07.OKrXri/r2.md`, the directory was removed after a restart, and the user opens it
- **THEN** the reader says the file no longer exists and shows `/tmp/plan07.OKrXri/r2.md`
