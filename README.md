# Kawai

[![CI](https://img.shields.io/github/actions/workflow/status/MotusLabs/kawai/ci.yml?branch=master&logo=github)](https://github.com/MotusLabs/kawai/actions)
[![License: MIT](https://img.shields.io/github/license/MotusLabs/kawai)](https://github.com/MotusLabs/kawai/blob/master/LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Ask DeepWiki](https://deepwiki.com/badge.svg)](https://deepwiki.com/MotusLabs/kawai)

Kawai is a Web GUI for `tmux` that's optimized for agent TUI's (`claude`, `codex`, etc). A lighter-weight, agent-optimized alternative to Blink, Termux, etc.

Kawai is built on top of Agentboard, keeping its core session discovery, status inference, and live terminal streaming, while extending it toward more autonomous, spec-driven agent operation — see [Roadmap](#roadmap) below.

Run your desktop/server, then connect from your phone or laptop over Tailscale/LAN. You get a shared workspace across devices.

- iOS Safari mobile experience with:
  - Paste support (including images)
  - Touch scrolling, tap-to-click, and long-press selection in fullscreen Claude Code sessions
  - Mobile-friendly copy prompts when browser clipboard writes need a user gesture
  - Virtual arrow keys / d-pad
  - Quick keys toolbar (ctrl, esc, etc.)
- Claude Code fullscreen renderer support by default, with mouse scrolling, click handling, in-app selection, and clipboard forwarding through the browser terminal
- Out-of-the-box log tracking and matching for Claude, Codex, and Pi — auto-matches sessions to active tmux windows, with one-click Wake for Hibernating and History sessions.
- Shows the last user prompt for each session, so you can remember what each agent is working on
- Hibernate sessions to close their tmux window while keeping them visible across restarts for manual Wake

## How It Works

```
┌─────────────┐    SSH     ┌─────────────┐
│ Remote Host ├───────────►│             │   WebSocket   ┌────────────┐
│ (tmux)      │            │  Kawai      ├──────────────►│  Browser   │
└─────────────┘    tmux    │  Server     │               │  (React +  │
┌─────────────┐    CLI     │             │               │  xterm.js) │
│ Local tmux  ├───────────►│  - discover │               └────────────┘
│ sessions    │            │    sessions │
└─────────────┘            │  - parse    │
┌─────────────┐    read    │    agent    │
│ Agent logs  ├───────────►│    logs     │
│ ~/.claude/  │            └─────────────┘
└─────────────┘
```

- **Session discovery** — polls local tmux windows and (optionally) remote hosts over SSH
- **Status inference** — reads pane content and Claude/Codex JSONL logs to determine if each agent is *working*, *waiting for input*, or *asking for permission*
- **Live terminal** — streams I/O through the server so you can interact with any session from any device
- **Hibernating and History sessions** — keeps dormant agent sessions in the sidebar and wakes them on demand; startup does not auto-wake dormant sessions

### Desktop
| Terminal | Sessions | Hibernating |
| :---: | :---: | :---: |
| <img src="assets/desktop.png" alt="Terminal" height="400"/> | <img src="assets/sessions.png" alt="Sessions" height="400"/> | <img src="assets/pins.png" alt="Hibernating" height="400"/> |

### Mobile
| Terminal | Controls |
| :---: | :---: |
| <img src="assets/mobile.jpeg" alt="Terminal" height="400"/> | <img src="assets/mobile-controls.jpeg" alt="Controls" height="400"/> |

## Roadmap

Kawai extends Agentboard's session board with agent-native workflow tooling. These are planned/in-progress, not yet shipped:

- **OpenSpec support** — surface an OpenSpec change's proposal/spec/tasks alongside its session, and track task-level progress as the agent works through it.
- **Worktrees** — run each session (or each OpenSpec change) in its own git worktree, so parallel agents don't collide on a single working directory.
- **Automatic workflows** — chain propose → apply → review → archive steps for an OpenSpec change without manual hand-off between agent sessions.

## Requirements

- tmux (`brew install tmux` / `apt install tmux`)
- [Tailscale](https://tailscale.com/download) (recommended) or any network path to your machine

## Install

### GitHub Releases

Download the tarball for your platform from the [releases page](https://github.com/MotusLabs/kawai/releases), extract it, and run the binary from the extracted directory — the server serves its UI from `./dist/client` relative to the working directory:

| Platform | Tarball |
| --- | --- |
| macOS (Apple Silicon) | `kawai-darwin-arm64.tar.gz` |
| macOS (Intel) | `kawai-darwin-x64.tar.gz` |
| Linux (x64) | `kawai-linux-x64.tar.gz` |
| Linux (arm64) | `kawai-linux-arm64.tar.gz` |

One-liner (macOS Apple Silicon — swap the platform for your machine):

```bash
curl -fsSL https://github.com/MotusLabs/kawai/releases/latest/download/kawai-darwin-arm64.tar.gz | tar -xz
./bin/kawai
```

Every release also publishes a `SHA256SUMS` file with one SHA256 entry per
platform tarball. Verify a download by hand before extracting:

```bash
curl -fsSL -O https://github.com/MotusLabs/kawai/releases/latest/download/SHA256SUMS
curl -fsSL -O https://github.com/MotusLabs/kawai/releases/latest/download/kawai-darwin-arm64.tar.gz
sha256sum -c --ignore-missing SHA256SUMS
```

`sha256sum -c` prints `kawai-<platform>.tar.gz: OK` when the tarball
matches its published entry. The in-app updater performs this same check —
and refuses to extract on any mismatch or missing entry — before applying an
update.

Then open `http://localhost:4040` (or `http://<your-machine>:4040` from another device).

> Previously distributed via npm and Homebrew — those channels are frozen at v0.5.x and will not receive further updates.

For persistent deployment, see [systemd/README.md](systemd/README.md) (Linux) or [launchd/README.md](launchd/README.md) (macOS).

### From source

Requires **Bun 1.3.14+** (see [Troubleshooting](#troubleshooting)).

```bash
bun install
bun run dev
```

Open `http://<your-machine>:5173` (Vite dev server). In production, UI is served from the backend port (default 4040).

### Creating chat sessions

Choose **New session → Session kind → Claude chat**, enter a local project
directory and an optional name, and select **Create**. Chat sessions appear
with a Chat badge. Send messages in the composer, allow or deny tool requests,
answer agent questions, and use Stop to interrupt a turn. Terminal sessions
remain available through the Terminal kind.

Configure Claude authentication on the server: set `ANTHROPIC_API_KEY`, set
`CLAUDE_CODE_OAUTH_TOKEN` (for example from `claude setup-token`), or use an
authenticated Claude CLI credentials directory. Bun loads the repository's
`.env` file automatically; keep credentials out of Git. `CLAUDE_CONFIG_DIR`
selects the CLI configuration and transcript directory. Credentials stay on
the server. A failed SDK runtime probe refuses creation with an error; fix
the installation/runtime (or the chat provider environment below) and try
again — a failed probe is not cached.

Chat sessions run a **separately installed Claude Code executable**; no CLI
ships with Kawai's dependencies, and release binaries run without a
`node_modules` tree. Install Claude Code **2.1.289 or newer** on every host
that creates chat sessions (dev machines and the deployed backend) so `claude`
is on the server's `PATH`, or set `KAWAI_CLAUDE_PATH` to the executable file.
The value is a single path — never a shell command — and is read from the
server environment only, never sent to browsers. Before creating a chat
session, Kawai verifies within a bounded time that the executable exists, is
executable, and reports a version at or above the baseline; an executable
upgraded in place is re-checked automatically, and failed checks are retried
on the next attempt, so installing or repairing the CLI needs no server
restart. Each failure names the checked path and the fix: install Claude Code
(<https://claude.com/claude-code>), upgrade a too-old CLI, or point
`KAWAI_CLAUDE_PATH` at a supported executable. A missing or unsupported CLI
affects only chat creation and sends to idle chat sessions — backend startup,
terminal sessions, and reading existing chat history keep working. Upgrade
the `@anthropic-ai/claude-agent-sdk` package and the installed Claude Code
together (the baseline test pins the SDK's `claudeCodeVersion`): if a
handshake starts failing after an SDK upgrade, update the CLI to match.
Rollback: revert the application commit and reinstall dependencies — the
SDK's own platform CLI packages install again and `KAWAI_CLAUDE_PATH` can be
dropped; conversations, transcripts, and the database are unaffected.

To run chat sessions against an Anthropic-compatible gateway or alternative
model provider, give them a provider environment — overrides applied only to
the SDK processes spawned for chat, never to terminal sessions:

```bash
KAWAI_CHAT_ENV="ANTHROPIC_BASE_URL=https://gateway.example/anthropic;ANTHROPIC_MODEL=my-model"
```

Pairs are `;`-separated and only the first `=` splits. **Settings → Claude
Chat Provider** overrides this value at runtime (persisted in the server
database; **Reset to Default** returns to `KAWAI_CHAT_ENV`). Changes apply
to chat turns started after saving. A gateway token can go here as
`ANTHROPIC_AUTH_TOKEN`; it counts toward the authentication check above, and
credential-looking values are never sent back to the browser.

Chat sessions persist across server restarts. Keep their Claude transcript
files under `CLAUDE_CONFIG_DIR/projects/` to resume the same conversation.
If a transcript is missing, restore it or explicitly create a new session;
the original conversation ID is preserved.

For development without Claude authentication, enable the scripted fixture:

```bash
NODE_ENV=development KAWAI_CHAT_FIXTURE=1 bun run dev
```

Select **Chat fixture** for a seeded approval. Send `approval`, `question`, or
`stream` to exercise each interaction. The fixture is disabled outside
development mode. Run its isolated Playwright checks with:

```bash
bun run build
bunx playwright install chromium
NODE_ENV=development KAWAI_CHAT_FIXTURE=1 bunx playwright test tests/e2e/chat.spec.ts --workers=1
```

Production:

```bash
bun run build
bun run start
```

For persistent deployment, see [systemd/README.md](systemd/README.md) (Linux) or [launchd/README.md](launchd/README.md) (macOS).

## Upgrading from agentboard

Kawai was called agentboard. Installed builds update themselves, and the first
start of the renamed build moves the data. What changed:

| What | Before | Now |
|---|---|---|
| Data home | `~/.agentboard/` | `~/.kawai/` (moved on first start after a `pre-rename` backup) |
| Database and log | `agentboard.db`, `agentboard.log` | `kawai.db`, `kawai.log` |
| systemd unit | `agentboard.service` | `kawai.service` (re-run `systemd/install.sh` to switch) |
| launchd agents | `com.agentboard`, `com.agentboard.logrotate` | `com.kawai`, `com.kawai.logrotate` (re-run `launchd/install.sh`) |
| tmux session | `agentboard` | `kawai` (renamed on first start unless `TMUX_SESSION` is set) |
| Release tarballs | `agentboard-<platform>.tar.gz` | `kawai-<platform>.tar.gz` (the old name is still published for now) |
| Environment variables | `AGENTBOARD_*` | `KAWAI_*` (the old names still work and log a deprecation warning, without the value) |
| Browser settings | `agentboard-*` storage keys | `kawai-*` keys (copied on first load) |

A service installed before the rename keeps running through its old unit or
agent until you re-run the installer; see the systemd and launchd READMEs.

### What the first start does

With no `KAWAI_DB_PATH` set, the server settles its data home before anything
else starts:

1. It skips the move, serves `~/.agentboard/`, and tries again at the next
   start when another process has `~/.agentboard/agentboard.db` open (an old
   instance still running) or it cannot tell, when the backup fails, or when
   a destination under `~/.kawai/` already exists. The log says which.
2. Otherwise it takes an exclusive lock on the database and writes an
   integrity-checked backup, `backups/agentboard-<UTC stamp>-pre-rename.db`.
   Backup rotation never removes it.
3. It records the planned moves in `~/.kawai/.data-home-migration.json` and
   renames into `~/.kawai/`: `agentboard.log*` (as `kawai.log*`),
   `chat-wire/`, `chat-workers/`, `chat-tasks/`, `chat-images/`,
   `tmux-server.pid`, `tls-cert.pem`, `tls-key.pem`, `backups/` (its
   `agentboard-*` backups renamed `kawai-*`), and last the database (as
   `kawai.db`, with its journal). `app/`, `bin/`, the launchd capture logs, and
   any file it does not know stay in `~/.agentboard/`. Nothing is deleted; the
   files already in `~/.kawai/` (groups, teams, profiles, credentials) are
   kept.
4. It removes the record and starts on `~/.kawai/`. If a rename fails, it puts
   every moved entry back and runs on `~/.agentboard/`. If putting an entry
   back fails too, the log names both of its paths; the server keeps running
   on `~/.agentboard/` only when the database is back there, and otherwise
   exits naming the `pre-rename` backup, keeping every entry where it is.

A start that dies part way is settled at the next start: it completes the move
when the database already reached `~/.kawai/kawai.db`, or puts the entries back
and migrates again.

With `KAWAI_DB_PATH` set, the server opens that path as given and moves
nothing. The log and the tmux PID file stay in whichever home holds a
database (`~/.kawai/` when neither does).

### If the server refuses to start

The server exits before opening any database when the migration record cannot
be read, when it exists but neither database does, when `~/.kawai/kawai.db`
exists but the record does not show the move finished, when entries already
moved must go back while another process holds the old database (stop that
process and start again), or when the database's journal, which moves with it,
is not back beside `~/.agentboard/agentboard.db`. Its error names the
record, both database paths and whether each exists, and the `pre-rename`
backup. To repair:

1. Stop the service.
2. Inspect `~/.kawai/` and `~/.agentboard/`, and keep the side that holds the
   database. When neither does, copy the named `pre-rename` backup to
   `~/.agentboard/agentboard.db`.
3. Move any stray entries to that side with that side's names, the database
   journal (`agentboard.db-journal` or `kawai.db-journal`) always beside its
   database.
4. Remove `~/.kawai/.data-home-migration.json` and start again.

### Rollback

Before the renamed build first starts, nothing has changed. After it, the
pre-rename build looks for `~/.agentboard/agentboard.db`:

1. Stop the service.
2. Move `~/.kawai/kawai.db` (and `kawai.db-journal` if present) to
   `~/.agentboard/agentboard.db`, `kawai.log*` to `agentboard.log*`, and
   `chat-wire/`, `chat-workers/`, `chat-tasks/`, `chat-images/`, `backups/`,
   and `tmux-server.pid` back under `~/.agentboard/`. Rename the `kawai-*`
   files in `backups/` back to `agentboard-*`.
3. Rename the tmux session: `tmux rename-session -t kawai agentboard`.
4. Point the stored windows back at it:

   ```bash
   sqlite3 ~/.agentboard/agentboard.db \
     "UPDATE agent_sessions SET current_window = 'agentboard:' || substr(current_window, 7) WHERE substr(current_window, 1, 6) = 'kawai:';"
   ```

5. Start the pre-rename binary (for an installer-managed host, reinstall the
   old unit or agents as the systemd and launchd READMEs describe).

Browser settings start from their defaults on the pre-rename client. If any
step goes wrong, the `pre-rename` backup holds the database as it was before
the move.

## Dependency Risk Scanner

Use the built-in scanner to report security and maintenance risk for direct dependencies:

```bash
bun run deps:risk
```

Machine-readable output:

```bash
bun run deps:risk:json
```

Policy:

- Security risk comes from `bun audit --json` findings and is aggregated by severity (`low`, `moderate`, `high`, `critical`).
- Maintenance risk comes from `bun outdated` and classifies version lag as `major`, `minor`, or `patch` behind latest.
- Local default threshold is `high` (`high` + `critical` fail).
- CI enforces security threshold breaches at `critical` only (`bun run deps:risk:ci`) while existing upstream `high` advisories are tracked; maintenance findings are warnings for prioritization.

You can override the security threshold with `--threshold` (or `DEPENDENCY_RISK_FAIL_ON`):

```bash
bun run deps:risk -- --threshold moderate
```

## Keyboard Shortcuts

| Action | Mac | Windows/Linux |
|--------|-----|---------------|
| Previous session | `Ctrl+Option+[` | `Ctrl+Shift+[` |
| Next session | `Ctrl+Option+]` | `Ctrl+Shift+]` |
| Jump to session 1-9 | `Ctrl+Option+1..9` | `Ctrl+Shift+1..9` |
| New session | `Ctrl+Option+N` | `Ctrl+Shift+N` |
| Kill session | `Ctrl+Option+X` | `Ctrl+Shift+X` |

## Environment

```
PORT=4040
HOSTNAME=127.0.0.1
TMUX_SESSION=kawai
KAWAI_PROJECT_DIR=~/work
REFRESH_INTERVAL_MS=5000
DISCOVER_PREFIXES=work,external
PRUNE_WS_SESSIONS=true
KAWAI_PREFER_WINDOW_NAME=false
TERMINAL_MODE=pty
KAWAI_CLAUDE_NO_FLICKER=true
KAWAI_TMUX_SET_CLIPBOARD=true
KAWAI_TMUX_SYNC=true
TERMINAL_MONITOR_TARGETS=true
VITE_ALLOWED_HOSTS=nuc,myserver
KAWAI_DB_PATH=~/.kawai/kawai.db
KAWAI_INACTIVE_MAX_AGE_HOURS=24
KAWAI_EXCLUDE_PROJECTS=<empty>,/workspace
KAWAI_HOST=blade
KAWAI_REMOTE_HOSTS=mba,carbon,worm
KAWAI_REMOTE_POLL_MS=2000
KAWAI_REMOTE_TIMEOUT_MS=4000
KAWAI_REMOTE_STALE_MS=45000
KAWAI_REMOTE_SSH_OPTS=-o BatchMode=yes -o ConnectTimeout=3
KAWAI_REMOTE_ALLOW_ATTACH=false
KAWAI_REMOTE_ALLOW_CONTROL=false
KAWAI_LOG_WATCH_MODE=watch
KAWAI_PASTE_IMAGE_MAX_BYTES=41943040
# KAWAI_WS_DEFLATE=false # disable WebSocket compression
KAWAI_LOG_MATCH_YIELD_MS=25
```

Each `KAWAI_*` name still accepts its former `AGENTBOARD_*` spelling for now. The server then logs one deprecation warning per name, naming both names and never the value; when both are set, the `KAWAI_*` value wins.

`HOSTNAME` controls which interfaces the server binds to (default `127.0.0.1` for localhost-only). With the default localhost binding, if Tailscale is detected the server also binds to your Tailscale IP automatically. Set to `0.0.0.0` to listen on all interfaces. A `HOSTNAME` that merely equals the machine hostname is treated as auto-exported by the environment (containers and some CI images do this) and ignored with a warning, keeping the localhost default.

> **Security note:** Kawai has no built-in authentication. Anyone who can reach the server has full access to your terminal sessions, including the ability to run commands as your user. The default localhost binding is safe. Tailscale provides network-level auth for remote access. Avoid setting `HOSTNAME=0.0.0.0` on untrusted networks (public WiFi, shared LANs) without an additional access control layer.

`KAWAI_PROJECT_DIR` sets the directory the UI pre-fills when you open the New Session dialog. Without it, the server's own working directory is used — which is awkward when you start Kawai from its install directory or as a service. A leading `~` is expanded, so it works in a systemd `Environment=` line. The browser's **Settings → Default Project Directory** still takes precedence when it is non-empty; leave that field blank to follow the server.

`TMUX_SESSION` names the managed tmux session (default `kawai`). When it is unset and an agentboard build left an `agentboard` session but there is no `kawai` session, the server renames it to `kawai` at startup, keeping every window and its processes, and points the sessions it tracks at the new name. When both exist it manages `kawai` and never touches `agentboard`. Setting `TMUX_SESSION` turns the rename off. On remote hosts both names count as managed: windows of a remote `agentboard` or `kawai` session are listed, and their per-connection sessions are skipped.

`DISCOVER_PREFIXES` lets you discover and control windows from other tmux sessions. If unset, all sessions except the managed one are discovered.

`PRUNE_WS_SESSIONS` removes orphaned `kawai-ws-*` tmux sessions, and those an agentboard build left (`agentboard-ws-*`), on startup (set to `false` to disable).

`KAWAI_WS_DEFLATE` controls WebSocket compression. By default, clients that negotiate deflate receive non-terminal messages compressed at 16,384 encoded UTF-8 bytes or more, including the message envelope. Terminal output and control messages stay uncompressed in that mode. Set `true` to compress every outbound message for negotiating clients or `false` to disable deflate. The general legacy environment fallback applies when the current setting is absent or empty.

`KAWAI_LOG_MATCH_YIELD_MS` paces log matching: the pause in milliseconds inserted between consecutive tmux scrollback captures during a match pass (default 25, clamped to 0–250). Lower values finish matching faster but contend more with interactive terminal traffic.

`KAWAI_PREFER_WINDOW_NAME` (default `false`) controls how externally-discovered sessions are labeled. When `false`, the tmux session name is used (more meaningful than auto-renamed window names that follow the running process under tmux `automatic-rename on`). Set to `true` to use the tmux window name when it is non-empty and distinct from the session name — useful when you keep one shared session (e.g. `dev`) with one explicitly-named window per project (`myapp`, `infra`, ...).

`TERMINAL_MODE` selects terminal I/O strategy: `pty` (default, grouped session) or `pipe-pane` (PTY-less, works in daemon/systemd/docker without `-t`).

`KAWAI_CLAUDE_NO_FLICKER` controls how Kawai launches new Claude Code windows. By default, Kawai sets `CLAUDE_CODE_NO_FLICKER=1` on newly-created panes so Claude uses its fullscreen renderer with mouse scrolling, click handling, in-app selection, and flat memory usage for long conversations. Set `KAWAI_CLAUDE_NO_FLICKER=0` (or `false`) before starting Kawai to launch Claude without that env var. Fullscreen rendering requires Claude Code v2.1.89 or later; older Claude Code versions should ignore the env var and use the classic renderer.

Reasons to opt out: fullscreen rendering keeps the conversation in the alternate screen buffer instead of native terminal scrollback, so terminal-level search/copy workflows behave differently; Claude also captures mouse events unless you disable its mouse capture. Inside Claude Code, run `/tui default` to switch a session back to the classic renderer, or launch Claude with `CLAUDE_CODE_DISABLE_MOUSE=1` if you want fullscreen rendering but native mouse selection.

`KAWAI_TMUX_SET_CLIPBOARD` controls whether Kawai enables tmux's `set-clipboard on` when it attaches. By default it does, so copies made inside a session land in a tmux paste buffer that Kawai can relay to the browser clipboard (important on iOS Safari, where the async OSC 52 path can't satisfy the user-gesture rule). Because `set-clipboard` is a server-global tmux option, this affects your whole tmux server and is not reverted on disconnect — set `KAWAI_TMUX_SET_CLIPBOARD=0` (or `false`) to leave your tmux configuration untouched.

`KAWAI_TMUX_SYNC` controls whether Kawai's tmux client advertises synchronized-update support (`tmux -T sync`, tmux 3.2+). By default it does, so tmux wraps redraws in DEC 2026 frame markers and the browser terminal paints each frame atomically instead of tearing during fast fullscreen repaints (e.g. Claude Code's no-flicker renderer). The flag applies only to Kawai's own client and does not change tmux server options. Set `KAWAI_TMUX_SYNC=0` (or `false`) to disable.

When you open an externally-discovered tmux session, Kawai attaches through a per-connection session grouped with it (`kawai-ws-<connection>-x-<session>-<hash>`), so focus in the browser stays independent of your own tmux clients. Two side effects: these derived sessions appear in `tmux ls` while a viewer is attached (they are removed on switch-away and disconnect, and pruned at startup), and killing the raw session keeps its windows alive until the last grouped viewer switches away (tmux keeps a group's windows while any member session exists).

`TERMINAL_MONITOR_TARGETS` (pipe-pane only) polls tmux to detect closed targets (set to `false` to disable).

`VITE_ALLOWED_HOSTS` allows access to the Vite dev server from other hostnames. Useful with Tailscale MagicDNS - add your machine name (e.g., `nuc`) to access the dev server at `http://nuc:5173` from other devices on your tailnet.

All persistent data is stored in `~/.kawai/`: session database (`kawai.db`) and logs (`kawai.log`). Override paths with `KAWAI_DB_PATH` and `LOG_FILE`. An existing `~/.agentboard/` moves here on the first start; see [Upgrading from agentboard](#upgrading-from-agentboard).

`KAWAI_INACTIVE_MAX_AGE_HOURS` limits History sessions shown in the UI to those with recent activity (default: 24 hours). Older sessions remain in the database but are not displayed or processed for orphan rematch. The env var name is kept for compatibility.

`KAWAI_EXCLUDE_PROJECTS` filters out sessions from specific project directories (comma-separated). Use `<empty>` to exclude sessions with no project path. Useful for hiding automated/spam sessions.

`KAWAI_SKIP_MATCHING_PATTERNS` controls which orphan sessions skip expensive window matching (comma-separated). Defaults: `<codex-exec>` (headless Codex exec sessions), `/private/tmp/*`, `/private/var/folders/*`, `/var/folders/*`, `/tmp/*`. Patterns support trailing `*` for prefix matching. Set to empty string to disable skip matching entirely.

`KAWAI_HOST` sets the host label for local sessions (default: `hostname`).

`KAWAI_REMOTE_HOSTS` enables remote tmux polling over SSH. Provide a comma-separated list of hosts (e.g., `mba,carbon,worm`). Remote sessions show live status (working/waiting/permission) via pane content capture over SSH.

`KAWAI_REMOTE_POLL_MS`, `KAWAI_REMOTE_TIMEOUT_MS`, and `KAWAI_REMOTE_STALE_MS` control remote poll cadence, SSH timeout, and stale host cutoff.

`KAWAI_REMOTE_SSH_OPTS` appends extra SSH options (space-separated).

`KAWAI_REMOTE_ALLOW_ATTACH` enables interactive terminal attach to remote sessions (input, resize, copy-mode). When `false` (default), remote sessions are view-only.

`KAWAI_REMOTE_ALLOW_CONTROL` enables destructive remote session management (create, kill, rename) via the UI. Setting this to `true` implies `REMOTE_ALLOW_ATTACH=true`. Kill and rename are restricted to Kawai-managed sessions — externally-discovered remote sessions cannot be killed or renamed even with control enabled.

`KAWAI_LOG_WATCH_MODE` selects the log detection strategy: `watch` (default) uses `fs.watch` for instant file-change detection, `poll` falls back to periodic directory scanning. Use `poll` if you experience issues with filesystem notifications (e.g., on network-mounted home directories). On Linux, watch mode automatically includes a 15-second fallback poll since `fs.watch({ recursive: true })` has known platform bugs.

Paste text or files directly into the terminal prompt. Desktop clipboard paste and file drops upload device files and insert their paths without pressing Enter. On mobile, **Paste** opens a dialog with a field for native clipboard paste and **Choose files** for selecting one or more files. File uploads accept any extension, up to 40 MB per file. Files are stored temporarily on the Kawai host; uploads are unavailable for SSH sessions.

The mobile dialog works the same over HTTP and HTTPS. Touch and hold in the field to paste, or select **Choose files**. Either action inserts directly into the existing terminal prompt without submitting it. Automatic clipboard reads elsewhere depend on browser support and permission and require HTTPS or localhost.

`KAWAI_PASTE_IMAGE_MAX_BYTES` caps clipboard image uploads (default 40 MB, enough for full-resolution photos pasted as PNG). Image attachments support PNG, JPEG, GIF, and WebP.

**SSH multiplexing (recommended):** Each poll cycle opens SSH connections to every remote host. Enable SSH connection multiplexing to reuse connections and reduce overhead from ~200-500ms to ~5ms per poll. Add to your `~/.ssh/config`:

```
Host *
    ControlMaster auto
    ControlPath ~/.ssh/sockets/%r@%h-%p
    ControlPersist 600
```

Then create the sockets directory: `mkdir -p ~/.ssh/sockets && chmod 700 ~/.ssh/sockets`

## Logging

```
LOG_LEVEL=info                          # debug | info | warn | error (default: info)
LOG_FILE=~/.kawai/kawai.log             # default; set empty to disable file logging
```

Console output is pretty-printed in development, JSON in production (`NODE_ENV=production`). File output is always JSON. Set `LOG_FILE=` (empty) to disable file logging.

## Troubleshooting

### "open terminal failed: not a terminal" errors

If you see infinite `open terminal failed: not a terminal` errors, you need to upgrade Bun:

```bash
bun upgrade
```

**Root cause**: Bun versions prior to 1.3.6 had a bug where the `terminal` option in `Bun.spawn()` incorrectly set stdin to `/dev/null` instead of the PTY. Since `tmux attach` requires stdin to be a terminal, it fails immediately. This was fixed in Bun 1.3.6.

Claude chat also supports [per-session provider profiles](docs/claude-session-profiles.md).
