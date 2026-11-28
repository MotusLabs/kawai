## ADDED Requirements

### Requirement: Custom terminal command starts from /bin/bash
When the New Session dialog enters Custom command mode for a Terminal session without an explicit initial command, the command input SHALL hold `/bin/bash`. This applies when the user picks the `Custom` preset by click or arrow key, and when the dialog opens with no command presets. The user MAY edit or clear the value. An initial command that matches no preset SHALL keep its own value, and choosing a preset SHALL fill that preset's command.

#### Scenario: Picking Custom fills /bin/bash
- **WHEN** a user selects Terminal in the New Session dialog and clicks the `Custom` command preset
- **THEN** the `Enter command...` input holds `/bin/bash` and `Custom` is the checked preset

#### Scenario: Arrowing onto Custom fills /bin/bash
- **WHEN** a user moves the command preset selection onto `Custom` with an arrow key
- **THEN** the command input holds `/bin/bash`

#### Scenario: Creating with the untouched default runs bash
- **WHEN** a user picks `Custom`, leaves the input unchanged, and creates the Terminal session
- **THEN** the session is created with the command `/bin/bash`, and the first-prompt selector, when shown, defaults to no prompt

#### Scenario: An edited custom command is kept
- **WHEN** a user picks `Custom` and replaces `/bin/bash` with another command before creating
- **THEN** the session is created with the replacement command

#### Scenario: No presets configured
- **WHEN** the dialog opens for a Terminal session with no command presets and no initial command
- **THEN** the command input holds `/bin/bash`

#### Scenario: An unmatched initial command is not replaced
- **WHEN** the dialog opens with an initial command that matches no preset
- **THEN** Custom mode is active and the command input holds that initial command, not `/bin/bash`

#### Scenario: Leaving Custom restores the preset command
- **WHEN** a user picks `Custom` and then picks a preset
- **THEN** the command input holds that preset's full command
