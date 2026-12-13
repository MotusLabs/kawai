## ADDED Requirements

### Requirement: The owner resolves conditions of every gate from the view
With or without a report, the Validation section SHALL list the effective assessment's `start` and `acceptance` conditions, from the newest alignment assessment when it is aligned-with-conditions. It SHALL offer Resolve condition on each unresolved one, naming its text and gate and requiring a rationale, and show a resolved one's rationale. `ready` conditions keep their control. Other `start` or `acceptance` conditions SHALL say why they are not carried.

#### Scenario: Two start conditions on an approved revision
- **WHEN** an approved revision has a Ready report and its effective assessment carries two unresolved `start` conditions
- **THEN** the Validation section offers Resolve condition on each, and the Start dialog lists `start-conditions-resolved` quoting both, with Start disabled

#### Scenario: Resolving one start condition
- **WHEN** the owner resolves one of the two `start` conditions with a rationale and reloads the page
- **THEN** that condition shows resolved with the rationale and a Validate again hint, the standing is Out of date naming assessments or decisions, the other condition still offers Resolve condition, and the Start dialog lists `validation-current` and `start-conditions-resolved` still quoting both, with Start disabled

#### Scenario: Start after revalidation
- **WHEN** the owner validates again after resolving one of two `start` conditions
- **THEN** the Start dialog no longer lists `validation-current` and lists `start-conditions-resolved` quoting only the other condition

#### Scenario: Every start condition resolved
- **WHEN** the owner resolves the second `start` condition and validates again
- **THEN** the Start dialog lists neither `validation-current` nor `start-conditions-resolved`

#### Scenario: A start condition resolved before any report
- **WHEN** a standing revision has no report and the owner resolves a `start` condition of its effective assessment
- **THEN** the Validation section shows that condition resolved with the rationale and a Validate before Start hint

#### Scenario: Acceptance condition releases a held change
- **WHEN** a running change waits on an unresolved `acceptance` condition and the owner resolves it from the Validation section
- **THEN** the change no longer names a condition wait and its Resolve condition attention item clears, with no new report

#### Scenario: An older assessment's conditions are not carried
- **WHEN** an older alignment assessment carries an unresolved `start` or `acceptance` condition and a newer alignment assessment exists
- **THEN** that older condition offers no Resolve condition control and says a newer assessment replaces it, while its unresolved `ready` conditions still offer the control

#### Scenario: A newest assessment that carries no conditions
- **WHEN** the newest alignment assessment is `aligned` and holds a `start` condition
- **THEN** that condition offers no Resolve condition control and says an `aligned` assessment carries no conditions, never that a newer assessment replaces it

#### Scenario: Agents cannot resolve a start or acceptance condition
- **WHEN** an agent caller records a `resolve-condition` decision on a `start` condition, or on an `acceptance` condition
- **THEN** each is refused as owner-only and no decision is recorded
