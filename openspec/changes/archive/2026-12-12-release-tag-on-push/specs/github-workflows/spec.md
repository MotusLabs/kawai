## RENAMED Requirements

- FROM: `### Requirement: Every merge into master cuts a PR-numbered release tag`
- TO: `### Requirement: Every push to master cuts a commit-numbered release tag`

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
- **WHEN** a push to master triggers `create-release-tag.yml`
- **THEN** the tag job runs on `ubuntu-latest`

#### Scenario: Runner probe targets the local pool
- **WHEN** someone dispatches `local-runner-test.yml`
- **THEN** its job requests the `local-k8s` runner label

### Requirement: Every push to master cuts a commit-numbered release tag
`create-release-tag.yml` SHALL run on every push to `master` and tag the pushed commit with `v<base>-<build>`. `<base>` is the plain `MAJOR.MINOR.PATCH` version in `package.json`. `<build>` is the count of commits reachable from that commit, so tags sort in merge order. The workflow MUST NOT trigger on `pull_request_target`, which GitHub refuses on public repositories by default. It SHALL refuse a base that already carries a suffix.

#### Scenario: Merged PR is tagged
- **WHEN** a pull request merges into master as a commit with 4204 reachable commits while `package.json` reads `1.0.0`
- **THEN** the workflow creates and pushes tag `v1.0.0-4204` on that commit, which triggers `release.yml`

#### Scenario: One push lands several commits
- **WHEN** one push moves master forward by several commits
- **THEN** the workflow tags only the pushed head, numbered by that head's commit count

#### Scenario: Later push does not change an earlier tag's number
- **WHEN** a second push reaches master before the first push's tag job starts
- **THEN** the first job still tags its own pushed commit with that commit's count, not master's newer head

#### Scenario: Release happens without a version bump
- **WHEN** a pull request that does not change `package.json` merges into master
- **THEN** its merge push still receives its own tag and a full four-platform GitHub Release

#### Scenario: Base version already carries a suffix
- **WHEN** `package.json` reads a non-plain version such as `1.0.0-rc1`
- **THEN** the workflow fails with an error naming the version rather than producing a double-suffixed tag

#### Scenario: Workflow re-run does not duplicate a tag
- **WHEN** the workflow re-runs for a pushed commit whose tag already exists
- **THEN** it skips tag creation and succeeds

#### Scenario: Pull-request trigger is not used
- **WHEN** the workflow file is read
- **THEN** its trigger map names only the `push` event on `master`, and neither the trigger map nor any job or step names `pull_request_target` or reads a `github.event.pull_request` field
