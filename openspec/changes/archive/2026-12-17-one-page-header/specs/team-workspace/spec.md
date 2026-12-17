# Spec Delta

## MODIFIED Requirements

### Requirement: Team mode has its own shell
The Team page SHALL render in its own shell exactly when the URL names a team location, without mounting the session navigator. Its page header SHALL be the one Sessions shows, with the team switcher after the heading; at 768 px and wider the command palette is among its actions, and below 768 px the header follows the compact page header. Switching to Sessions SHALL leave the team route without changing the selected chat. The mode SHALL toggle with ⌘. except while focus is in a text field.

#### Scenario: Areas are grouped by work
- **WHEN** Team mode renders its rail
- **THEN** it shows Today; Work: Plans, Tasks, Conversations; Direction: Strategy; Team: Agents, Insights, Outbound audit

#### Scenario: Team mode hides the session navigator
- **WHEN** the human switches to Team from a chat
- **THEN** the team's last area is shown full width, the session navigator is not shown, the page header shows the team switcher and no New session, and the selected chat is unchanged

#### Scenario: Switching back restores the chat
- **WHEN** the human switches from Team to Sessions
- **THEN** the previously selected chat is shown and the URL no longer names a team location

#### Scenario: The shortcut leaves typing alone
- **WHEN** focus is in a message composer in Team mode and the human presses ⌘.
- **THEN** the mode does not change

#### Scenario: Switching teams keeps the area
- **WHEN** the human is on Tasks of team A and picks team B in the team switcher
- **THEN** Tasks of team B is shown

## ADDED Requirements

### Requirement: Sessions and Team share one page header
Both modes SHALL show one page header: the Sessions | Team switch, the context heading, the mode's context control (Sessions: Back to Team when offered; Team: the team switcher), then the mode's actions, the update chip while an update exists, and the connection state. At 768 px and wider the actions SHALL be New session or the command palette, followed by Settings and the Tailscale address when known; narrower, the compact page header applies. The navigator SHALL have no header.

#### Scenario: Both modes show the same header
- **WHEN** at desktop width the human views Sessions, then Team
- **THEN** Sessions' page header shows, in order, the mode switch, the heading, New session, Settings and the connection state, and Team's shows the mode switch, the heading, the team switcher, the command palette, Settings and the connection state

#### Scenario: Back to Team follows the heading
- **WHEN** the human opens a terminal session from Team
- **THEN** Sessions' page header shows Back to Team directly after the heading

#### Scenario: The session navigator has no header
- **WHEN** Sessions is shown at desktop width
- **THEN** the page shows one context heading, one New session control and one Settings control, all inside the page header, and the session navigator starts with its filter row

### Requirement: Phones show the compact page header
Below 768 px both modes SHALL show the page header compact: a whole 48 px tall, with Sessions | Team targets at least 44 px tall, no Settings and no Tailscale address. Its controls SHALL NOT overlap; the heading and team switcher truncate. New session SHALL stay in the terminal pane's header (a terminal or no selection); a selected chat offers none. Team's actions SHALL hold More areas: Strategy, Agents, Insights and Outbound audit, no Sessions; the mode switch returns to Sessions.

#### Scenario: The compact header on a phone
- **WHEN** the viewport is 390 or 360 px wide and the server reports a Tailscale address, in Sessions and in Team
- **THEN** the page header is 48 px tall, its Sessions and Team targets are at least 44 px tall, and it shows no Settings control and no Tailscale address

#### Scenario: Phone Sessions leaves New session to the pane
- **WHEN** Sessions shows the terminal pane on a 390 px wide viewport
- **THEN** the page header has no New session control, and the terminal pane's header offers it

#### Scenario: The More areas menu leaves Sessions to the mode switch
- **WHEN** on a phone the human opens More areas in Team
- **THEN** it lists Strategy, Agents, Insights and Outbound audit and no Sessions entry, and choosing Sessions in the page header's mode switch shows Sessions

#### Scenario: A long team name truncates on a phone
- **WHEN** Team is shown on a 390 or 360 px wide viewport for a team whose name is wider than the header's free space
- **THEN** the team switcher and the heading are cut short, and no two of the header's controls overlap
