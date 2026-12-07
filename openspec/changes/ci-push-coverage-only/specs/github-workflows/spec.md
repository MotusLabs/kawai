## MODIFIED Requirements

### Requirement: All jobs run on GitHub-hosted runners
Every job in `ci.yml`, `create-release-tag.yml`, and `release.yml` SHALL run on GitHub-hosted `ubuntu-latest` runners and MUST NOT select a self-hosted pool label. The one exception is the manually dispatched `local-runner-test.yml` probe, which SHALL select `local-k8s` to report what that pool can run.

#### Scenario: CI runs on hosted runners
- **WHEN** a push or pull request triggers `ci.yml`
- **THEN** every job it runs runs on a GitHub-hosted runner

#### Scenario: Release runs on hosted runners
- **WHEN** a `v*` tag triggers `release.yml`
- **THEN** the build and publish jobs run on `ubuntu-latest`

#### Scenario: Tag creation runs on hosted runners
- **WHEN** a PR merged into master triggers `create-release-tag.yml`
- **THEN** the tag job runs on `ubuntu-latest`

#### Scenario: Runner probe targets the local pool
- **WHEN** someone dispatches `local-runner-test.yml`
- **THEN** its job requests the `local-k8s` runner label

### Requirement: Release binaries cross-compile from a single Linux job
The release build job SHALL produce all four platform binaries (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`) by cross-compiling on one Linux runner, and each artifact SHALL contain the platform binary plus the frontend bundle, packaged exactly as the current matrix packages them. Each platform artifact SHALL expire one day after upload, since the publish job of the same run is its only reader.

#### Scenario: All four platforms build on one runner
- **WHEN** the release build job runs
- **THEN** it uploads four artifacts named `agentboard-<platform>`, each containing `bin/agentboard` for that platform and `dist/client`

#### Scenario: Frontend is built once
- **WHEN** the release build job runs
- **THEN** the frontend bundle is built a single time and reused across all four platform artifacts

#### Scenario: Platform artifacts expire after a day
- **WHEN** the release build job uploads a platform artifact
- **THEN** the upload sets a retention of one day

### Requirement: Pull-request CI runs the unit suite once
On pull requests the quality-gates job SHALL run the unit suite exactly once, without the coverage pass, and the e2e job SHALL run unless the change is documentation only. On pushes to master CI SHALL run only the coverage pass and upload the coverage artifact with a seven-day retention; it MUST NOT run the quality-gates or e2e job. Coverage MUST NOT gate either run.

#### Scenario: Pull request
- **WHEN** CI runs for a pull request
- **THEN** the quality-gates job runs the unit suite once and runs no coverage pass

#### Scenario: Push to master
- **WHEN** CI runs for a push to master
- **THEN** only the coverage job runs: it runs the coverage pass and uploads the coverage artifact, and neither the quality-gates job nor the e2e job runs

#### Scenario: Coverage upload on a failed pass
- **WHEN** the coverage pass fails on a push to master
- **THEN** the coverage job still uploads the coverage artifact, with a seven-day retention
