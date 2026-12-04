## ADDED Requirements

### Requirement: `__proto__` is not a credential or launch-env name
The credential store, its Settings import, the one-time Settings-map migration, `AGENTBOARD_CHAT_ENV`, and the Settings chat-env name checks SHALL treat `__proto__` as an invalid variable name. Store writes SHALL refuse it with the fixed invalid-name reason before any file change or registry call, a store document holding it SHALL read as malformed, the migration SHALL record it as skipped by name only, and Kawai SHALL NOT hand it to a launch.

#### Scenario: Store writes refuse `__proto__`
- **WHEN** an operator sets, reclassifies, or imports an entry named `__proto__` as launch-env or secret-source
- **THEN** the write refuses with the fixed invalid-name reason before any file change or registry call, and the prior store bytes stand

#### Scenario: Migration skips a legacy `__proto__` entry
- **WHEN** the one-time Settings-map migration finds a `__proto__` entry beside valid entries
- **THEN** it stores every other valid entry, records `__proto__` as skipped by name only, and completes instead of staying pending

#### Scenario: Environment sources leave `__proto__` out
- **WHEN** `AGENTBOARD_CHAT_ENV` or the inherited process environment carries a `__proto__` variable
- **THEN** launches start without it, its name alone is logged, no launch fails because of it, and `constructor` and `prototype` still reach the child

#### Scenario: The runtime refuses a programmatic `__proto__`
- **WHEN** a caller of the agent runtime passes an own `__proto__` entry in `launch.childEnv`
- **THEN** `resolveLaunch` refuses with a typed configuration error naming the entry, and own `constructor` and `prototype` entries reach a real child process
