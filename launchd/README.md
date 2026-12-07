# launchd User Agents (macOS)

Run Kawai as a persistent launchd user agent that starts at login and restarts on crash, executing the release binary — no bun or source checkout required. Parallel to [`systemd/`](../systemd/) for Linux.

## Prerequisites

- macOS
- `tmux` in PATH (`brew install tmux`)

## Installation

```bash
./launchd/install.sh
```

The install script will:
1. Install the latest release (`bin/kawai` + `dist/client`) under `~/.kawai/app`, downloading `kawai-<platform>.tar.gz` when nothing is installed yet (`KAWAI_DIR` picks another home)
2. Generate a wrapper script (`kawai-run.sh`: PATH + locale, then exec the binary) and a log-rotate script (`kawai-log-rotate.sh`) in `~/.kawai/bin/`
3. Generate two plists in `~/Library/LaunchAgents/`
4. Load them via `launchctl`

Installs two agents:

- **`com.kawai`** — supervises Kawai. `KeepAlive` respawns on crash or clean exit (`SuccessfulExit: true`, so a completed self-update comes back on the new binary), `ThrottleInterval: 10` prevents tight restart loops.
- **`com.kawai.logrotate`** — hourly. Rotates `kawai.log`, `launchd.out.log`, and `launchd.err.log` under `~/.kawai/` at 50MB each using a copytruncate pattern (preserves pino's open file descriptor), keeps 5 gzipped archives per file.

After install, Kawai listens on `http://localhost:4040`.

## Commands

```bash
# Status
launchctl list | grep kawai

# Tail logs (structured JSON, same as in systemd setups)
tail -f ~/.kawai/kawai.log

# Launchd stdout/stderr (captures startup errors)
tail ~/.kawai/launchd.{out,err}.log

# Force restart
launchctl kickstart -k gui/$(id -u)/com.kawai

# Stop (e.g. before running `bun run dev` against port 4040)
launchctl unload ~/Library/LaunchAgents/com.kawai.plist

# Re-enable
launchctl load -w ~/Library/LaunchAgents/com.kawai.plist

# Manual log rotation (no-op below 50MB)
~/.kawai/bin/kawai-log-rotate.sh
```

## Uninstall

```bash
for label in com.kawai com.kawai.logrotate; do
  launchctl unload ~/Library/LaunchAgents/$label.plist 2>/dev/null || true
  rm -f ~/Library/LaunchAgents/$label.plist
done
rm -rf ~/.kawai/bin ~/.kawai/app
# To also remove data: rm -rf ~/.kawai
```

## Optional: tmux-crash watchdog

Kawai tracks Hibernating sessions in `~/.kawai/kawai.db`, keeps them dormant across restarts, and lets you wake them manually from the UI. But when the tmux server crashes mid-flight, Kawai's process keeps running with stale handles — attached PTYs are dead and the base tmux session does not come back until Kawai restarts. Until then, the UI stays broken.

A small 30-second polling agent that kickstarts Kawai whenever the base session disappears solves this. Opt-in because it's only needed if you've actually seen tmux crash on your machine.

Create the script:

```bash
cat > ~/.kawai/bin/tmux-kawai-watchdog.sh << 'EOF'
#!/bin/bash
export PATH="$(dirname "$(command -v tmux)"):/usr/local/bin:/usr/bin:/bin"
SESSION="${TMUX_SESSION:-kawai}"
STATE_DIR="${KAWAI_STATE_DIR:-$HOME/.kawai}"
PID_FILE="${KAWAI_TMUX_PID_FILE:-$STATE_DIR/tmux-server.pid}"

remember_server() {
  local pid temp
  pid="$(tmux display-message -p -t "=$SESSION" '#{pid}')" || return 1
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  mkdir -p "$STATE_DIR"
  temp="$PID_FILE.$$.tmp"
  (umask 077; printf '%s\n' "$pid" > "$temp")
  mv "$temp" "$PID_FILE"
}

if tmux has-session -t "=$SESSION" 2>/dev/null; then
  remember_server
  exit 0
fi

# The server is reachable but only the managed base session is missing.
# Restart Kawai so ensureSession() recreates it; no socket repair signal
# is needed.
if tmux list-sessions >/dev/null 2>&1; then
  launchctl kickstart -k "gui/$(id -u)/com.kawai"
  exit $?
fi

if read -r pid < "$PID_FILE" 2>/dev/null &&
   [[ "$pid" =~ ^[0-9]+$ ]] &&
   kill -0 "$pid" 2>/dev/null &&
   [[ "$(basename "$(ps -p "$pid" -o comm= 2>/dev/null)")" == tmux ]]; then
  kill -USR1 "$pid"
  sleep 0.2
  if tmux has-session -t "=$SESSION" 2>/dev/null; then
    remember_server
    exit 0
  fi
  if tmux list-sessions >/dev/null 2>&1; then
    launchctl kickstart -k "gui/$(id -u)/com.kawai"
    exit $?
  fi
  echo "Live tmux server $pid did not recreate its socket; refusing to replace it" >&2
  exit 1
fi

launchctl kickstart -k "gui/$(id -u)/com.kawai"
EOF
chmod +x ~/.kawai/bin/tmux-kawai-watchdog.sh
```

Create the plist:

```bash
cat > ~/Library/LaunchAgents/com.kawai.tmux-watchdog.plist << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.kawai.tmux-watchdog</string>
  <key>ProgramArguments</key>
  <array><string>$HOME/.kawai/bin/tmux-kawai-watchdog.sh</string></array>
  <key>StartInterval</key><integer>30</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>/tmp/kawai-tmux-watchdog.log</string>
  <key>StandardErrorPath</key><string>/tmp/kawai-tmux-watchdog.log</string>
</dict>
</plist>
EOF
launchctl load -w ~/Library/LaunchAgents/com.kawai.tmux-watchdog.plist
```

The watchdog records the tmux server PID while the session is healthy. If the
socket file disappears while that server is still alive, it sends `SIGUSR1` so
tmux recreates the socket. It restarts Kawai only when the recorded server
is no longer running. This prevents a replacement tmux server from orphaning
live panes behind an unlinked socket. `ensureSession()` applies the same
fail-closed recovery during normal Kawai refreshes.

Note: if you `tmux kill-session -t kawai` while Kawai is loaded, the watchdog will restore it within 30s. To stop cleanly, `launchctl unload ~/Library/LaunchAgents/com.kawai.plist` first.

## Notes

- The plist sets `LANG=en_US.UTF-8`. LaunchAgents start with a bare environment; without this, tmux renders non-ASCII characters as `?` or stripped bytes.
- The wrapper script sets PATH and the locale, exports `KAWAI_LAUNCHD_LABEL=com.kawai` (so a completed self-update restarts this agent), and execs the installed binary.
- Override the log path via the `LOG_FILE` env var (respected by Kawai and the rotate script).
- Override the tmux session name via `TMUX_SESSION` (respected by Kawai and the watchdog).
- Set a distinct `KAWAI_TMUX_PID_FILE` for each Kawai instance that uses a separate tmux socket.

## Upgrading from agentboard

A host installed before the rename runs the `com.agentboard` and
`com.agentboard.logrotate` agents from `~/.agentboard/app`. They keep working:
the in-app update installs the renamed build into the same root (as both
`bin/agentboard` and `bin/kawai`) and restarts `com.agentboard`, the label that
launched it.

To move the host to the new agents, re-run `./launchd/install.sh`. It
installs the release under `~/.kawai/app`, unloads and removes the two legacy
plists so two agents never run the same server, then loads `com.kawai` and
`com.kawai.logrotate`. It never copies or deletes data: on its first start the
server backs up `~/.agentboard/agentboard.db` and moves the data into
`~/.kawai/` itself (see the README's
[Upgrading from agentboard](../README.md#upgrading-from-agentboard)). The old
`~/.agentboard/app` and `~/.agentboard/bin` stay in place; the installer
prints the command that removes them once the new agent runs. The launchd
capture logs (`launchd.out.log`, `launchd.err.log`) written before the switch
stay in `~/.agentboard/`.

If you created the tmux watchdog before the rename, recreate it from the
snippet above: the old script reads `~/.agentboard/tmux-server.pid`, which the
server moves to `~/.kawai/`. Unload and remove `com.agentboard.tmux-watchdog`
and `~/.agentboard/bin/tmux-agentboard-watchdog.sh` first. The new snippet reads `KAWAI_STATE_DIR` and `KAWAI_TMUX_PID_FILE`; the
server still reads a legacy `AGENTBOARD_TMUX_PID_FILE` (with a deprecation
warning) when the new name is unset.

Rollback: unload `com.kawai` and `com.kawai.logrotate`, follow the data
rollback in the README, then reload the legacy plists by running a pre-rename
checkout's `launchd/install.sh`.
