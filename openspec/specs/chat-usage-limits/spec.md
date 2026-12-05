# chat-usage-limits Specification

## Purpose

Show chat users how much of their Claude plan allowance remains, using plan usage data the agent already reports and the SDK can return on demand, so limits are visible before a turn fails on them.

## Requirements

### Requirement: Plan usage reports are kept per provider
The system SHALL capture each plan usage report the agent emits in a chat session and keep the most recent one per provider with its receipt time, shared by all of that provider's profiles; a provider whose own usage endpoint is selected SHALL keep none, only its own pulls. A report SHALL carry, when the agent provides them, the overall status (allowed, warning, or limited) and, per known plan window, the percent used and reset time. A report without window data SHALL NOT replace held windows.

#### Scenario: Report with both plan windows
- **WHEN** a chat session using the default profile receives a report with 5-hour and 7-day window data
- **THEN** the latest report for the default profile's provider holds both windows, the status, and the time it was received

#### Scenario: Report with a per-model weekly window
- **WHEN** a report names a weekly window scoped to a model
- **THEN** that window is kept alongside the 5-hour and 7-day windows as its own entry

#### Scenario: Report without window data
- **WHEN** a report contains only a status and the provider already has window data
- **THEN** the status and received time are updated and the existing window data is kept

#### Scenario: Sessions share a profile
- **WHEN** two chat sessions use the same profile and one of them receives a report
- **THEN** both sessions show that report

#### Scenario: Profiles share a provider
- **WHEN** sessions on `glm` and `glm-flash` of provider `zai` are attached and the `glm` session receives a report
- **THEN** the `glm-flash` session shows that report too

#### Scenario: Agent report in an own-endpoint session
- **WHEN** an `openrouter` session's agent emits a plan usage report, such as `/usage` output, which may describe the host claude.ai login
- **THEN** the report is not kept for `openrouter`, and its usage bar shows only the OpenRouter key and credits pulls

### Requirement: The chat view shows a persistent usage bar
The chat view SHALL show a usage bar directly under the header whenever the session's provider has plan window data. The bar SHALL render one utilization meter per known plan window, each labelled with the percent used and the local reset time. A warning or limited status SHALL be visibly distinct from the normal state. The bar SHALL NOT render when the provider has no window data.

#### Scenario: Both plan windows known
- **WHEN** the session's provider has a report with 22% of the 5-hour window and 17% of the 7-day window used
- **THEN** the bar shows both meters with their percentages and local reset times

#### Scenario: Per-model weekly window known
- **WHEN** the report also carries a weekly window scoped to a model
- **THEN** the bar shows that meter as its own labelled entry

#### Scenario: Limit warning
- **WHEN** the latest report for the session's provider has a warning or limited status
- **THEN** the bar is shown in a warning or error style

#### Scenario: Provider reports no usage data
- **WHEN** the session's provider has never held window data, as with providers that send none
- **THEN** no usage bar is shown

#### Scenario: Reset time is far away
- **WHEN** a window's reset time is more than a day away
- **THEN** the reset time is still shown in the user's local time zone

### Requirement: Usage reports reach attached clients
The latest report for a session's provider SHALL be included in the chat snapshot and SHALL be pushed to every client attached to a session of that provider when a new report is captured. Reports SHALL be held in server memory only and MAY be absent after a server restart until the next update.

#### Scenario: Live update during a turn
- **WHEN** a report is captured while clients are attached to sessions on profiles of that provider
- **THEN** each of those clients updates its usage bar without reconnecting

#### Scenario: Reconnect
- **WHEN** a client attaches to a chat session whose provider has a report
- **THEN** the snapshot it receives contains that report

#### Scenario: After a server restart
- **WHEN** the server has restarted and no update has arrived since for a provider
- **THEN** sessions of that provider show no usage bar until the next report

### Requirement: Usage is refreshed when no report has arrived
When a provider holds no report and its chat agent has started or it qualifies for background quota observation, the system SHALL fetch plan usage on demand, once per provider: a quota-serving provider's own plan usage; with its own usage endpoint selected, only that endpoint's data, never the host login's, even after a refusal; otherwise the agent process's logged-in account. Without plan limits or obtainable data, nothing SHALL be recorded or shown. Older data SHALL NOT replace fresher data.

#### Scenario: Windows appear before the first message
- **WHEN** a client attaches to a chat session, starting its agent without sending a prompt, and the provider holds no report while plan usage data is obtainable
- **THEN** the usage bar shows the plan windows without waiting for the first turn

#### Scenario: Session whose agent has not started
- **WHEN** a chat session's provider holds no report, its agent has not started, and it does not qualify for background quota observation, as with a session no client has attached to, an archived chat, or a missing project directory
- **THEN** no usage bar is shown

#### Scenario: One pull per provider
- **WHEN** sessions on two profiles of a provider that does not serve the quota endpoint start their agents while the provider holds no report
- **THEN** plan usage is fetched once, and both sessions show the result

#### Scenario: Gateway-routed profile with an account login
- **WHEN** the session's provider routes model traffic through a non-Anthropic endpoint that does not serve the provider quota endpoint and has no own usage endpoint selected, while the agent process is logged in with a Claude account
- **THEN** the usage bar shows that account's plan windows

#### Scenario: Gateway-routed profile whose provider serves the quota endpoint
- **WHEN** the provider serves the quota endpoint while the agent process is logged in with a Claude account
- **THEN** the usage bar shows the provider's plan windows, not the logged-in account's

#### Scenario: Session without plan limits
- **WHEN** the session authenticates with an API key, has no account login, and its provider serves no quota endpoint and has no own usage endpoint selected, so plan limits do not apply
- **THEN** no usage bar is shown

#### Scenario: Stale data is not downgraded
- **WHEN** a refresh returns data older than what the provider already holds
- **THEN** the held report is kept unchanged

#### Scenario: Eligible alternative without a live chat
- **WHEN** a configured team worker uses a provider with a standalone quota reader and no chat agent is running for it
- **THEN** background observation can fill its quota history without starting a chat or making a model request

#### Scenario: Own usage endpoint never falls back to the host login
- **WHEN** an `openrouter` session's agent starts while the agent process is logged in with a Claude account, and the OpenRouter key endpoint refuses the key
- **THEN** the usage bar never shows that account's plan windows for the session

### Requirement: Provider plan usage is pulled from the provider quota endpoint
When a session's provider has a base URL, the server SHALL fetch coding-plan usage from `/api/monitor/usage/quota/limit` at its origin once per provider, with the qualifying session's or team configuration's effective credentials, but never for a provider whose own usage endpoint is selected. Model API paths, queries, and fragments SHALL NOT enter the quota URL. Only a matching response SHALL yield provider windows, with their own source; failures SHALL leave the session undisturbed.

#### Scenario: API-key gateway profile shows provider usage
- **WHEN** a session's provider routes through a base URL that serves the quota endpoint and authenticates with an API key with no host login
- **THEN** the usage bar shows the provider's plan windows once the session's agent has started

#### Scenario: Shared plan pulled once
- **WHEN** sessions on `glm` and `glm-flash` of provider `zai`, whose base URL serves the quota endpoint, start their agents
- **THEN** one quota request is made for `zai`, and both sessions' usage bars show its plan windows

#### Scenario: Non-matching response records no data
- **WHEN** the quota endpoint answers with an auth refusal, an error, or a body without the usage shape
- **THEN** no provider window data is recorded, the chat session is undisturbed, and any host-account windows follow the separate fallback rules

#### Scenario: Provider report is marked
- **WHEN** plan usage is obtained from the quota endpoint
- **THEN** the report carries a usage source distinct from pushed, reported, and SDK-pulled reports

#### Scenario: Default route is never probed
- **WHEN** a session's provider has no base URL
- **THEN** no quota request is ever made for that provider

#### Scenario: Model API path does not prefix the quota endpoint
- **WHEN** the effective provider base URL is `https://gateway.example/api/anthropic`
- **THEN** the quota request goes to `https://gateway.example/api/monitor/usage/quota/limit`, with the same effective credentials

#### Scenario: Scheme and port are preserved while unrelated URL parts are discarded
- **WHEN** the effective provider base URL is `http://gateway.example:8080/api/anthropic/?route=glm#model`
- **THEN** the quota request goes to `http://gateway.example:8080/api/monitor/usage/quota/limit`

#### Scenario: Background provider configuration
- **WHEN** a quota-serving provider qualifies through a configured team worker rather than a started session
- **THEN** the pull resolves that worker's effective provider configuration, records its observation identity, and never exposes credentials in the result

#### Scenario: Own usage endpoint is never probed
- **WHEN** a session's provider has base URL `https://openrouter.ai/api`
- **THEN** no request is ever made to `/api/monitor/usage/quota/limit` for that provider, whether or not its own usage pull succeeds

### Requirement: Provider usage windows keep the provider's own identity
Each usable row of a provider quota response SHALL render as its own usage-bar meter, labelled by what the row counts and, when the row states its window length, that length, so provider windows remain distinguishable from Claude plan windows, with the row's reset time shown in the user's local time. A row whose percentage cannot be used SHALL be dropped rather than rendered wrong; the remaining rows SHALL still render.

#### Scenario: Two provider rows
- **WHEN** a quota response carries a 5-hour token row at 30% and a monthly tool-call row at 2%, each with a reset time
- **THEN** the usage bar shows two meters labelled "5-hour tokens" and "Monthly tool calls" with their percentages and local reset times

#### Scenario: Row without a usable length keeps a kind label
- **WHEN** a token row carries no window length, or one in a unit the server does not know
- **THEN** its meter is labelled "Tokens" and still shows its percentage and reset time

#### Scenario: Unknown row kind
- **WHEN** a quota row has a kind the server does not know
- **THEN** its meter is labelled by the row's raw kind

#### Scenario: Unusable row is dropped
- **WHEN** a quota row's percentage is missing or not a usable number
- **THEN** that row produces no meter and the other rows still render

### Requirement: Provider usage stays fresh while sessions are live
While a quota-serving provider has a started non-archived chat session, or is an eligible worker of a configured team, the server SHALL re-pull its usage on a fixed cadence, once for all of its profiles. Removing both reasons SHALL stop polling. Background collection SHALL use a standalone quota reader and SHALL NOT start an agent or make a model request. A refresh SHALL NOT replace held usage with older data; failures SHALL leave held values at their original observation time.

#### Scenario: Reset appears without a turn
- **WHEN** a window's reset time passes while no turn runs
- **THEN** a later scheduled refresh shows the window at its new percentage

#### Scenario: Pulls stop without live sessions
- **WHEN** every session on the provider's profiles is archived or no longer has a started agent, and no configured team lists the provider as an eligible worker
- **THEN** no further quota requests are made for that provider

#### Scenario: A session on another profile keeps it fresh
- **WHEN** the last live `glm` session is archived while a `glm-flash` session of the same provider `zai` still has a started agent
- **THEN** scheduled quota requests for `zai` continue

#### Scenario: Restart starts empty
- **WHEN** the server restarts
- **THEN** the provider's sessions show no usage bar until the next pull arrives

#### Scenario: Older data never downgrades
- **WHEN** a refresh returns data older than what the provider already holds
- **THEN** the held report is kept unchanged

#### Scenario: Shutdown stops refreshes
- **WHEN** the server shuts down while a pull or refresh is in flight
- **THEN** nothing is published for it afterwards and no further quota requests are made

#### Scenario: Unused alternative stays observable
- **WHEN** no agent is running for a quota-serving provider that remains a configured team worker
- **THEN** scheduled quota observations continue for later incident analysis

#### Scenario: No standalone reader
- **WHEN** an eligible provider exposes usage only through a running agent and has none
- **THEN** capacity remains unknown or stale, no agent is launched for collection, and the missing reader is reported

### Requirement: Usage windows carry their known period length
Each usage window SHALL carry its period length when it is known: for Claude windows from the kind's fixed length (5 hours for the 5-hour window, 7 days for the 7-day and per-model weekly windows); for a provider quota row from the row's own stated length, when its unit is one the server knows. A window whose length is not known, such as overage, a provider row without a usable length, or an unknown kind, SHALL carry none rather than a guess. The field SHALL stay optional.

#### Scenario: Pushed 5-hour and 7-day windows
- **WHEN** a pushed report carries the 5-hour and 7-day windows
- **THEN** the 5-hour window carries a 5-hour period and the 7-day window a 7-day period

#### Scenario: Per-model weekly window
- **WHEN** a usage report or SDK pull carries a weekly window scoped to a model
- **THEN** that window carries a 7-day period

#### Scenario: Usage-report kinds map to the same periods
- **WHEN** a usage report names the session and all-models weekly meters
- **THEN** they carry the same 5-hour and 7-day periods as the pushed windows they correspond to

#### Scenario: Provider row stating an hour-based length
- **WHEN** a provider quota row states a window of 5 hours
- **THEN** the window carries a 5-hour period and its meter shows the elapsed-time marker

#### Scenario: Provider row stating a monthly length
- **WHEN** a provider quota row states a window of 1 month and resets on 3 November at 10:23 UTC
- **THEN** the window's period runs from 3 October at 10:23 UTC to the reset

#### Scenario: Monthly reset past the previous month's last day
- **WHEN** a monthly provider row resets on 31 March
- **THEN** its period starts on the last day of February at the same time of day

#### Scenario: Unknown length
- **WHEN** a window is an overage meter, a provider row with no length, an unknown unit, or a non-positive count, or a kind the server does not know
- **THEN** the window carries no period length

### Requirement: Each usage meter shows elapsed window time
Each meter SHALL mark on its existing track the share of its window already elapsed: one minus the time left until reset divided by the period length, clamped to 0-100%. The marker SHALL be visibly distinct from the usage fill and SHALL NOT add height, rows, or text to the bar. No marker SHALL be drawn when the window has no reset time, no period length, or a reset time already passed.

#### Scenario: Halfway through a 5-hour window
- **WHEN** a 5-hour window resets in 2 hours 30 minutes
- **THEN** its meter shows the time marker at 50% of the track

#### Scenario: Usage ahead of pace
- **WHEN** a window is 70% used and 40% of its period has elapsed
- **THEN** the usage fill extends past the time marker

#### Scenario: Usage behind pace
- **WHEN** a window is 20% used and 60% of its period has elapsed
- **THEN** the usage fill ends short of the time marker

#### Scenario: No period length
- **WHEN** a window carries a reset time but no period length, as with a provider quota row that states no usable length
- **THEN** its meter shows the usage fill, percent, and reset time with no time marker

#### Scenario: Reset already passed
- **WHEN** the held window's reset time is in the past
- **THEN** its meter shows no time marker until a newer report arrives

#### Scenario: Bar size unchanged
- **WHEN** a meter gains a time marker
- **THEN** the bar keeps the same rows and text as without one, and its height does not change

### Requirement: The time marker follows the clock
The time marker SHALL advance as time passes without waiting for a new usage report, updating at least once a minute while the bar is shown.

#### Scenario: Marker moves between reports
- **WHEN** no usage report arrives for several minutes while a chat with a usage bar is open
- **THEN** each marked meter's time marker advances to match the time left

#### Scenario: Reset passes while shown
- **WHEN** a window's reset time passes while the bar is shown
- **THEN** that meter's time marker disappears within a minute

### Requirement: Meters state usage against elapsed time in words
A meter with a time marker SHALL expose, as its hover text and accessible description, the percent used, the percent of the window elapsed, and the time left until reset. A meter without a marker SHALL expose the percent used and its reset time.

#### Scenario: Hover text with a marker
- **WHEN** the user hovers a 5-hour meter 22% used with 2 hours 30 minutes left
- **THEN** the hover text reads that 22% is used, 50% of the window has elapsed, and it resets in 2h 30m

#### Scenario: Screen reader
- **WHEN** an assistive technology reads a marked meter
- **THEN** it announces the same used, elapsed, and time-left values

### Requirement: Quota failures distinguish missing routes from authentication refusals
Quota authentication refusals SHALL suppress the host-login SDK usage fallback. Missing routes, non-provider responses, and service or transport failures SHALL preserve that fallback. A JSON `success: false` alone SHALL NOT establish an authentication refusal. HTTP 200 with `{ "success": false, "code": 500, "msg": "404 NOT_FOUND" }` SHALL be treated as a missing route. Failed quota pulls SHALL NOT create provider windows or erase a held report.

#### Scenario: Wrapped missing route permits fallback
- **WHEN** the quota endpoint returns HTTP 200 with `{ "success": false, "code": 500, "msg": "404 NOT_FOUND" }`
- **THEN** the host-login SDK usage fallback is allowed, no provider windows are invented, and the failure is not treated as bad credentials

#### Scenario: Ordinary missing route permits fallback
- **WHEN** the quota endpoint returns HTTP 404 or 405
- **THEN** the host-login SDK usage fallback is allowed

#### Scenario: Explicit authentication refusal suppresses fallback
- **WHEN** the quota endpoint returns HTTP 401 or 403, or an HTTP 200 failure envelope with authentication code 401, 403, or 1001
- **THEN** no host-login SDK usage fallback runs, and an initially empty profile shows no usage bar

#### Scenario: Unknown or service failure is not an authentication refusal
- **WHEN** the quota endpoint returns HTTP 200 with `success: false` and an unknown or service-error code, without a recognized missing-route signal
- **THEN** the host-login SDK usage fallback is allowed and no provider windows are recorded

#### Scenario: Failed refresh keeps a held provider report
- **WHEN** a previously successful provider profile's scheduled refresh fails
- **THEN** its held report remains unchanged and no host-login report is substituted by that refresh

### Requirement: Codex rate-limit windows are kept per Codex home
For Codex chat sessions, the system SHALL keep the latest Codex rate-limit report per Codex home, not per profile, so every profile and session sharing a home shows the same report. Codex pushes the reports during a session, and the system SHALL read one on demand when a home with a started agent holds none. Reports SHALL stay in memory only, as Claude reports do.

#### Scenario: Two profiles on one home
- **WHEN** two Codex profiles share `~/.codex` and a session of one receives a rate-limit update
- **THEN** sessions of both profiles show that update

#### Scenario: Windows before the first message
- **WHEN** a client attaches to a Codex chat whose home holds no report
- **THEN** the usage bar shows the Codex windows without waiting for a turn

#### Scenario: Claude reports are separate
- **WHEN** a Claude profile and a Codex profile both have reports
- **THEN** each session shows only its own runtime's windows

### Requirement: Codex windows render with their own identity
Each Codex rate-limit window SHALL render as its own usage-bar meter with its percent used and local reset time, labelled by its duration (for example, 5-hour or weekly) and, when Codex names the limit, by that name. A reached limit SHALL render as limited. A window without a usable percentage SHALL be dropped while the others still render.

#### Scenario: Primary and secondary windows
- **WHEN** a Codex report carries a 300-minute window at 40% and a 10080-minute window at 12%
- **THEN** the usage bar shows a 5-hour meter at 40% and a weekly meter at 12% with local reset times

#### Scenario: Limit reached
- **WHEN** a Codex report says a rate limit was reached
- **THEN** the usage bar shows the limited state

### Requirement: Background quota observation is bounded and credential-safe
Background observation SHALL poll each effective account configuration at most once at a time, with a request timeout, jitter, and bounded backoff after failures, and SHALL stop when its last reason is removed. It SHALL resolve credentials in memory only and SHALL NOT persist a response body, an error text containing credentials, or a credential. It SHALL NOT start an agent, make a model request, or change a login.

#### Scenario: Shared account polled once
- **WHEN** two teams list workers whose providers resolve to the same effective account configuration
- **THEN** one request at a time is made for that account, and both teams' histories receive the observation

#### Scenario: Failing reader backs off
- **WHEN** a standalone reader fails three times in a row
- **THEN** each next request waits longer, up to the backoff bound, and the held windows keep their original observation times

#### Scenario: Removing the last reason stops polling
- **WHEN** the last configured team drops a provider that has no started session
- **THEN** no further quota requests are made for it

#### Scenario: Refused credentials are not stored
- **WHEN** a background request is refused for authentication
- **THEN** the observation records an auth-refused outcome without the response body or any credential, and no agent or login is started

### Requirement: OpenRouter providers are pulled from the OpenRouter key endpoint
A provider whose base URL host is `openrouter.ai` or a subdomain has its own usage endpoint selected: once per provider, when it holds no report and a session's agent starts, the server SHALL fetch `/api/v1/key` at that origin with the session's effective auth token, never the quota endpoint. A failed pull SHALL record no data and leave the session undisturbed. The quota-failure fallback rules SHALL NOT apply: no failure of its own pulls SHALL enable the host-login usage pull.

#### Scenario: OpenRouter session starts
- **WHEN** an `openrouter-sonnet` session's agent starts and its provider holds no report
- **THEN** one request goes to `https://openrouter.ai/api/v1/key` with the session's key, and no request goes to `/api/monitor/usage/quota/limit`

#### Scenario: Key refused
- **WHEN** the key endpoint answers 401 or 403
- **THEN** no provider data is recorded, the session is undisturbed, and the usage bar never shows the host claude.ai account's plan for it

#### Scenario: Key endpoint missing or failing
- **WHEN** the key endpoint answers 404, a server error, or a body without the expected shape, or the request fails in transport
- **THEN** no provider data is recorded, no quota request is made, and the host-login usage pull stays suppressed for the provider

### Requirement: An OpenRouter key's caps and budgets render as meters
Each budget the key endpoint reports SHALL render as one usage-bar meter labelled by its scope (an unknown scope by its raw value), with its percent spent, its remaining dollars in the label, and its reset time when reported. A daily budget SHALL carry a 24-hour period and a weekly budget a 7-day period; monthly and non-resetting ones SHALL carry none. Without budgets, a key cap SHALL render as one meter. A key with neither SHALL produce no meter.

#### Scenario: Capped key
- **WHEN** the key endpoint reports a `key_limit` budget of $0.05 with $0.04 remaining and no reset
- **THEN** the bar shows one meter labelled by the `key_limit` scope with $0.04 left, at 20% used, with no reset time and no time marker

#### Scenario: Daily budget
- **WHEN** the key endpoint reports a daily budget of $5 with $1 spent and a reset at the next UTC midnight
- **THEN** the bar shows a 20% meter resetting at that time with a 24-hour time marker

#### Scenario: Uncapped key without a balance key
- **WHEN** the key endpoint reports no budgets and a null limit, and the provider names no balance key
- **THEN** no usage bar is shown for the provider's sessions

#### Scenario: Unknown budget scope
- **WHEN** a budget names a scope the server does not know
- **THEN** its meter is labelled with the raw scope value

### Requirement: Account credits render when a balance key is configured
When the provider's `balanceKeyEnv` variable is non-empty, the server SHALL also fetch `/api/v1/credits` with that value from the server process, and render one "Credits" meter showing the dollars left of the credits purchased and the share of them used. A refusal of this request SHALL drop only the credits meter, and SHALL be logged naming the provider, without the key.

#### Scenario: Management key configured
- **WHEN** credits report $40 purchased and $15.57 used
- **THEN** the bar shows a "Credits · $24.43 left" meter at about 39% used, beside any key meters

#### Scenario: Balance key is not a management key
- **WHEN** the credits request answers 403
- **THEN** the key meters still show, the credits meter is absent, and the log names the provider but not the key

### Requirement: An exhausted OpenRouter meter reports a limited status
An OpenRouter usage report SHALL have status limited when any of its meters has no dollars remaining, and allowed otherwise. It SHALL carry the provider usage source.

#### Scenario: Cap spent
- **WHEN** the key cap's remaining amount is 0
- **THEN** the provider's report status is limited

### Requirement: OpenRouter usage refreshes while sessions are live and after a costed turn
While at least one non-archived session of a provider whose own usage endpoint is selected has a started agent, the server SHALL re-pull that provider's usage on the same fixed cadence as quota-serving providers, once per provider, and SHALL stop when no session qualifies. A completed turn that carried a provider-reported cost SHALL also cause one more pull for its provider about 30 seconds later, at most once per provider per minute. Background quota observation SHALL NOT start these pulls.

#### Scenario: Balance change appears without a turn
- **WHEN** the owner tops up OpenRouter credit while an `openrouter` session has a started agent and no turn runs
- **THEN** a later scheduled pull shows the new remaining amount

#### Scenario: OpenRouter pulls stop without live sessions
- **WHEN** every `openrouter` session is archived or no longer has a started agent
- **THEN** no further requests go to the OpenRouter key or credits endpoints

#### Scenario: Several quick turns
- **WHEN** three `openrouter` turns carrying cost complete within 20 seconds
- **THEN** one extra pull is made for `openrouter`, about 30 seconds after the first
