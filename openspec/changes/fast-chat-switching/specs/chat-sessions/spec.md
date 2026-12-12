## MODIFIED Requirements

### Requirement: Attaching delivers the recent history window
On attach, the system SHALL deliver only the turns that started within the 24 hours ending at the session's newest dated event, within the history size budget, and at least the newest part of the newest turn. A turn SHALL be split only where the size budget requires it. Pending requests, unfinished output, activity, and rosters SHALL be delivered whatever their age. The snapshot SHALL state whether older history exists. This SHALL apply to live and archived chats.

#### Scenario: Long-running session opens on its last day
- **WHEN** a client attaches to a chat whose conversation spans five days, whose newest event is from now, and whose last day fits the size budget
- **THEN** the transcript shows only the turns that started in the last 24 hours, and the top of the transcript offers to load earlier messages

#### Scenario: Idle session still opens on its last work
- **WHEN** a client attaches to a chat whose newest event is three days old
- **THEN** the transcript shows the turns that started in the 24 hours before that event, not an empty transcript

#### Scenario: A turn that began before the window is kept whole
- **WHEN** a turn started 25 hours before the newest event, its tool results arrived within the last 24 hours, and it fits the size budget
- **THEN** the turn is either delivered whole or left wholly to older history, and no tool entry of that turn is shown without its call or result

#### Scenario: Short conversation has no older history
- **WHEN** a client attaches to a chat whose whole conversation lies within the window and holds at most 500 events and 512 KiB of serialized events
- **THEN** the whole conversation is shown and no control to load earlier messages is offered

#### Scenario: A short day over the event cap is still budgeted
- **WHEN** a client attaches to a chat whose whole conversation lies within 24 hours, in two units holding 501 events together, and the newest unit alone fits both the 500-event and the 512 KiB limits
- **THEN** only that newest whole unit is shown, the older unit stays in older history, and the control to load earlier messages is offered

#### Scenario: Old pending request is still shown
- **WHEN** an approval requested 30 hours ago is still pending at attach
- **THEN** its approval card is shown even though its turn lies before the window

#### Scenario: A resumed reopen shows the same window
- **WHEN** a client reopens a chat it still holds from this page load, and the server resumes the held transcript instead of sending a full snapshot
- **THEN** the transcript shows exactly the turns, start, and load-earlier control that the full snapshot for the same attach, with the same history start sent beside the held markers, would show

### Requirement: Users load earlier history on request
While older history exists, the top of the transcript SHALL offer a control to load earlier messages. Each use SHALL prepend the 24 hours before the oldest loaded entry, within the history size budget and at least one part of a turn, without moving the entries the user is reading. The control SHALL show progress while loading, SHALL be disabled while disconnected, and SHALL be replaced by a start-of-conversation marker once nothing older remains.

#### Scenario: Load one more day
- **WHEN** the user activates the load-earlier control in a chat with a week of quiet history
- **THEN** the turns of the preceding 24 hours appear above the previously oldest entry, and the entry the user was looking at stays where it was on screen

#### Scenario: A busy day loads in steps
- **WHEN** the 24 hours before the oldest loaded entry hold 1,500 events in parts that each fit, and the user activates the control
- **THEN** at most 500 of them appear, the control is still offered, and the next use continues from the new oldest entry

#### Scenario: A page may carry one oversized part
- **WHEN** the 24 hours before the oldest loaded entry hold one part of 501 events and nothing smaller can be delivered
- **THEN** that part appears whole, and the control is offered only if older events actually remain

#### Scenario: Reaching the beginning
- **WHEN** the user loads earlier messages until the first turn of the conversation is shown
- **THEN** the control is replaced by a marker stating that this is the beginning of the conversation

#### Scenario: Gap in activity
- **WHEN** the 24 hours before the oldest loaded turn contain no turns but older turns exist
- **THEN** one use of the control still loads from the nearest older turn, within the size budget: the whole turn when it fits both limits, otherwise its newest parts that fit, or its single oversized newest part alone, and the control stays offered while older events remain

#### Scenario: Disconnected
- **WHEN** the connection to the server is lost
- **THEN** the load-earlier control is disabled until the connection returns

#### Scenario: Paging continues after a resumed reopen
- **WHEN** the user loaded an earlier page, switched to another chat, switched back so that the reopen resumed the held transcript, and activates the control again
- **THEN** the next page ends immediately before the oldest shown entry, and no entry is skipped or shown twice

## ADDED Requirements

### Requirement: Reopening a held chat transfers only what changed
On reattach to a held transcript (same page load), the server SHALL send only the events after the newest held one and the new start when the generation matches the memo, the start is in the held range, and no held tool call before it has its result at or after it; else the full snapshot. The generation SHALL change when the memo is populated or replaced, never on appends. The client SHALL fold and trim below the start to equal the full snapshot. Expansion SHALL travel only as the history start.

#### Scenario: Switching back after new work
- **WHEN** the user switches back to a chat whose agent added 40 events since the client last showed it, the recomputed window still starts within what the client holds, and no held tool call before that start has its result at or after it
- **THEN** the server sends those 40 events and the window start, not the whole window, and the transcript shows what the full snapshot for the same attach would show

#### Scenario: Switching back with nothing new
- **WHEN** the user switches back to a chat that has not changed, and the recomputed window starts at the oldest entry the client holds
- **THEN** the server sends no transcript events, and the transcript is unchanged

#### Scenario: Nothing new but the window moved on
- **WHEN** the user switches back to a chat with no new events, events that arrived while it was shown move the recomputed window start past the oldest entry the client holds, and no held tool call before that start has its result at or after it
- **THEN** the server sends no transcript events and the new start, and the client drops the entries before it

#### Scenario: The window slid while away
- **WHEN** the recomputed window starts after the oldest entry the client holds but not after the newest, no held tool call before that start has its result at or after it, and the user had not loaded earlier history
- **THEN** the client drops the entries before the new start, and the load-earlier control is offered

#### Scenario: Too much changed to resume
- **WHEN** so many events arrived while the user was away that the recomputed window starts after the newest event the client holds, including immediately after it
- **THEN** the server sends a full snapshot and the client replaces the transcript with it

#### Scenario: The server cannot match the held events
- **WHEN** the newest event the client holds is unknown to the server, for example after a server restart
- **THEN** the server sends a full snapshot and the client replaces the transcript with it

#### Scenario: A replayed interior event keeps the endpoints but not the generation
- **WHEN** a released archived chat is replayed, the replay rewrites an interior event while both held endpoint ids survive, and the client reattaches with its held markers
- **THEN** the stale history generation fails the proof and the server sends a full snapshot whose transcript matches the replayed history

#### Scenario: A late result across the new start falls back
- **WHEN** the recomputed window starts after a tool call the client holds and before that call's result, which lies in a later turn, whether or not any event arrived since the client last showed the chat
- **THEN** the server sends a full snapshot, and the result is shown as that full snapshot shows it, marked "call not loaded"

#### Scenario: A resume carries an oversized part as the full snapshot would
- **WHEN** the recomputed window is one part of 502 events of a single assistant message, it starts at the oldest event the client holds, and the client holds only that part's first event
- **THEN** the server sends the other 501 events, exactly what the full snapshot for the same attach would add, although they exceed the 500-event cap as that window does

#### Scenario: A resume fits where its full window did not
- **WHEN** the recomputed window is one part of 501 events of a single assistant message, it starts at the oldest event the client holds, and the client holds only that part's first event
- **THEN** the server resumes with the other 500 events, which fit the 500-event cap, rather than falling back because the full window is over it

#### Scenario: An expanded reopen keeps the loaded history
- **WHEN** a chat has 600 single-event turns, the client holds the first 550 after loading earlier history, the plain recomputed window would start at the 101st event, and the client reattaches with its held markers and the history start at the first event
- **THEN** the server resumes with only the 50 newer events, and the transcript keeps the first event and equals the full snapshot widened to that history start

#### Scenario: Expansion is stated, not inferred
- **WHEN** a client reattaches with held markers and the history start it already sends after the user had loaded earlier history, and another reattaches with held markers but without that start
- **THEN** the first resumes from the oldest loaded turn and the second from the recomputed recent window

#### Scenario: An older server keeps loaded history
- **WHEN** a client that had loaded earlier history reopens the chat on a server that does not understand held markers
- **THEN** the server answers with the full window from the oldest loaded turn, as before this change, and the client shows every entry it had loaded

#### Scenario: Pending requests and rosters stay authoritative
- **WHEN** the server sends only newer events on reattach
- **THEN** pending requests, activity, rosters, notices, and held messages are still delivered whole and replace the client's copies

#### Scenario: A reconnect while shown is unchanged
- **WHEN** the connection drops and returns while a chat is shown
- **THEN** the client reattaches with the start of what it shows, as before this change, and no held resume is attempted

### Requirement: Archived chats release their loaded history
After 10 minutes with no subscriber, the server SHALL release an archived chat's loaded history only if it has no driver, no load in flight, no live events, no retryable state, and either it never started (no source) or a final check after a fresh replay equal to the memo finds its source unchanged since before that replay. Else the memo SHALL be kept. While the source is unchanged since that check, opening or a tool payload SHALL show the same content. Unarchived chats SHALL keep it.

#### Scenario: Idle archived chat is released
- **WHEN** an archived chat's last client detaches, 10 minutes pass with no new subscription, and exact replay is safe
- **THEN** the server no longer holds that chat's loaded history

#### Scenario: An archived chat with live-only state is kept
- **WHEN** an archived chat holds event entries its stored transcript does not contain, such as a policy notice emitted while its agent stopped
- **THEN** the memo is not released, and opening the chat still shows those entries

#### Scenario: A load cancelled before subscribing still leaves a timed memo
- **WHEN** an attach to an archived chat starts its history load and detaches before the load completes, and the load still populates the memo
- **THEN** the populated memo is armed with the same eligible-idle deadline and is released when it passes

#### Scenario: A never-started archived chat is released on eligibility
- **WHEN** an archived chat that never started, so it has no transcript and an empty loaded history, has no subscriber for 10 minutes and is otherwise eligible
- **THEN** the server releases its loaded history without a verification replay, and reopening it still shows an empty transcript

#### Scenario: A source that became unreadable is kept
- **WHEN** an eligible archived chat that has a transcript has it deleted or made unreadable after its history loaded, and its idle deadline passes
- **THEN** the memo is not released, and reopening and expanding a withheld tool payload still show the content the memo holds

#### Scenario: A source removed or replaced during the check is kept
- **WHEN** an eligible archived chat's transcript is unlinked, renamed over, or written to while the release check replays it, and the replay itself still matches the memo
- **THEN** the memo is not released, and reopening and expanding a withheld tool payload still show the content the memo holds

#### Scenario: A source changed just as the release completes
- **WHEN** another process deletes or rewrites an eligible archived chat's transcript after the release check's final look at the file and before the release takes effect
- **THEN** the history is released, and the chat afterwards reads exactly as one whose transcript was lost or rewritten after its release

#### Scenario: A source lost after release reads as unavailable
- **WHEN** a released archived chat's transcript becomes missing or unreadable after the release check's final look at it
- **THEN** reopening shows the history-unavailable notice and a withheld payload shows "Full output unavailable", as for any unloaded chat whose transcript is missing

#### Scenario: A source rewritten after release shows the rewrite
- **WHEN** a released archived chat's transcript is rewritten with different content after the release check's final look at it
- **THEN** reopening shows the rewritten transcript, as for any unloaded chat

#### Scenario: Reopening a released chat
- **WHEN** the user opens an archived chat whose history was released, and its transcript is unchanged since the release check's final look at it
- **THEN** the transcript shows the same entries it showed before the release

#### Scenario: Tool payloads read a released chat
- **WHEN** the user expands a withheld tool payload of a released chat whose transcript is unchanged since the release check's final look at it
- **THEN** the full payload is served as before the release, and reading it does not load the chat's history back into memory

#### Scenario: A watched archived chat is kept
- **WHEN** a client stays subscribed to an archived chat for an hour
- **THEN** the server keeps its loaded history

#### Scenario: A live chat is never released
- **WHEN** a chat that is not archived has no subscriber for an hour
- **THEN** the server keeps its loaded history

#### Scenario: Restoring a released chat
- **WHEN** the user restores an archived chat whose history was released, and its transcript is unchanged since the release check's final look at it
- **THEN** the restored chat shows its whole earlier conversation followed by its new turns, with no duplicated entries
