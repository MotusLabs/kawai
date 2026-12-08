# Systemd User Service

Run Kawai as a persistent systemd user service that starts on boot,
executing the release binary — no bun or source checkout required.

## Prerequisites

- Linux with systemd
- `loginctl enable-linger $USER` (allows user services to run without an active session)

## Installation

```bash
# Enable lingering for your user (required for service to run after logout)
loginctl enable-linger $USER

# Run the install script
./systemd/install.sh
```

The install script will:
1. Install the latest release (`bin/kawai` + `dist/client`) under
   `~/.kawai/app`, downloading `kawai-<platform>.tar.gz` when nothing is
   installed yet (`KAWAI_DIR` picks another home)
2. Generate `kawai.service` in `~/.config/systemd/user` with
   `ExecStart` pointing at the installed binary and `Restart=always`, so the
   service comes back after a clean exit and a completed in-app update can
   restart the deployment
3. Enable and start the service

Self-updates land in the same `~/.kawai/app` root and restart the unit
through `systemctl --user restart kawai`.

## Commands

```bash
# Check status
systemctl --user status kawai

# View logs
journalctl --user -u kawai -f

# Restart (also how a completed self-update takes over)
systemctl --user restart kawai

# Stop the service
systemctl --user stop kawai

# Disable (won't start on boot)
systemctl --user disable kawai
```

## Uninstall

```bash
systemctl --user stop kawai
systemctl --user disable kawai
rm ~/.config/systemd/user/kawai.service
systemctl --user daemon-reload
```

## Upgrading from agentboard

A host installed before the rename runs `agentboard.service` from
`~/.agentboard/app`. That unit keeps working: its in-app update installs the
renamed build into the same root (as both `bin/agentboard` and `bin/kawai`)
and restarts `agentboard.service`, the unit that launched it.

To move the host to the new unit, re-run `./systemd/install.sh`. It installs
the release under `~/.kawai/app`, disables and removes `agentboard.service`
(and its drop-in directory) so two services never run the same server, then
enables and starts `kawai.service`. It never copies or deletes data: on its
first start the server backs up `~/.agentboard/agentboard.db` and moves the
data into `~/.kawai/` itself (see the README's
[Upgrading from agentboard](../README.md#upgrading-from-agentboard)). The old
`~/.agentboard/app` and `~/.agentboard/bin` stay in place; the installer
prints the command that removes them once the new service runs.

Rollback: stop `kawai.service`, follow the data rollback in the README, then
restore the old unit by installing a pre-rename release (its
`systemd/install.sh` writes `agentboard.service`) and
`systemctl --user disable --now kawai`.
