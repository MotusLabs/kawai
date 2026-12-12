## ADDED Requirements

### Requirement: The owner resolves conditions of every gate from the view
The Validation section SHALL offer Resolve condition for each unresolved `ready` condition of any alignment assessment, and for each unresolved `start` or `acceptance` condition of the effective assessment: the newest, when aligned-with-conditions. The dialog SHALL name the condition's text and gate and require a rationale. A resolved condition SHALL show that it is resolved, with the rationale. A `start` condition SHALL reach Start only through a new report.

#### Scenario: Two start conditions on an approved revision
- **WHEN** an approved revision has a Ready report and its effective assessment carries two unresolved `start` conditions
- **THEN** the Validation section offers Resolve condition on each, and Start is refused as `start-conditions-resolved` quoting both

#### Scenario: Resolving one start condition
- **WHEN** the owner resolves one of the two `start` conditions with a rationale and reloads the page
- **THEN** that condition shows resolved with the rationale, the standing is Out of date naming assessments or decisions, and the other condition still offers Resolve condition

#### Scenario: Start after revalidation
- **WHEN** the owner validates again after resolving one of two `start` conditions
- **THEN** Start passes `validation-current` and is refused as `start-conditions-resolved` quoting only the other condition

#### Scenario: Every start condition resolved
- **WHEN** the owner resolves the second `start` condition and validates again
- **THEN** `start-conditions-resolved` passes and Start evaluates the remaining preconditions

#### Scenario: Acceptance condition releases a held change
- **WHEN** a running change waits on an unresolved `acceptance` condition and the owner resolves it from the Validation section
- **THEN** the change no longer names a condition wait and its Resolve condition attention item clears, with no new report

#### Scenario: Superseded assessment offers no start or acceptance control
- **WHEN** an older alignment assessment carries an unresolved `start` or `acceptance` condition and a newer alignment assessment exists
- **THEN** that older condition offers no Resolve condition control, while its unresolved `ready` conditions still do

#### Scenario: Agents cannot resolve a start or acceptance condition
- **WHEN** an agent caller records a `resolve-condition` decision on a `start` condition, or on an `acceptance` condition
- **THEN** each is refused as owner-only and no decision is recorded
