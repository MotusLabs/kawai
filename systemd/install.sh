#!/bin/bash
# Install Kawai as a systemd user service running the release binary.
#
# The release (bin/kawai + dist/client) is installed under ~/.kawai/app — the
# same root the in-app updater owns — downloading the latest platform tarball
# when nothing is installed yet. The unit runs the binary directly (no bun, no
# source checkout) with Restart=always so the service comes back after a
# clean exit, which is what lets a completed self-update restart the
# deployment.
#
# A host still running the legacy agentboard.service is moved over: the old
# unit is stopped, disabled, and removed with its drop-in directory before
# kawai.service starts. Data is never copied or deleted here; the server moves
# ~/.agentboard into ~/.kawai on its first start. The old install root
# (~/.agentboard/app and ~/.agentboard/bin) is left in place, and the command
# that removes it is printed for the operator to run.

set -e

SERVICE_NAME="kawai.service"
LEGACY_SERVICE_NAME="agentboard.service"
USER_SYSTEMD_DIR="$HOME/.config/systemd/user"
# KAWAI_DIR picks the Kawai home; the legacy AGENTBOARD_DIR is still read.
KAWAI_DIR="${KAWAI_DIR:-${AGENTBOARD_DIR:-$HOME/.kawai}}"
APP_DIR="$KAWAI_DIR/app"
BIN_PATH="$APP_DIR/bin/kawai"
LEGACY_HOME="$HOME/.agentboard"

# PATH for the tmux windows and agent CLIs the sessions launch; bun is no
# longer required to run the server itself, so it is only prepended when
# present.
EXTRA_PATH="$HOME/.local/bin:$HOME/bin:/usr/local/bin:/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin"
BUN_PATH="$(command -v bun || true)"
if [ -n "$BUN_PATH" ]; then
    EXTRA_PATH="$(dirname "$BUN_PATH"):$EXTRA_PATH"
fi

# --- Install the release binary unless one is already present.
if [ ! -x "$BIN_PATH" ]; then
    case "$(uname -s)/$(uname -m)" in
        Linux/x86_64)  PLATFORM="linux-x64" ;;
        Linux/aarch64|Linux/arm64) PLATFORM="linux-arm64" ;;
        Darwin/arm64)  PLATFORM="darwin-arm64" ;;
        Darwin/x86_64) PLATFORM="darwin-x64" ;;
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

# --- Retire the legacy unit, so two services never run the same server.
if [ -f "$USER_SYSTEMD_DIR/$LEGACY_SERVICE_NAME" ]; then
    echo "Retiring the legacy $LEGACY_SERVICE_NAME"
    systemctl --user disable --now "$LEGACY_SERVICE_NAME"
    rm -f "$USER_SYSTEMD_DIR/$LEGACY_SERVICE_NAME"
    rm -rf "$USER_SYSTEMD_DIR/$LEGACY_SERVICE_NAME.d"
    systemctl --user daemon-reload
fi

echo "Installing $SERVICE_NAME with:"
echo "  Binary:  $BIN_PATH"
echo "  Root:    $APP_DIR"

# --- Generate the service file directly into the user unit directory (the
# git checkout is never a write target).
mkdir -p "$USER_SYSTEMD_DIR"
cat > "$USER_SYSTEMD_DIR/$SERVICE_NAME" << UNIT
[Unit]
Description=Kawai - Terminal session dashboard
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$BIN_PATH
Restart=always
RestartSec=5
Environment=NODE_ENV=production
Environment=KAWAI_SYSTEMD_UNIT=$SERVICE_NAME
Environment=PATH=$EXTRA_PATH

[Install]
WantedBy=default.target
UNIT

# Reload systemd
systemctl --user daemon-reload

# Enable and start the service
systemctl --user enable "$SERVICE_NAME"
systemctl --user start "$SERVICE_NAME"

echo ""
echo "Kawai service installed and started!"
echo ""
echo "Useful commands:"
echo "  systemctl --user status kawai   # Check status"
echo "  systemctl --user restart kawai  # Restart"
echo "  systemctl --user stop kawai     # Stop"
if [ -d "$LEGACY_HOME/app" ] || [ -d "$LEGACY_HOME/bin" ]; then
    echo ""
    echo "The old install root is no longer used. Once Kawai runs, you may remove it:"
    echo "  rm -rf \"$LEGACY_HOME/app\" \"$LEGACY_HOME/bin\""
fi
