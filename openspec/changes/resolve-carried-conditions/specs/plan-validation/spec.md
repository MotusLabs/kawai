## ADDED Requirements

### Requirement: The owner resolves conditions of every gate from the view
With or without a report, the Validation section SHALL list the effective assessment's `start` and `acceptance` conditions (the newest alignment assessment if aligned-with-conditions), offering Resolve condition on each unresolved one with a required rationale, and showing a resolved one's rationale. In the report's alignment list, `ready` conditions keep their control, and an uncarried `start` or `acceptance` condition SHALL say why, show any recorded rationale, and offer no control.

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
- **WHEN** the revision has a report, an older alignment assessment carries a `start` or `acceptance` condition, and a newer alignment assessment exists
- **THEN** in the report's alignment list that older condition offers no Resolve condition control and says a newer assessment replaces it, showing its rationale if it was resolved, while its unresolved `ready` conditions still offer the control

#### Scenario: A newest assessment that carries no conditions
- **WHEN** the revision has a report and the newest alignment assessment is `aligned` and holds a `start` condition
- **THEN** in the report's alignment list that condition offers no Resolve condition control and says an `aligned` assessment carries no conditions, never that a newer assessment replaces it, showing its rationale if it was resolved

#### Scenario: A resolved condition becomes historical
- **WHEN** the revision has a report, the owner has resolved a carried `start` condition, and a newer alignment assessment is then recorded
- **THEN** the condition leaves the Start and acceptance conditions list, and its row in the report's alignment list says a newer assessment replaces it and still shows the owner's rationale, with no control and no hint

#### Scenario: Agents cannot resolve a start or acceptance condition
- **WHEN** an agent caller records a `resolve-condition` decision on a `start` condition, or on an `acceptance` condition
- **THEN** each is refused as owner-only and no decision is recorded
