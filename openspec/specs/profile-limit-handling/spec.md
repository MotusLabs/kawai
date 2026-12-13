# profile-limit-handling Specification

## Purpose
Keeps team work moving when a provider profile hits its limit: limit events are recorded per profile, profiles cool down, and interrupted work is parked, released, or handed off.

## Requirements

### Requirement: Limit events are recorded per profile
The system SHALL record a limit event when a chat agent request fails with a rate-limit, billing, or overload error other than Codex `serverOverloaded`, marking a retried attempt or the final failure, with the profile, its provider, session, group, time, HTTP status, error message, the limit window when named, and provider reset time when given, read from error text in the provider's `limitResetTimeZone` when it has none. Limit events SHALL persist across restart for at least 24 hours.

#### Scenario: Final rate-limit failure
- **WHEN** an agent on profile `glm` of provider `zai` ends its turn with a rate-limit error after retries
- **THEN** a final limit event naming `glm` and `zai` is recorded

#### Scenario: Reset written in the error text
- **WHEN** a `glm` agent's final error says its limit resets at `2026-10-13 17:17:00` and the provider of `glm` sets `limitResetTimeZone: Asia/Shanghai`
- **THEN** the event's reset time is 09:17 UTC that day; without the field the text sets no reset time

#### Scenario: Window recorded
- **WHEN** an agent on profile `opus` receives a rejected rate-limit report for the `seven_day_opus` window and its turn then ends with a rate-limit error
- **THEN** the final limit event records window `seven_day_opus` with that report's reset time

#### Scenario: Survives restart
- **WHEN** the server restarts 10 minutes after a final limit event
- **THEN** routing still sees the event

#### Scenario: Codex model capacity
- **WHEN** a Codex attempt reports `serverOverloaded`, whether retrying or terminal
- **THEN** no quota limit event is recorded for that error

### Requirement: Profiles cool down after a final limit event
After a final limit event, its provider SHALL cool within the routing read window until its known reset, one hour after the event if unknown, or an earlier qualifying receipt, unless a routing rule decides otherwise. A model-scoped event SHALL cool its own profile alone. A profile SHALL be cooling while its provider or the profile itself is, in every group of every team. Profiles of other providers SHALL NOT cool. Retried attempts alone SHALL NOT start a cooldown.

#### Scenario: Only the limited profile cools
- **WHEN** `glm` of provider `zai` has a final limit event and `devs` has idle members on `glm` and on `claude` of another provider
- **THEN** group mail goes to the `claude` member

#### Scenario: Profiles of one provider cool together
- **WHEN** `glm` and `glm-flash` are profiles of provider `zai`, `glm` has a final limit event, and `juniors` allows `glm-flash` and `haiku` of another provider
- **THEN** `glm-flash` is cooling until the same time, so `juniors` group mail goes to a `haiku` member and no `glm-flash` member is spawned for it

#### Scenario: A model-scoped window cools one profile
- **WHEN** `opus` and `sonnet` are profiles of provider `claude` with idle members, and an `opus` agent's final limit event names window `seven_day_opus`
- **THEN** only `opus` cools, and group mail goes to the `sonnet` member

#### Scenario: A short later window does not release a weekly one
- **WHEN** `opus` and `sonnet` are profiles of provider `claude`, `opus` has a final limit event for window `seven_day` that resets in three days, and `sonnet` later has one for window `five_hour` that resets in two hours
- **THEN** both still report the `seven_day` reset as the cooldown end while that event is within the routing read window

#### Scenario: Events recorded before providers
- **WHEN** a final limit event recorded without a provider is still within its cooldown
- **THEN** only the profile that recorded it is cooling

#### Scenario: Transient retry
- **WHEN** a request is retried after a 429 and then succeeds
- **THEN** no cooldown starts

#### Scenario: Fresh weekly usage wakes queued work
- **WHEN** provider `provider-a` records a final `seven_day` event with a future reset and receives a qualifying live report of `seven_day` at 0% and `allowed`
- **THEN** its otherwise unblocked workers cease cooling at receipt, `team_capacity` reports no cooldown for them or their provider, and the dispatcher re-evaluates and delivers queued mail whose only blocker was cooling
- **AND** `team_capacity` reads the new state without fetching or writing anything

#### Scenario: Independent routing constraints still apply after recovery
- **WHEN** recovery removes the cooldown on waiting work that is separately held or lacks capacity
- **THEN** the remaining constraints still govern delivery and its waiting reason reflects the new routing state

### Requirement: Limit failures on claimed messages are resolved
When a delivered message's turn fails with a final limit event, the system SHALL park, release, or forward it under the rule's `onLimit` when present, else the group's `onLimit` frontmatter. By default, park work with progress if the reset is within `parkIfResetWithin` (default 3h), forward such work to the same group if the reset is later, and release otherwise. A linked group-less direct requeue SHALL advance to an earlier qualifying receipt.

#### Scenario: Close reset parks
- **WHEN** an agent that already ran tool calls for a message hits a limit that resets in 40 minutes
- **THEN** the message is parked on that agent

#### Scenario: Far reset forwards
- **WHEN** an agent that made progress hits a limit resetting in 5 hours
- **THEN** the message is forwarded to its group with a handoff package

#### Scenario: No progress releases
- **WHEN** an agent hits a limit before any tool call for the message
- **THEN** the message returns to its group's queue

#### Scenario: Released direct work retries early on the same target
- **WHEN** group-less direct work was requeued for the reset of an identified time-window limit and a qualifying report ends that limit early
- **THEN** the same queued message becomes due at the receipt on its original target, subject to normal delivery constraints

### Requirement: Group frontmatter configures limit outcomes
A group's frontmatter SHALL accept an `onLimit` map with `parkIfResetWithin` (a duration such as `90m` or `3h`), `otherwise` (`forward` or `release`, default `forward`) applied when the agent made progress and the reset is later, and `forwardTo` (a group id or team session id, default the same group). Invalid values SHALL be reported and the defaults used.

#### Scenario: Release instead of forward
- **WHEN** `devs` sets `onLimit: { parkIfResetWithin: 1h, otherwise: release }` and a member with progress hits a limit resetting in 2 hours
- **THEN** the message returns to the `devs` queue without a handoff package

#### Scenario: Forward to another group
- **WHEN** `devs` sets `onLimit: { forwardTo: architects }` and a member with progress hits a limit resetting in 5 hours
- **THEN** the message is forwarded to `architects` with a handoff package

#### Scenario: Invalid duration
- **WHEN** `parkIfResetWithin` is set to `soon`
- **THEN** the problem is reported and 3h is used

### Requirement: Parked work resumes on the same agent
Parking SHALL keep the message with the agent and schedule a resume message to that agent at the reset time, delivered before other direct mail. A parked agent SHALL receive no group mail and SHALL be shown as paused with the reason and resume time. If the resume fails on a limit again, the message SHALL be resolved again; after 3 parks it SHALL be released. An outstanding resume linked to a recovered limit SHALL become due at the qualifying receipt if it precedes the existing due time.

#### Scenario: Resume after reset
- **WHEN** the parked agent's resume time arrives
- **THEN** it receives a message to continue the task

#### Scenario: Resume goes before other direct mail
- **WHEN** the resume time arrives while other normal direct mail waits for the parked agent
- **THEN** the agent receives the resume first, and the other mail after it

#### Scenario: Parked agent skipped
- **WHEN** a group message arrives while a member is parked
- **THEN** the parked member does not receive it

#### Scenario: Human message to parked agent
- **WHEN** the user sends a message to a parked agent and the turn succeeds
- **THEN** the scheduled resume is cancelled and the agent is no longer paused

#### Scenario: Recovery advances the existing parked resume
- **WHEN** a qualifying report arrives before the time-window reset that caused a park and its linked resume is still waiting
- **THEN** the same resume becomes due at receipt on the same holder, the park count stays the same, and the resume precedes other normal direct mail when the holder is eligible

#### Scenario: Recovery cannot revive replaced or in-flight work
- **WHEN** a qualifying report arrives after the work was cancelled or handed off, after the resume was claimed, or after a different limit replaced the park's wait
- **THEN** that recovery creates no resume and leaves the current ownership and schedule alone

#### Scenario: A durable recovery repairs a missed resume wake
- **WHEN** the server restarts after a recovery receipt committed but before it advanced the schedule of a still-linked resume
- **THEN** the first dispatch pass advances that same resume once, with no new receipt needed

### Requirement: Forwarded work carries a handoff package
A forwarded message SHALL include the task context, the message thread, a progress digest of the previous agent's tool calls and touched files since claim, its last error, the repository commit at claim time, and an instruction to inspect the working directory to reconstruct progress before acting. Forwarding SHALL exclude from routing the limited profile, and the other profiles of its provider while that provider cools.

#### Scenario: Handoff received
- **WHEN** a message is forwarded from a `glm` dev to the `devs` group while `glm` and `glm-flash` of provider `zai` cool
- **THEN** a member on another provider receives it with the progress digest, claim commit, and the instruction to inspect the working directory first, and no `glm-flash` member does

### Requirement: The original agent is released and notified
After forwarding, the original agent SHALL no longer hold the message. When its profile leaves cooldown, it SHALL receive a note naming the task and the agent that took it over.

#### Scenario: Notified on recovery
- **WHEN** the forwarding agent's profile leaves cooldown
- **THEN** it receives a note that the task was handed to the new agent

### Requirement: Users can hand off parked work
The UI SHALL offer a Hand off action on a parked message that forwards it, with a handoff package, to a group or agent the user chooses, regardless of the rule's decision.

#### Scenario: Manual handoff
- **WHEN** the user hands off a parked message to `architects`
- **THEN** the message is forwarded with a handoff package and the parked agent's resume is cancelled

### Requirement: Urgent direct mail to a cooling profile is refused
An urgent message sent directly to an agent whose profile is in cooldown SHALL be refused with an error to the sender stating the agent's profile, its provider when the provider is in cooldown, and the cooldown end time.

#### Scenario: Refused urgent mail
- **WHEN** a team lead sends urgent mail directly to a dev whose `glm` profile cools until 15:40
- **THEN** the send fails with a message naming `glm` and 15:40, and nothing is queued

#### Scenario: Refused for a cooling provider
- **WHEN** a team lead sends urgent mail directly to a dev on `glm-flash` while its provider `zai` cools until 15:40 after a `glm` limit
- **THEN** the send fails with a message naming `glm-flash`, `zai`, and 15:40, and nothing is queued

### Requirement: Limits in agent-started turns park the current work
When a turn the agent started itself (a task notification, a Monitor, or resumed) ends after a final limit event, the system SHALL park the session's current work on that agent with a resume at the reset, whatever the policy, progress, or result subtype. Current work SHALL be the newest message delivered to, parked on, or resumed by the session that it still holds. It SHALL never be released or forwarded; with no current work nothing SHALL be resolved.

#### Scenario: Monitor turn after delivered work
- **WHEN** an agent that was delivered a message later starts a turn from a Monitor event and that turn ends after a final limit resetting in 2 hours
- **THEN** the message is parked on that agent and its resume is scheduled at the reset

#### Scenario: Far reset still parks
- **WHEN** the same happens with a reset 5 hours away and the group sets `otherwise: forward`
- **THEN** the message is parked on that agent, not forwarded

#### Scenario: No current work
- **WHEN** an agent that holds no delivered or parked message hits a final limit in a turn it started itself
- **THEN** no message is parked, released, or forwarded

#### Scenario: Human turn
- **WHEN** a human turn with no delivered message ends after a final limit
- **THEN** no message is parked, released, or forwarded, as before

### Requirement: Agent-started limits respect parked work and the park limit
When the current work is already parked, an agent-started final limit SHALL keep it parked with its resume at the later reset and its park count unchanged. Work parked 3 times SHALL be left as it is, neither parked again nor released. A successful agent-started turn SHALL NOT unpark work; only a human turn or the work's own resume SHALL.

#### Scenario: Already parked
- **WHEN** a parked agent's Monitor turn ends after a final limit resetting later than the scheduled resume
- **THEN** the work stays parked, its resume moves to the later reset, and its park count is unchanged

#### Scenario: Park limit reached
- **WHEN** an agent-started turn ends after a final limit while its current work has been parked 3 times
- **THEN** the work stays delivered to that agent and is not released

#### Scenario: Successful resume unparks
- **WHEN** work parked by an agent-started limit receives its resume and that turn succeeds
- **THEN** the work is no longer parked and the agent is no longer paused

#### Scenario: Successful agent-started turn
- **WHEN** a parked agent's background-task turn succeeds
- **THEN** the work stays parked and its resume is still delivered at the reset

### Requirement: Codex limit failures are recorded as limit events
A Codex turn failing on a usage, rate, spend, or credit limit SHALL record a final limit event. Its reset SHALL be the latest known reset among applicable exhausted windows; cooldown and parked-work resume SHALL use that reset. Non-exhausted windows SHALL NOT extend it. Codex quota retries SHALL record non-final events only. `serverOverloaded` SHALL use capacity recovery instead of quota handling. Other failures SHALL NOT record limit events.

#### Scenario: Usage limit ends the turn
- **WHEN** a Codex member's turn fails because its plan's usage limit was reached and the weekly window resets in 2 days
- **THEN** a final limit event is recorded with that reset time, and the message it was handling is resolved as park, release, or forward

#### Scenario: Multiple exhausted windows
- **WHEN** a Codex turn fails with both the five-hour and weekly windows exhausted, resetting in 1 hour and 2 days respectively
- **THEN** the final limit event and shared-home cooldown use the 2-day reset, and if the work is parked its resume is scheduled for that reset rather than the five-hour reset

#### Scenario: Only one exhausted window
- **WHEN** a Codex turn fails with the five-hour window exhausted and resetting in 1 hour, while the weekly window is below its limit and resets in 2 days
- **THEN** the final limit event and cooldown use the 1-hour reset

#### Scenario: Unrelated failure
- **WHEN** a Codex turn fails because the context window was exceeded
- **THEN** no limit event is recorded

#### Scenario: Exhausted capacity recovery
- **WHEN** capacity retries end after their bounded window
- **THEN** the chat shows its terminal capacity error without recording a final quota limit event or triggering a quota cooldown, park, release, or forward

### Requirement: Codex login limits cool the home's provider
A login- or plan-scoped Codex limit event SHALL be recorded once, naming the limited session's Codex home provider (`codex-home-<hash of the resolved home>`), and SHALL cool that home through the shared cooldown, so every profile on the home cools down together. No per-profile copies SHALL be written. A limit scoped to one session's own budget SHALL be recorded for that session's profile only, without a provider. Claude profiles and Codex profiles on other homes SHALL NOT be affected.

#### Scenario: Two profiles on one home
- **WHEN** `codex` and `codex-fast` both use `~/.codex` and a `codex` member hits its usage limit
- **THEN** one limit event names the home's provider, both profiles cool down, and group mail skips members on either one

#### Scenario: Separate homes
- **WHEN** `codex` uses `~/.codex`, `codex-2` uses `~/.codex-2`, and a `codex` member hits its limit
- **THEN** only `codex` cools down

#### Scenario: Session budget
- **WHEN** `codex` and `codex-fast` both use `~/.codex` and a `codex` member's turn fails because its own session budget is exhausted
- **THEN** only `codex` cools down, its event carries no provider, and members on `codex-fast` keep receiving group mail

#### Scenario: Forwarding avoids the shared login
- **WHEN** work from a limited `codex` member is forwarded to a group with members on `codex-fast` and `default`
- **THEN** a `default` member receives it

### Requirement: Limited human sessions resume at the reset
When a human turn, a limit-resume turn, or an agent-started turn of a session holding no delivered or parked message ends after a final limit event whose reset is still ahead, in a session the human created, the system SHALL schedule a limit-resume message to that session at the reset, telling it to continue where it stopped. Spawned sessions, credit limits, and interrupted turns SHALL schedule nothing. Held messages SHALL be handled as before.

#### Scenario: Human turn hits the limit
- **WHEN** a human-created session with no held mail ends a human turn after a final five-hour limit resetting in 90 minutes
- **THEN** a limit-resume message to that session is scheduled for the reset and delivered then, and the session starts a turn without human input

#### Scenario: Agent-started turn hits the limit
- **WHEN** a background agent's notification starts a turn in a human-created session with no held mail and that turn ends after a final limit
- **THEN** a limit-resume message to that session is scheduled for the reset

#### Scenario: Held work parks instead in an agent-started turn
- **WHEN** an agent-started turn of a human-created session that holds a delivered message ends after a final limit
- **THEN** that message is parked with its resume, as before, and no limit-resume is scheduled

#### Scenario: Human turn while holding mail
- **WHEN** a human turn of a human-created session that holds a delivered message ends after a final limit
- **THEN** a limit-resume is scheduled at the reset and the held message is left as it was

#### Scenario: Spawned session
- **WHEN** a session created by staffing, holding no mail, ends a turn after a final limit
- **THEN** no limit-resume is scheduled

#### Scenario: Credit limit
- **WHEN** a human-created session's turn ends after a credit limit (HTTP 402)
- **THEN** no limit-resume is scheduled

#### Scenario: Reset already passed
- **WHEN** the final limit's reset is not after the turn's end
- **THEN** no limit-resume is scheduled

#### Scenario: Interrupted turn
- **WHEN** the human stops a turn that had recorded a final limit
- **THEN** no limit-resume is scheduled

### Requirement: Limit-resumes name the workers lost to the limit
A limit-resume message SHALL list each of the session's agent workers that ended failed with a limit error since the session's last successful human or limit-resume turn, by description and task id, and SHALL tell the agent that their work was lost and to re-dispatch what is still needed. A worker that fails with a limit error while a limit-resume is pending SHALL be added to that pending resume, keeping its delivery time.

#### Scenario: Two background agents lost
- **WHEN** two background agents of a human-created session fail with HTTP 429 limit errors and the session's turn ends after the final limit
- **THEN** the limit-resume names both agents by description and task id and tells the agent to re-dispatch them if still needed

#### Scenario: Worker fails after scheduling
- **WHEN** a second background agent fails with a limit error after the limit-resume was scheduled and before it is delivered
- **THEN** the delivered limit-resume names that agent too, at the same delivery time

#### Scenario: Worker failing for another reason
- **WHEN** a background agent fails with an error that is not a limit error
- **THEN** the limit-resume does not name it

### Requirement: A session has at most one pending limit-resume
A session SHALL have at most one pending limit-resume. A later final limit SHALL replace it with one scheduled at the later of the two resets, keeping the workers it named. A replaced limit-resume SHALL never be delivered.

#### Scenario: Second limit with a later reset
- **WHEN** a session with a limit-resume pending for 21:50 ends another turn after a final limit resetting at 23:00
- **THEN** exactly one limit-resume is pending, for 23:00, and the 21:50 one is not delivered

#### Scenario: Second limit with an earlier reset
- **WHEN** a session with a limit-resume pending for 23:00 ends a turn after a final limit resetting at 21:50
- **THEN** exactly one limit-resume is pending, for 23:00

### Requirement: The human's own activity cancels a pending limit-resume
A successful human turn in the session SHALL cancel its pending limit-resume and clear its consecutive-resume count. Archiving the session SHALL cancel the pending limit-resume, which SHALL NOT restore the archived session. A successful turn the agent started itself SHALL NOT cancel it.

#### Scenario: Human continues before the reset
- **WHEN** the human sends a message to a session with a pending limit-resume and that turn succeeds
- **THEN** the limit-resume is cancelled and is not delivered

#### Scenario: Session archived while waiting
- **WHEN** the human archives a session with a pending limit-resume
- **THEN** the limit-resume is cancelled, and the session stays archived at the reset

#### Scenario: Background task completes while waiting
- **WHEN** a background task's notification starts a turn in a session with a pending limit-resume and that turn succeeds
- **THEN** the limit-resume stays pending and is delivered at the reset

### Requirement: Limit-resumes are bounded and never re-routed
A limit-resume message SHALL never be parked, released, or forwarded, and SHALL never count as work held by the session. When the turn handling it ends after another final limit, the next limit-resume SHALL be scheduled at that reset, up to 3 consecutive limit-resumes; after the third, none SHALL be scheduled until a successful human or limit-resume turn of the session.

#### Scenario: Resume hits the limit again
- **WHEN** the turn handling a session's first limit-resume ends after a final limit
- **THEN** a second limit-resume is scheduled at the new reset, and the first is neither parked nor released to a group

#### Scenario: Cap reached
- **WHEN** the turn handling a session's third consecutive limit-resume ends after a final limit
- **THEN** no further limit-resume is scheduled

#### Scenario: Count restarts after success
- **WHEN** a session's limit-resume turn succeeds and a later turn ends after a final limit
- **THEN** a limit-resume is scheduled as the first of a new run

#### Scenario: Delivered resume is not held work
- **WHEN** a session whose last delivered message is a limit-resume ends a later turn after a final limit
- **THEN** no message is parked and a limit-resume is scheduled

### Requirement: A pending limit-resume shows the session as paused
While a session has a pending limit-resume, the system SHALL show that session as paused, with the limited profile as the reason and the resume time. The pause SHALL clear when the limit-resume is delivered or cancelled.

#### Scenario: Paused until the reset
- **WHEN** a limit-resume is scheduled for a session at 21:50
- **THEN** the session is shown as paused after a provider limit, resuming at 21:50

#### Scenario: Pause clears on cancel
- **WHEN** the human's successful turn cancels the pending limit-resume
- **THEN** the session is no longer shown as paused

### Requirement: Codex model capacity does not cool a shared login
Codex `serverOverloaded` SHALL NOT create or extend profile or shared-home quota cooldowns, use quota reset timestamps, or trigger quota-driven mailbox outcomes. This SHALL apply to internal retries, automatic recovery attempts, and exhausted capacity recovery. Actual quota failures and cooldowns recorded independently of capacity SHALL retain their existing behavior.

#### Scenario: Sibling profile remains eligible
- **WHEN** one Codex profile hits model capacity while another profile uses the same Codex home with no independent quota cooldown
- **THEN** capacity alone does not make the sibling profile ineligible for mail

#### Scenario: Exhausted quota snapshot alongside capacity
- **WHEN** a capacity error arrives with a cached exhausted weekly quota window
- **THEN** the capacity recovery still uses its ten-minute retry window and does not create a weekly cooldown from that error

#### Scenario: Real quota after capacity
- **WHEN** a capacity retry subsequently fails with `usageLimitExceeded`
- **THEN** capacity recovery ends and the actual quota failure follows the existing shared-home cooldown and mailbox resolution rules

#### Scenario: Independent cooldown remains
- **WHEN** a shared home already has an unexpired quota cooldown and a session reports capacity pressure
- **THEN** capacity handling neither clears nor extends that existing cooldown

### Requirement: A payment-required failure is a final credit limit
A chat agent request that fails with HTTP status 402, whether the status comes from the error class or from the error text the agent shows (`API Error: 402 …`), SHALL be recorded as a final limit event for the session's profile and provider in the `credit` window, with no reset time, whatever error class the agent reports. This rule SHALL apply only to Claude Code sessions; a Codex session's failures, a 402 included, SHALL NOT be recorded by it.

#### Scenario: OpenRouter balance cannot cover the request
- **WHEN** an `openrouter-opus` turn ends with an assistant error `unknown` whose text starts `API Error: 402 This request requires more credits`
- **THEN** one final limit event is recorded for `openrouter-opus` and provider `openrouter`, window `credit`, with no reset

#### Scenario: 402 under another error class
- **WHEN** a Claude Code session's request to any provider fails with `billing_error` and status 402
- **THEN** it is recorded as a final `credit` limit event

#### Scenario: A Codex session's 402 is not a credit limit here
- **WHEN** a Codex session's turn fails with HTTP 402
- **THEN** this rule records no `credit` limit event for it

### Requirement: A credit cooldown is bounded and ends early when credit returns
A final `credit` event has no reset when recorded, so its provider cools for one hour after it. The first usage pull completed after the event SHALL only set a baseline. A later pull reporting more remaining credit than the lowest any earlier post-event pull reported SHALL make its own time the event's known reset, held in memory only. Tracking SHALL start when this process records the event: an event recorded before a restart SHALL end only at its one-hour bound.

#### Scenario: Owner tops up
- **WHEN** a pull after a credit event reports $0.01 remaining and a later pull reports $10.01
- **THEN** the provider leaves cooldown at that later pull

#### Scenario: The first pull only sets the baseline
- **WHEN** the owner tops up before the first pull after a credit event, and that pull reports $10.01
- **THEN** the provider keeps cooling until a later pull reports more than $10.01 or one hour after the event passes

#### Scenario: No balance source
- **WHEN** a credit event is recorded for a provider with no usage pull
- **THEN** the provider cools for one hour after the event

#### Scenario: Restart during a credit cooldown
- **WHEN** the server restarts 20 minutes after a credit event
- **THEN** the provider stays cooling until one hour after the event, whatever later pulls report

### Requirement: Credit limits never park work
When the turn handling a delivered message in a Claude Code session ends after a final `credit` limit, the message SHALL be resolved as if no reset falls within any `parkIfResetWithin`: it SHALL follow the effective `otherwise` outcome (forward or release) and SHALL NOT be parked. Waiting reasons and the urgent-mail refusal for a provider cooling on credit SHALL say it is out of credit and give the cooldown's latest end, rather than a reset time.

#### Scenario: Group parks short resets
- **WHEN** a group's `onLimit` is `{ parkIfResetWithin: 3h, otherwise: forward }` and its `openrouter-sonnet` member's message ends on a credit limit
- **THEN** the message is forwarded with a handoff package to a candidate outside the cooling provider, and nothing is parked

#### Scenario: Urgent mail to a member out of credit
- **WHEN** the human sends urgent direct mail to an agent whose provider cools on credit
- **THEN** the send is refused with a message saying the provider is out of credit and when the cooldown ends at the latest

### Requirement: Connection failures are diagnostics, never limits
The existing limit predicate SHALL run first and unchanged in live
sessions: `rate_limit`, `billing_error`, `overloaded`, HTTP 429, and HTTP
402 (credit window) record limits on any status code, a 403 carrying a
limit class included. Only failures the predicate does not treat as limits
SHALL be classified as connection diagnostics, and no diagnostic SHALL
record a limit event, start a cooldown, or park, forward, or release work.

#### Scenario: A relay 403 cools nothing
- **WHEN** a session's model request fails with a relay 403 that carries no limit error class
- **THEN** no limit event is recorded, the profile does not cool, and the failure is classified as a connection diagnostic

#### Scenario: A limit-shaped 403 cools as before
- **WHEN** a request fails with a 403 carrying a `rate_limit` error class
- **THEN** the existing limit event records exactly as before and no diagnostic class applies

#### Scenario: The limit table is unchanged
- **WHEN** a turn fails with HTTP 429
- **THEN** the existing limit event records exactly as before

### Requirement: Connection tests never record limits
The connection test SHALL write no row of any kind. A limit-shaped test
outcome SHALL be reported as the test's limit class, with the reset time
when the response states one, and SHALL record no limit event, cooldown, or
other durable row. Live-session limit recording SHALL be unchanged.

#### Scenario: A test 429 reports and records nothing
- **WHEN** the connection test's request returns 429 with a stated reset time
- **THEN** the test result reports the limit class with that reset time and no limit event or cooldown exists

#### Scenario: A test 402 reports the credit class
- **WHEN** the connection test's request returns 402
- **THEN** the test result reports the credit class and nothing is recorded

### Requirement: Fresh time-window usage qualifies for early recovery
Final `five_hour`, `seven_day`, `seven_day_opus` and `seven_day_sonnet` events SHALL stop cooling at their first committed qualifying receipt, strictly between event and natural expiry. A live, authoritative `allowed` reading SHALL give finite usage in `[0, 100)` for the exact recorded provider and key. Pulls SHALL prove issuance, or observation if issuance is unavailable, after the event and by receipt. Any known stale or invalid timing vetoes recovery.

#### Scenario: An earlier reset and usable headroom corroborate recovery
- **WHEN** a later matching `allowed` report contains headroom and reports a reset instant after the final event, before its announced reset, and at or before the receipt
- **THEN** the cooldown ends at receipt, and reads before receipt still see the original cooldown

#### Scenario: Full or non-allowed usage takes precedence over an earlier reset
- **WHEN** a later matching report names an elapsed earlier reset and shows a full window or a report status other than `allowed`
- **THEN** the original cooldown still applies
- **AND** a change in the reported reset schedule has no effect by itself

#### Scenario: Future reset estimates do not decide recovery
- **WHEN** a later matching `allowed` report shows headroom and an earlier reset time still in the future
- **THEN** the event ceases cooling at receipt because the report shows headroom

#### Scenario: An elapsed reset without a usable window cannot recover cooling
- **WHEN** the only new evidence is a timestamp or a fresh status with a pre-event window retained for display
- **THEN** the original cooldown and its waiting reason remain in force

#### Scenario: Old or simultaneous receipts do not clear cooling
- **WHEN** matching headroom was received before or in the same millisecond as the final limit event
- **THEN** that event still cools, regardless of when the report was processed

#### Scenario: Late replies to pre-limit pulls preserve cooling
- **WHEN** a pull is issued before or in the same millisecond as the matching final event and returns otherwise eligible headroom later
- **THEN** the event keeps its cooldown and the reply does not wake dispatch for recovery

#### Scenario: An unproven pull cannot supply fresh headroom
- **WHEN** a pull response arrives after a final event but its issuance and actual observation times are unverified, a known timestamp is invalid, or either places the request or reading at or before the event even if the other is later
- **THEN** the receipt leaves the original cooldown in force

#### Scenario: A post-limit pull recovers at server receipt
- **WHEN** a live session pull supplies qualifying headroom and proves issuance strictly after the final event, or proves the matching reading was observed strictly after it when issuance is unavailable
- **THEN** the event remains cooling before receipt and ends at receipt, subject to its original scope

#### Scenario: Worker-only observations and replay leave cooling in place
- **WHEN** headroom comes from a worker pull with no live session publication, or is replayed from stored history
- **THEN** cooling stays in place and the receipt causes no recovery wake, even if the current account's worker pull publishes usage for display

#### Scenario: Recovery requires the exact provider and window
- **WHEN** fresh headroom is for another key even with the same period or label, for a different provider including one marked as sharing a login, or for an account whose provider identity is unverified
- **THEN** the final event continues to cool its original scope

#### Scenario: Unsupported and missing event identities retain their cooldown
- **WHEN** an event lacks a provider or window, or has an unrecognized window key, and later usage shows headroom
- **THEN** the report does not change the event's cooldown or its scope

#### Scenario: A model-scoped receipt ends only the scoped event
- **WHEN** two different scoped windows have final events and a same-provider report includes headroom for only the first event's exact model-scoped key
- **THEN** the first event ceases cooling its originating profile, the other scoped event continues cooling its own profile, and neither event cools the provider

#### Scenario: A receipt at the natural expiry does not recover the event
- **WHEN** matching headroom arrives at or after the reset, one-hour fallback, or routing read boundary that already ends an event's cooling
- **THEN** that receipt creates no early recovery and leaves the natural end unchanged

### Requirement: Recovered time windows keep their receipt cutoff
The latest relevant final event in each window SHALL decide that window, with recording order breaking ties for recoverable keys. The latest active end across windows SHALL decide the cooldown. Recovery SHALL survive restart even without current usage. Current and cutoff reads SHALL apply recovery only at or after its receipt, and each new final event SHALL need its own later qualifying receipt.

#### Scenario: Recovered windows leave other cooling in place
- **WHEN** both `five_hour` and `seven_day` still cool the same provider, and a qualifying report contains only `seven_day` headroom
- **THEN** the weekly window ends at receipt and the short window still supplies the effective cooldown

#### Scenario: A new final limit supersedes a recovered event
- **WHEN** a final event of the same provider and window is recorded after a previous event's recovery
- **THEN** the new event cools normally and a replay of the earlier receipt cannot release it

#### Scenario: Recovery evidence survives restart
- **WHEN** a server commits a qualifying receipt and restarts while the original event's reset is still in the future
- **THEN** the event stays recovered even with no live usage in `team_capacity`, and earlier-cutoff reads still show the cooling before receipt

#### Scenario: An event recorded before restart can recover
- **WHEN** a server restarts during a time-window cooldown and then receives new qualifying headroom
- **THEN** the persisted event stops cooling at that receipt

#### Scenario: Latest final event wins a tie
- **WHEN** two relevant final events of the same recoverable window have the same event time but different resets and no later report
- **THEN** the last recorded event supplies that window's cooldown
