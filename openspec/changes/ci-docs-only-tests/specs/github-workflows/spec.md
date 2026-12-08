## MODIFIED Requirements

### Requirement: Pull-request CI runs the unit suite once
On pull requests the quality-gates job SHALL run the unit suite once without the coverage pass, and e2e SHALL run unless the change is documentation only. For a documentation-only pull request the job SHALL instead run lint, the type check, and the fast-tier tests whose `@reads` header names a changed path, and still report. On pushes to master CI SHALL run only the coverage pass and upload its artifact for seven days. Coverage MUST NOT gate either run.

#### Scenario: Pull request
- **WHEN** CI runs for a pull request that changes a non-documentation path
- **THEN** the quality-gates job runs the unit suite once and runs no coverage pass

#### Scenario: Documentation-only pull request
- **WHEN** CI runs for a pull request whose every changed path is documentation
- **THEN** the quality-gates job runs lint, the type check, and the unit tests whose `@reads` header names a changed path, and runs neither the full unit suite nor the build

#### Scenario: Documentation range holds a code path
- **WHEN** the documentation-only test step receives a range that changes a non-documentation path or an escape path
- **THEN** it exits non-zero without running tests, and the quality-gates job fails

#### Scenario: Classification fails
- **WHEN** the `changes` job fails or is cancelled on a pull request
- **THEN** the quality-gates job runs the full unit suite and the build

#### Scenario: Push to master
- **WHEN** CI runs for a push to master
- **THEN** only the coverage job runs: it runs the coverage pass and uploads the coverage artifact, and neither the quality-gates job nor the e2e job runs

#### Scenario: Coverage upload on a failed pass
- **WHEN** the coverage pass fails on a push to master
- **THEN** the coverage job still uploads the coverage artifact, with a seven-day retention
