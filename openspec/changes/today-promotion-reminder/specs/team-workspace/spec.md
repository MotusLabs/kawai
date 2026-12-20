## ADDED Requirements

### Requirement: Today reminds the owner of plans awaiting promotion
While the shown team has open plans whose displayed state is Awaiting promotion, Today SHALL list each by title under **Awaiting promotion** with a **Promote** button that opens the plan in the Plans area and focuses its first enabled Promote control, falling back to the plan's title when none is enabled. A plan SHALL leave the list once its displayed state is anything else. The list SHALL be absent while no plan awaits promotion and SHALL raise no attention item or toast.

#### Scenario: A plan awaiting promotion is listed
- **WHEN** an integration plan's last change has landed and its work is unpromoted, and the human opens Today
- **THEN** Today lists the plan by title under Awaiting promotion with a Promote button

#### Scenario: Promote opens the plan's Promote control
- **WHEN** the human activates Promote on a listed plan while connected and no promotion request waits
- **THEN** the Plans area shows that plan and its first enabled Promote control has focus

#### Scenario: Promote while disconnected focuses the plan title
- **WHEN** the human activates Promote on a listed plan while disconnected
- **THEN** the Plans area shows that plan with focus on its title, not on a disabled control

#### Scenario: A promoted plan leaves the list
- **WHEN** a promotion merges and no branch of the plan holds landed work that is not promoted
- **THEN** the plan is no longer listed under Awaiting promotion

#### Scenario: A partial promotion keeps the reminder
- **WHEN** a promotion of one of the plan's branches merges while another branch still holds landed work that is not promoted
- **THEN** the plan stays listed under Awaiting promotion

#### Scenario: A cancelled promotion keeps the reminder
- **WHEN** the plan's promotion is cancelled before it merges
- **THEN** the plan stays listed under Awaiting promotion

#### Scenario: A closed plan leaves the list
- **WHEN** the owner completes the plan with a reason, or cancels it
- **THEN** the plan is no longer listed

#### Scenario: Another team's plans are not listed
- **WHEN** the human switches Today to another team
- **THEN** only that team's plans awaiting promotion are listed, and the section is absent when it has none

#### Scenario: The reminder raises no attention item
- **WHEN** a plan starts awaiting promotion
- **THEN** no Needs you item, toast or rail count is added for it
