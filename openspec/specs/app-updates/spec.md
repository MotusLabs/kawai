# app-updates Specification

## Purpose

Discover newer kawai releases, surface them in the running dashboard, and apply an update in place across bare, systemd, and launchd deployments.

## Requirements

### Requirement: Update discovery compares base versions
The server SHALL compare the latest GitHub Release's `MAJOR.MINOR.PATCH` base against the running build's base and SHALL report an update only when the latest base is greater. A newer PR-suffixed build of the same base MUST NOT count as an update, and a running build at or ahead of the latest base MUST NOT report one.

#### Scenario: Base version bump is an update
- **WHEN** the running build is `1.0.0-321` and the latest release is `1.1.0-12`
- **THEN** the server reports an update to `1.1.0-12`

#### Scenario: Newer build of the same base is not an update
- **WHEN** the running build is `1.0.0-321` and the latest release is `1.0.0-400`
- **THEN** the server reports no update

#### Scenario: Running build is ahead of the latest release
- **WHEN** the running build is `1.1.0-3` and the latest release is `1.0.0-400`
- **THEN** the server reports no update

### Requirement: Update checks fail silent
Update discovery SHALL run on server startup and periodically thereafter, and MUST NOT change the UI when the network is unavailable, the releases API returns an error, or no newer release exists.

#### Scenario: Offline check produces no signal
- **WHEN** a check cannot reach the releases API
- **THEN** the UI is unchanged and no error is shown

#### Scenario: No newer release produces no signal
- **WHEN** a check succeeds and the latest base is not greater than the running base
- **THEN** no update chip is shown

### Requirement: Update availability appears as a persistent header chip
While an update is available, the page header SHALL show a small persistent chip naming the target version, in Sessions and in Team mode. Below 768 px the chip SHALL show only its icon, and its accessible name SHALL name the target version. The chip MUST NOT be a transient toast, and it SHALL disappear once the running build's base is current.

#### Scenario: Chip appears when an update is found
- **WHEN** discovery reports an update to `1.1.0-12`
- **THEN** the page header shows a persistent chip naming `1.1.0`, in Sessions and in Team mode

#### Scenario: Chip is not a toast
- **WHEN** the chip has been visible longer than a transient notification timeout
- **THEN** it is still shown

#### Scenario: Chip clears after a successful update
- **WHEN** the server restarts on a build whose base matches the latest release
- **THEN** the chip is not shown

#### Scenario: The phone chip is an icon
- **WHEN** discovery reports an update to `1.1.0-12` and the viewport is below 768 px wide
- **THEN** the chip shows its icon and no version text, and its accessible name is `Update available: 1.1.0`

### Requirement: Update install verifies the tarball before extracting
Applying an update SHALL download the release tarball for the running platform and verify that tarball's SHA256 against an entry in the release's published checksum file **before** extracting it and before any write to the live install root. The tarball SHALL be `kawai-<platform>.tar.gz`. A mismatch, a missing checksum file, or a missing entry for that tarball MUST refuse the update and leave the running install unchanged. There is no alternate acceptance path.

#### Scenario: Checksum mismatch refuses the update
- **WHEN** the downloaded tarball's SHA256 does not match its published entry
- **THEN** the update stops before extract and the existing install is left unchanged

#### Scenario: Missing checksum file refuses the update
- **WHEN** the target release has no checksum file, or the file has no entry for the platform tarball
- **THEN** the update stops with an error naming the missing checksum and the existing install is left unchanged

#### Scenario: Matching checksum proceeds
- **WHEN** the downloaded tarball's SHA256 matches its published entry
- **THEN** the update proceeds to extract into a staging location outside the live install root

#### Scenario: Kawai tarball is downloaded
- **WHEN** the renamed build updates on `linux-x64`
- **THEN** it downloads and verifies `kawai-linux-x64.tar.gz`

### Requirement: Update install places both installed paths
A successful update SHALL place the new `kawai` executable and the new `dist/client` frontend bundle in the discovered install root. An install root whose executable is the legacy `bin/agentboard` SHALL be accepted, and the update SHALL place the new executable at both `bin/kawai` and `bin/agentboard` so existing service definitions keep starting it. Because `dist/client` is a directory, the update MUST NOT assume it is replaceable by a single rename over a non-empty directory.

#### Scenario: Both paths are replaced
- **WHEN** an update completes successfully against an install root
- **THEN** the install root's `bin/kawai` and `dist/client` both come from the new release

#### Scenario: Legacy install root is updated in place
- **WHEN** an update runs from `~/.agentboard/app/bin/agentboard`
- **THEN** `~/.agentboard/app/bin/agentboard`, `~/.agentboard/app/bin/kawai`, and `~/.agentboard/app/dist/client` all come from the new release, and the service restarts on it

#### Scenario: Partial layout is refused
- **WHEN** the discovered install root does not contain the expected binary and client bundle paths
- **THEN** the update is refused with an error naming the unexpected layout

#### Scenario: Unknown binary name is refused
- **WHEN** the compiled binary runs under a name other than `kawai` or `agentboard`
- **THEN** the update is refused with an error naming the unexpected layout

### Requirement: Update install restores the install when a swap step fails
Each live path SHALL be moved aside before its replacement is moved in, and if any swap step fails every already-swapped path SHALL be restored from its aside copy so the install is unchanged.

#### Scenario: Failure mid-swap restores the install
- **WHEN** placing either path fails after the other has already been swapped
- **THEN** every swapped path is restored from its aside copy and the install matches the pre-update state

### Requirement: Update restarts the running deployment
After replacing files, the update action SHALL restart the running server so the new build takes over: the systemd unit for a systemd deployment, the launchd agent for a launchd deployment, and the current process otherwise.

#### Scenario: Systemd deployment restarts its unit
- **WHEN** the update completes on a systemd-managed server
- **THEN** its service unit is restarted and the new build serves subsequent requests

#### Scenario: Launchd deployment restarts its agent
- **WHEN** the update completes on a launchd-managed server
- **THEN** its launch agent is restarted and the new build serves subsequent requests

#### Scenario: Bare deployment restarts in place
- **WHEN** the update completes on a server with no service manager
- **THEN** the new binary takes over the server's port without requiring a manual re-download

### Requirement: Source checkouts install the release binary without rebuilding
When discovery finds a newer release while running from source, the update action SHALL install the release binary into the user's Kawai application directory (`~/.kawai/app`) and MUST NOT modify the git working tree or rebuild from source.

#### Scenario: Source install lands the binary
- **WHEN** the update action runs while the server is executing from a source checkout
- **THEN** the release binary and client bundle are installed under `~/.kawai/app` as `bin/kawai` and `dist/client`

#### Scenario: Git tree is untouched
- **WHEN** the update action runs while the server is executing from a source checkout
- **THEN** no tracked or untracked file in the checkout is created, modified, or deleted

### Requirement: Service installers run the release binary
The systemd and launchd install scripts SHALL install and start the release binary rather than a source checkout's `bun run start`, and SHALL configure restart behavior such that a completed update can restart the deployment.

#### Scenario: Systemd unit runs the binary
- **WHEN** the systemd install script completes
- **THEN** the enabled unit's start command is the installed release binary and the service comes back after a stop

#### Scenario: Launchd agent runs the binary
- **WHEN** the launchd install script completes
- **THEN** the loaded agent's program is the installed release binary and the agent comes back after a kick
