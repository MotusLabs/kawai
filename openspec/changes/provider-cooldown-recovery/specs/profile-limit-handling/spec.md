# Profile limit handling delta

## MODIFIED Requirements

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

## ADDED Requirements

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
