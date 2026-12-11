# Team process metrics delta

## MODIFIED Requirements

### Requirement: Cooling time follows the routing rule
Cooling time SHALL reconstruct routing at each instant from a profile's own final events and its provider's provider-scoped finals. Each window's latest final decides its end at the earliest of reset (one hour after the event if unknown), qualifying receipt or routing read boundary. The latest active end decides the profile cooldown. The union SHALL count once within each metric or baseline window.

#### Scenario: A shorter reset supersedes a longer one
- **WHEN** a final event resetting in five hours is followed a minute later by a final event resetting a minute after that
- **THEN** about two minutes of cooling are counted, not five hours

#### Scenario: A short later window does not shorten a weekly one
- **WHEN** a final event for window `seven_day` resets in three days and a later provider-scoped event for window `five_hour` resets two hours after it
- **THEN** cooling counts until the `seven_day` reset (clipped by routing's read window), not the `five_hour` one

#### Scenario: Event outside the read cutoff
- **WHEN** a final event's reset is 30 hours after it
- **THEN** cooling counts only until routing stops reading that event, 24 hours after it

#### Scenario: A sibling model's provider-scoped event counts
- **WHEN** `glm` of provider `zai` has a final provider-scoped event and `glm-flash` of the same provider has no event of its own
- **THEN** `glm-flash`'s cooling time includes that event's cooldown, while a model-scoped window event on `glm` would count in `glm`'s cooling time alone

#### Scenario: A fresh receipt cuts off historical cooling at receipt
- **WHEN** a final event at 09:00 has a reset later that day and matching headroom is received at 09:10
- **THEN** a read ending at 09:05 counts five minutes, one ending at 09:10 counts ten minutes, and a later read spanning the same event counts only ten minutes for it, including after restart

#### Scenario: Overlap and renewed limits use their own intervals
- **WHEN** another window stays active past a recovery receipt and a new final event of the recovered window arrives later
- **THEN** cooling is the union of the applicable intervals, clipped separately to the metric and baseline windows, and the new event starts its own interval

#### Scenario: Recovery and actual park time are counted separately
- **WHEN** a receipt ends cooling and advances a parked resume whose holder remains busy
- **THEN** cooling time is cut at receipt but parked time continues until the work's park episode actually closes

#### Scenario: A later receipt leaves a frozen report alone
- **WHEN** a report snapshot has already been stored and a later receipt ends a time-window cooldown
- **THEN** fresh metric reads use the receipt when within their cutoff, and the stored snapshot remains unchanged
