#!/bin/bash
# Install Kawai as a persistent launchd user agent on macOS, running the
# release binary installed under ~/.kawai/app — the same root the in-app
# updater owns. The latest platform tarball is downloaded when nothing is
# installed yet; the git checkout is never a write target.
#
# A host still running the legacy com.agentboard and com.agentboard.logrotate
# agents is moved over: both are unloaded and their plists removed before the
# com.kawai agents load. Data is never copied or deleted here; the server
# moves ~/.agentboard into ~/.kawai on its first start. The old install root
# (~/.agentboard/app and ~/.agentboard/bin) is left in place, and the command
# that removes it is printed for the operator to run.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LAUNCH_AGENTS="$HOME/Library/LaunchAgents"
# KAWAI_DIR picks the Kawai home; the legacy AGENTBOARD_DIR is still read.
KAWAI_DIR="${KAWAI_DIR:-${AGENTBOARD_DIR:-$HOME/.kawai}}"
BIN_DIR="$KAWAI_DIR/bin"
APP_DIR="$KAWAI_DIR/app"
BIN_PATH="$APP_DIR/bin/kawai"
LEGACY_HOME="$HOME/.agentboard"
LEGACY_LABELS="com.agentboard com.agentboard.logrotate"

# Bun is no longer required to run the server itself; it is only prepended to
# the session PATH when present, for the agent CLIs the sessions launch.
BUN_PATH="$(command -v bun || true)"
BUN_DIR=""
if [ -n "$BUN_PATH" ]; then
    BUN_DIR="$(dirname "$BUN_PATH"):"
fi

TMUX_PATH="$(command -v tmux || true)"
if [ -z "$TMUX_PATH" ]; then
    echo "Error: tmux not found in PATH (brew install tmux)"
    exit 1
fi
TMUX_DIR="$(dirname "$TMUX_PATH")"

# --- Install the release binary unless one is already present.
if [ ! -x "$BIN_PATH" ]; then
    case "$(uname -s)/$(uname -m)" in
        Darwin/arm64)  PLATFORM="darwin-arm64" ;;
        Darwin/x86_64) PLATFORM="darwin-x64" ;;
        Linux/x86_64)  PLATFORM="linux-x64" ;;
        Linux/aarch64|Linux/arm64) PLATFORM="linux-arm64" ;;
        *) echo "Error: unsupported platform $(uname -s)/$(uname -m)"; exit 1 ;;
    esac
    TARBALL="kawai-$PLATFORM.tar.gz"
    echo "Downloading latest release ($TARBALL) to $APP_DIR"
    mkdir -p "$APP_DIR"
    TMP_TARBALL="$(mktemp "${KAWAI_DIR}/install-XXXXXX.tar.gz")"
    trap 'rm -f "$TMP_TARBALL"' EXIT
    curl -fsSL "https://github.com/MotusLabs/kawai/releases/latest/download/$TARBALL" -o "$TMP_TARBALL"
    tar -xzf "$TMP_TARBALL" -C "$APP_DIR"
    rm -f "$TMP_TARBALL"
    trap - EXIT
fi

# Guard against paths containing characters that would corrupt plist XML or
# allow shell re-evaluation inside the generated wrapper. The generated scripts
# embed these paths inside double-quoted shell strings, so shell metachars
# (especially $, `, \) could trigger command substitution at service launch
# even if the user's path only looked unusual (e.g. a repo cloned under
# /tmp/foo$(bar)). Reject up front instead of trying to escape correctly.
for var in HOME APP_DIR TMUX_PATH; do
    case "${!var}" in
        *[\<\>\&\"\'\$\`\\\;\|\(\)]*)
            echo "Error: \$$var contains characters unsafe for plist XML or shell: ${!var}"
            exit 1 ;;
    esac
done

mkdir -p "$LAUNCH_AGENTS" "$BIN_DIR"

echo "Installing Kawai LaunchAgents with:"
echo "  Binary: $BIN_PATH"
echo "  Tmux:   $TMUX_PATH"
echo ""

# --- Wrapper script: sets PATH + UTF-8 locale, then execs the release
# binary from the app root. LaunchAgents start with a bare env; without LANG
# set, tmux mangles unicode. PATH covers common agent install locations
# (~/.local/bin for tools like claude and cursor-agent, Homebrew,
# ~/.cargo/bin, ~/go/bin) so that tmux windows spawned by Kawai can find
# whichever CLI the user launches.
cat > "$BIN_DIR/kawai-run.sh" << EOF
#!/bin/bash
export PATH="${BUN_DIR}$TMUX_DIR:$HOME/.local/bin:$HOME/bin:$HOME/.cargo/bin:$HOME/go/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin"
export HOME="$HOME"
export NODE_ENV=production
export KAWAI_LAUNCHD_LABEL=com.kawai
export LANG=en_US.UTF-8
export LC_ALL=en_US.UTF-8
export LC_CTYPE=en_US.UTF-8
cd "$APP_DIR"
exec "$BIN_PATH"
EOF
chmod +x "$BIN_DIR/kawai-run.sh"

# --- Logrotate script: copytruncate pattern so pino's open fd stays valid.
# Rotates kawai.log (pino output) plus the launchd stdout/stderr capture
# files — without this, KeepAlive crash-loops can fill $HOME with the launchd
# capture logs while pino's rotation only ever touched kawai.log.
cat > "$BIN_DIR/kawai-log-rotate.sh" << 'EOF'
#!/bin/bash
set -euo pipefail
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
LOG_DIR="${LOG_DIR:-$HOME/.kawai}"
MAX_BYTES=$((50 * 1024 * 1024))
KEEP=5

rotate_if_large() {
    local log="$1"
    [ -f "$log" ] || return 0
    local size
    size=$(stat -f%z "$log" 2>/dev/null || echo 0)
    [ "$size" -ge "$MAX_BYTES" ] || return 0

    rm -f "$log.$KEEP.gz"
    for i in $(seq $((KEEP - 1)) -1 1); do
        [ -f "$log.$i.gz" ] && mv "$log.$i.gz" "$log.$((i+1)).gz"
    done

    cp "$log" "$log.1"
    : > "$log"
    gzip -f "$log.1"
}

# Rotate pino output and the launchd stdout/stderr captures.
rotate_if_large "$LOG_DIR/kawai.log"
rotate_if_large "$LOG_DIR/launchd.out.log"
rotate_if_large "$LOG_DIR/launchd.err.log"
EOF
chmod +x "$BIN_DIR/kawai-log-rotate.sh"

# --- Main service plist.
cat > "$LAUNCH_AGENTS/com.kawai.plist" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.kawai</string>
  <key>ProgramArguments</key>
  <array><string>$BIN_DIR/kawai-run.sh</string></array>
  <key>WorkingDirectory</key><string>$APP_DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>Crashed</key><true/>
    <!-- Relaunch after a clean exit too, so a completed self-update (which
         exits the old process) comes back on the new binary. -->
    <key>SuccessfulExit</key><true/>
  </dict>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>LANG</key><string>en_US.UTF-8</string>
    <key>LC_ALL</key><string>en_US.UTF-8</string>
    <key>LC_CTYPE</key><string>en_US.UTF-8</string>
  </dict>
  <key>StandardOutPath</key><string>$KAWAI_DIR/launchd.out.log</string>
  <key>StandardErrorPath</key><string>$KAWAI_DIR/launchd.err.log</string>
</dict>
</plist>
EOF

# --- Logrotate plist.
cat > "$LAUNCH_AGENTS/com.kawai.logrotate.plist" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.kawai.logrotate</string>
  <key>ProgramArguments</key>
  <array><string>$BIN_DIR/kawai-log-rotate.sh</string></array>
  <key>StartInterval</key><integer>3600</integer>
  <key>EnvironmentVariables</key>
  <dict>
    <key>HOME</key><string>$HOME</string>
    <key>LOG_DIR</key><string>$KAWAI_DIR</string>
  </dict>
  <key>StandardOutPath</key><string>/tmp/kawai-logrotate.log</string>
  <key>StandardErrorPath</key><string>/tmp/kawai-logrotate.log</string>
</dict>
</plist>
EOF

# --- Retire the legacy agents, so two agents never run the same server.
for label in $LEGACY_LABELS; do
    if [ -f "$LAUNCH_AGENTS/$label.plist" ]; then
        echo "Retiring the legacy $label agent"
        launchctl unload -w "$LAUNCH_AGENTS/$label.plist" 2>/dev/null || true
        rm -f "$LAUNCH_AGENTS/$label.plist"
    fi
done

# --- Load (idempotent: unload first if already loaded).
for label in com.kawai com.kawai.logrotate; do
    launchctl unload "$LAUNCH_AGENTS/$label.plist" 2>/dev/null || true
    launchctl load -w "$LAUNCH_AGENTS/$label.plist"
done

echo "Kawai LaunchAgents installed and loaded."
echo ""
echo "Useful commands:"
echo "  launchctl list | grep kawai                              # Status"
echo "  tail -f ~/.kawai/kawai.log                               # Logs"
echo "  launchctl kickstart -k gui/\$(id -u)/com.kawai            # Restart"
echo "  launchctl unload ~/Library/LaunchAgents/com.kawai.plist  # Stop"
echo ""
echo "See launchd/README.md for optional tmux-crash watchdog."
if [ -d "$LEGACY_HOME/app" ] || [ -d "$LEGACY_HOME/bin" ]; then
    echo ""
    echo "The old install root is no longer used. Once Kawai runs, you may remove it:"
    echo "  rm -rf \"$LEGACY_HOME/app\" \"$LEGACY_HOME/bin\""
fi
