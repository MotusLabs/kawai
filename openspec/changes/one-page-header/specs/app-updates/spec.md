# Spec Delta

## MODIFIED Requirements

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
