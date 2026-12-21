# team-workspace Specification

## Purpose
Provide the repository-level Team workspace where the human supervises a team's product strategy, tasks, attention items, and group settings in one view that is independent of any selected chat.

## Requirements

### Requirement: A Team workspace opens at repository level, independent of the selected chat
The system SHALL open Team mode for a repository's team from its navigator **Team** entry, the chat header's **Team** button, or the mode switch, on the team's last area or on Today the first time, independent of the selected chat. Returning from a chat SHALL restore the team, area, and selection.

#### Scenario: Open the workspace from the navigator
- **WHEN** the human opens the **Team** entry of a repository for the first time in this browser tab
- **THEN** Team mode opens on Today for that repository's team

#### Scenario: The workspace survives chat selection
- **WHEN** the human selects a chat while Team mode shows a selected task, then returns through the mode switch, the Team entry, or the browser's Back
- **THEN** Team mode reopens on the same team with the same area and selection

#### Scenario: The workspace survives its transport chat being killed
- **WHEN** the chat session whose connection carries Team mode's requests is killed while Team mode is open
- **THEN** Team mode stays open on its team, because it is addressed by the team's directory and not by any chat, and shows a disconnected state only when no connection is left

#### Scenario: No placeholder Plans
- **WHEN** no Plans view is registered and Team mode renders its rail
- **THEN** no Plans content or placeholder is shown; Plans remains a documented extension point until its view registers

### Requirement: Task rows show workflow stage separately from task status
Each task row SHALL show its title, task status, workflow stage, accountable session or role, worktree, current waiting reason, and next action. The workflow stage SHALL be projected from the task's assignment and its result, findings, and handoff records, and displayed separately from task status. A finished agent turn SHALL NOT mark a task done.
#### Scenario: Stage and status are distinct
- **WHEN** an assigned task's agent finishes a turn with no result submitted
- **THEN** the row still shows the task's own status and a workflow stage of Implementing, not done

#### Scenario: A review request moves the stage
- **WHEN** a result's review handoff is outstanding
- **THEN** the row shows a workflow stage of In review alongside the unchanged task status

#### Scenario: A queued review handoff already shows In review
- **WHEN** a review handoff is dispatched and still queued while its result is unaccepted
- **THEN** the row shows In review — the ladder's handoff order precedes Awaiting acceptance

#### Scenario: Failing findings show Fixes requested
- **WHEN** no handoff is outstanding and the newest findings bound to the task's unaccepted outstanding result have the verdict fail
- **THEN** the row shows a workflow stage of Fixes requested and a next action of Wait for fixes, not Awaiting acceptance

#### Scenario: Passing findings leave the result awaiting acceptance
- **WHEN** the newest findings bound to the unaccepted outstanding result have the verdict pass, or the result has no findings
- **THEN** the row shows a workflow stage of Awaiting acceptance

#### Scenario: A closed task shows no stage
- **WHEN** a task's status is done while its last assignment stands delivered
- **THEN** the row shows no workflow stage, not Implementing

#### Scenario: Accountability falls back to the requested role
- **WHEN** a group assignment is queued with no claimed agent
- **THEN** the row shows the requested role as the accountable party and names no session

### Requirement: Task rows can be filtered and closed tasks stay searchable
The task list SHALL filter by active, blocked, awaiting human, awaiting acceptance, group, and worktree. Tasks with status done or cancelled SHALL be searchable but excluded from the default list. Filters and the selected task SHALL survive navigation within the workspace.
#### Scenario: Closed tasks are absent by default
- **WHEN** the workspace opens on a team with done tasks
- **THEN** those tasks are not in the default list and are found by search

#### Scenario: Awaiting-human filter narrows the list
- **WHEN** the human applies the awaiting-human filter
- **THEN** only tasks whose next action requires a human are listed

#### Scenario: Filters survive navigation
- **WHEN** the human filters by worktree, opens a task, and navigates back
- **THEN** the worktree filter and the selected task are unchanged

### Requirement: The attention queue lists what needs a human or is waiting on an agent
The attention queue SHALL consolidate pending approvals and questions, uncertain deliveries, staffing waits, pending acceptance, and results whose review requested fixes. Each item SHALL show its cause, owner, impact scope, next action, and a link to its card, task, or message. Human-required items SHALL be separated from agent-owned waits. Pending acceptance SHALL be owned by the party expected to close the task. Fixes requested of a gone submitter SHALL name who acts next.
#### Scenario: An open approval is a human-required item (E05)
- **WHEN** a session has a pending approval
- **THEN** the queue lists it as human-required with the session as owner, its task as impact scope, and a link to that chat's approval card

#### Scenario: A staffing wait is agent-owned (E05)
- **WHEN** a message waits on a group cap
- **THEN** the queue lists it under agent-owned waits with the capacity as its cause and a link to the message

#### Scenario: An uncertain delivery needs the human
- **WHEN** a message is held as an uncertain delivery
- **THEN** the queue lists it as human-required with retry or discard as its next action and a link to the message

#### Scenario: Pending acceptance needs the human
- **WHEN** a submitted result of a task the human created awaits **Accept result**, and its newest findings, if any, pass
- **THEN** the queue lists it as human-required with the task as impact scope and a link to the task

#### Scenario: An agent-created task's acceptance waits on its creator
- **WHEN** a submitted result of a task created by a live agent session awaits acceptance, and its newest findings, if any, pass
- **THEN** the queue lists it under agent-owned waits with that session as owner, the task as impact scope, and a link to the task
- **AND** the human can still accept the result from the task

#### Scenario: A creator that is gone hands acceptance to the human
- **WHEN** the agent session that created the task is archived or killed and the task's result awaits acceptance
- **THEN** the queue lists that pending acceptance as human-required

#### Scenario: A running execution's task asks nothing of the human
- **WHEN** a submitted result of a task a running execution owns has not been accepted, and its newest findings, if any, pass
- **THEN** the queue lists no pending acceptance for it, and its task row's next action is Wait for Kawai

#### Scenario: Failing findings are a wait for fixes
- **WHEN** the newest findings bound to a task's unaccepted outstanding result have the verdict fail, and the result's submitter is a live session
- **THEN** the queue lists one agent-owned fixes-requested item with the result's submitter as owner, Wait for fixes as its next action, the task as impact scope, and a link to the task
- **AND** no pending acceptance is listed for that result

#### Scenario: Fixes of a gone submitter under a running execution wait for Kawai
- **WHEN** the newest findings of an unaccepted result of a task a running execution owns fail, its submitter is archived or gone, and no live session holds the task's assignment
- **THEN** the fixes-requested item's cause names the submitter as archived and no session running the task, its owner is Kawai, and its next action is Wait for Kawai to dispatch the fix

#### Scenario: Fixes of a gone submitter outside an execution need a handoff
- **WHEN** the newest findings of an unaccepted result of a task no execution owns fail, its submitter is archived or gone, and no live session holds the task's assignment
- **THEN** the fixes-requested item names the submitter as archived and no session running the task, it is owned by the task's live agent owner (an agent-owned wait) or else by the human (human-required), and its next action is Hand off for fixes

#### Scenario: A live holder still owns the wait
- **WHEN** the submitter of a failing result is archived but another live session has claimed the task's assignment
- **THEN** the fixes-requested item is an agent-owned wait owned by that session

### Requirement: Attention items have a stable identity and accept later sources
Each attention item SHALL carry a kind, a stable identity, and a link that MAY target a card. A later change MAY add kinds — plan holds, stalls, Lead decision cards — without changing the item shape. An item of an unrecognized kind SHALL still be rendered with its cause and next action rather than dropped.
#### Scenario: An unrecognized kind still renders
- **WHEN** the queue receives an item whose kind this client does not know
- **THEN** the item is listed with its cause, owner, impact scope, next action, and link

#### Scenario: A card link is accepted
- **WHEN** an item's link targets a card
- **THEN** the item renders and its link opens that card

### Requirement: Attention counts reconcile after reconnect without duplicate toasts
On open and on reconnect the workspace SHALL replace its attention items and counts with the authoritative snapshot rather than incrementing them. Each item identity SHALL raise at most one toast per client session across its transitions; a reconnect that replays unchanged state SHALL raise no toast.
#### Scenario: Reconnect converges the counts (E05, E13)
- **WHEN** the connection drops while two approvals are pending and one is resolved, then the client reconnects
- **THEN** the workspace shows one attention item, not two and not three

#### Scenario: Replaying state does not re-toast (E05, E13)
- **WHEN** a reconnect resends a snapshot whose items are unchanged
- **THEN** no toast is raised for those items

### Requirement: Members is a read-only inspection of group settings
The Agents area (formerly the Members tab) SHALL list each of the team's groups with its role description, live membership, task-creation right, effective workers grouped by provider with caps and live counts, effective approval policy with its source (group file, team default, or built-in), member cap, routing strategy and limit policy, effort with any per-model effort, and routing warnings. A prompt change SHALL affect future agent starts only and SHALL NOT elevate runtime permissions.

#### Scenario: Caps show live counts
- **WHEN** a group allows two members on a model and one is live
- **THEN** the row shows 1 of 2 for that model with the live member named

#### Scenario: Workers are grouped by provider
- **WHEN** the `juniors` group sets `workers: { glm-flash: 3, haiku: 2 }`, with `glm-flash` a model of provider Z.AI and `haiku` a model of provider Claude
- **THEN** the group's row shows `glm-flash` under Z.AI and `haiku` under Claude, each with its cap and live count

#### Scenario: Members cannot be edited
- **WHEN** the human opens Agents
- **THEN** it presents no control that writes a group file or changes a running agent's permissions


#### Scenario: The only write is the setup action
- **WHEN** the human opens the Agents area of a team whose main checkout has no group files
- **THEN** its only control that writes a group file is Set up team, and no control changes a running agent's permissions
#### Scenario: A warning names what fell back
- **WHEN** a group file lists a model the catalog does not define
- **THEN** the group's row shows that warning alongside the settings that took effect

#### Scenario: Per-profile effort is shown beside the group effort
- **WHEN** a group sets `effort: low` and `modelEffort: { haiku: xhigh }`
- **THEN** the group's row shows effort `low` together with `xhigh` for the `haiku` model

#### Scenario: Approval source is shown
- **WHEN** the team has no default and a group has no `approval:` key
- **THEN** the group's row shows manual as the built-in policy

#### Scenario: An ignored auto key is a warning
- **WHEN** the team has no default and a group sets `approval: auto`
- **THEN** the group's row shows manual as the built-in policy and a warning that `approval: auto` has no effect and auto comes only from the team default

#### Scenario: A manual key is shown as the group's own policy
- **WHEN** the team default is auto and a group sets `approval: manual`
- **THEN** the group's row shows manual from the group file

### Requirement: Members names the source file of every setting
Each group row SHALL name the file that defines it and, when both layers define it, both paths with the one in effect marked. The row SHALL state that prompt changes apply to future agent starts only.
#### Scenario: A project file overrides a user file
- **WHEN** `~/.kawai/groups/devs.md` and `<main-checkout>/.kawai/groups/devs.md` both define `devs`
- **THEN** the row marks the project file as in effect and lists the user file beneath it

#### Scenario: A single-layer group names one file
- **WHEN** a group is defined only in the user's home
- **THEN** the row names that file as its source

### Requirement: The morning summary groups the interval's outcomes
Today's **Last 24 hours** section SHALL list completed results, capacity waits, approvals, uncertain deliveries, and finished turns without a result over the last 24 hours, each bucket counting its items and linking to them. A finished turn with no submitted result SHALL NOT be counted as a completed result.

#### Scenario: Each bucket is populated (E13)
- **WHEN** the last 24 hours hold a submitted result, a cap wait, an open approval, an uncertain delivery, and an agent that finished a turn with no result
- **THEN** the summary shows one item in each of the five buckets

#### Scenario: A finished turn is not a completion (E13)
- **WHEN** an agent finishes a turn and submits no result
- **THEN** it appears only in the finished-turn-without-result bucket and never among completed results

#### Scenario: Resolved items leave the buckets (E13)
- **WHEN** an approval in the summary window is answered
- **THEN** the recomputed summary no longer lists it as an open approval

#### Scenario: A restart keeps durable buckets (E13)
- **WHEN** the server restarts and the workspace opens
- **THEN** completed results and uncertain deliveries in the window are still listed, while capacity waits list only waits the running server has observed

#### Scenario: Capacity waits state their runtime bound (E13)
- **WHEN** the summary shows the capacity-waits bucket
- **THEN** the bucket carries a label naming it runtime-only — it lists only waits the running server has observed

### Requirement: The workspace supports one-handed list and detail navigation
A decision SHALL open as a full-screen answer view with its send action pinned at the bottom and an **Undo** for 10 seconds before transmission. Disconnect or resolution elsewhere SHALL cancel the pending send and retain the draft with a notice. Closing or reloading the tab SHALL cancel an unsent answer, as disclosed in the pending view. Lists and details SHALL use an explicit **Back** action. Unsubmitted drafts and the current selection SHALL survive navigation within Team mode.

#### Scenario: Back returns to the preserved list (E14)
- **WHEN** the human filters tasks, opens one on a narrow viewport, then uses **Back**
- **THEN** the filtered list and selection are as they were

#### Scenario: Opening a chat preserves workspace state (E14)
- **WHEN** the human opens a session from an attention item and returns
- **THEN** the area, filters, and selection are unchanged

#### Scenario: Answer a decision on a phone
- **WHEN** on a 390 px wide viewport the human opens a decision from Needs you, picks an option, and sends
- **THEN** the answer is sent once after the 10-second undo window, and the view offers the next item that blocks a plan


#### Scenario: A narrow viewport shows the phone layout
- **WHEN** the viewport is below 768 px wide
- **THEN** Team mode replaces the rail with a bottom bar (Needs you, Plans, Task flow, Messages) and shows Today as a phone inbox: the plans paused on the human first, then items that unblock a plan, then quick yes-or-no items, each with its actions as full-width targets of at least 44 by 44 px
#### Scenario: Navigation preserves the undo window
- **WHEN** the human schedules a decision answer on a phone and opens a chat after two seconds
- **THEN** Undo remains available for the remaining eight seconds and no answer is sent early

#### Scenario: Undo stops the send
- **WHEN** the human sends a decision on a phone and presses **Undo** within 10 seconds
- **THEN** no answer is sent and the answer view is shown again with the choice kept

### Requirement: The workspace is keyboard accessible
Every workspace control SHALL be reachable and operable from the keyboard, show a visible focus indicator, and have an accessible name. Every state SHALL carry a text label in addition to any color or icon.
#### Scenario: Keyboard-only attention handling (E14)
- **WHEN** the human uses only the keyboard to open the workspace and resolve an attention item
- **THEN** each control shows visible focus, is named, and the item's state change is announced as text

### Requirement: Workspace reads are team-scoped and refuse cross-team access
Every Team page read and action SHALL be scoped to the team of the repository path the page addresses. A path that is not a discovered repository, one of its listed worktrees, or the project directory of an existing chat session SHALL be refused. Another team's task, message, strategy, session, or worktree SHALL be refused server-side and SHALL NOT appear on the page.

#### Scenario: A second repository stays isolated (E14)
- **WHEN** a second repository's team is open beside the first
- **THEN** each workspace lists only its own team's tasks, members, messages, attention counts, and worktrees

#### Scenario: Cross-team ids are refused (E14)
- **WHEN** a workspace request names a task id belonging to another team
- **THEN** the server refuses it and no data for that task is returned

#### Scenario: Cross-team links are refused (E14)
- **WHEN** a workspace link names a task, message, or strategy of another team
- **THEN** the owning connection refuses it and the workspace shows no data for it

#### Scenario: An unknown path is refused
- **WHEN** a Team page request addresses a directory that is neither a discovered repository, a listed worktree, nor a chat session's project directory
- **THEN** the server refuses it and returns no team data

#### Scenario: Works with no chat
- **WHEN** a repository has only terminal sessions and the human opens its Team entry
- **THEN** its tasks, messages, mailbox, strategy, and members load

### Requirement: The workspace stays current without a manual refresh
The workspace SHALL receive one authoritative snapshot on open and on reconnect, and unfiltered change pushes the client applies. A new attention item or a stage change SHALL appear without a manual reload.
#### Scenario: A new approval appears live
- **WHEN** a session raises a pending approval while the workspace is open
- **THEN** the attention queue shows it without a manual refresh

#### Scenario: Opening always snapshots
- **WHEN** the workspace is opened after a period of change
- **THEN** it receives a full authoritative snapshot before any incremental push is applied

### Requirement: Team views are mounted only on the Team page
Tasks, Conversations (Threads and Delivery), and Strategy SHALL be shown only as areas of Team mode, never in a chat's side slot. A chat SHALL reach them through its header's Team button or task chip, which open Team mode for the chat's team.

#### Scenario: A task chip opens the Team page
- **WHEN** the human clicks a chat's task chip
- **THEN** Team mode for the chat's team opens on Tasks with that task selected

#### Scenario: Same record from any entry point
- **WHEN** the human opens a task from the navigator's Team entry and later from a chat's task chip
- **THEN** both show the same Team mode view of that task, with the same revisions, journal, and messages

### Requirement: Product Strategy is a tab with full-width sub-views
The **Strategy** area SHALL hold the strategy as four sub-views at Team mode's full content width: an overview of the direction, a review of one revision in review, the draft editor, and the revision history. Each sub-view SHALL keep the existing strategy actions and their human-only approval rules. A team with no strategy record SHALL show the capture affordance in the overview.

#### Scenario: Overview leads with direction
- **WHEN** the human opens Strategy for a team with an approved revision
- **THEN** purpose, primary users, needs and outcomes, use cases, principles, and boundaries are shown first, with every other section collapsed and expandable

#### Scenario: Review shows the diff beside the findings
- **WHEN** the human opens the review of revision 3 on a wide viewport
- **THEN** the changes from the approved revision and the Known / Assumed / Not decided findings are side by side, with **Approve revision 3** and **Withdraw** below them

#### Scenario: The draft editor keeps its text across sub-views
- **WHEN** the human edits a draft, switches to History, and returns to the draft
- **THEN** the unsaved text is unchanged

#### Scenario: No record offers capture
- **WHEN** the team has no strategy record
- **THEN** the overview offers capture, and the Tasks, Conversations, and Agents areas work as usual

### Requirement: Mailbox rows collapse to one line and can be searched
Each row of Conversations › Delivery SHALL show by default one line: sender, recipient, age, priority, its waiting reason's immediate blocker, and the first line of its body. Expanding a row SHALL show the full body, every constraint, and any handoff detail. A search box SHALL narrow every section to rows whose sender, recipient, body, or reason contains the text. Empty sections SHALL be hideable.

#### Scenario: Expand a row
- **WHEN** the human expands a queued row whose body is twenty lines
- **THEN** the full body and the row's other waiting constraints are shown, and collapsing it returns to one line

#### Scenario: Search narrows the sections
- **WHEN** the human searches `strategy-ui`
- **THEN** only rows whose sender, recipient, body, or reason contains `strategy-ui` remain, and each section's count reflects the match

#### Scenario: Hide empty sections
- **WHEN** the human turns on hiding empty sections and Receiving has no rows
- **THEN** Receiving is not shown

### Requirement: Messages rows group by thread and collapse
Conversations › **Threads** SHALL group its list by thread: one collapsible row per thread, showing its latest message and message count. Message bodies SHALL be clamped to a few lines until expanded. **Expand all** and **Collapse all** SHALL act on every loaded thread. Opening a thread SHALL keep showing its detail and composer.

#### Scenario: A thread collapses to one row
- **WHEN** a thread holds six messages
- **THEN** the list shows one row for it with its latest message and a count of 6, and expanding it lists the six messages

#### Scenario: Long bodies are clamped
- **WHEN** a message body is longer than the clamp
- **THEN** the row shows its first lines with a control to show the full body

#### Scenario: Expand all
- **WHEN** the human chooses Expand all
- **THEN** every loaded thread row is expanded, and Collapse all collapses them again

### Requirement: Messages search covers the whole history
Conversations › Threads SHALL offer a text search that the server applies to the team's whole message history alongside the other filters, matching message bodies and participant names. It SHALL NOT be limited to loaded pages. Paging SHALL continue within the search's results.

#### Scenario: Search finds an old message
- **WHEN** the human searches a phrase that appears only in a message older than every loaded page
- **THEN** the list shows that message's thread

#### Scenario: Search combines with filters
- **WHEN** the human filters to urgent mail and searches `review`
- **THEN** only urgent messages containing `review` are listed, and **Load more** continues within those results

#### Scenario: A live message outside the search
- **WHEN** a new message that does not contain the search text arrives while a search is active
- **THEN** it is not added to the list

### Requirement: Tasks search and collapse
The **Tasks** area SHALL offer a search box over each task's title and current direction in its List and Board views. It SHALL show subtasks nested under their parent, with each parent collapsible. Each section of a task's detail — direction, acceptance, revision history, journal, subtasks, and messages — SHALL collapse and expand on its own.

#### Scenario: Search highlights matches
- **WHEN** the human searches `usage bar`
- **THEN** only tasks whose title or current direction contains it are listed, with the match marked, and a matching subtask is shown under its parent

#### Scenario: Collapse a parent
- **WHEN** the human collapses a parent task with two subtasks
- **THEN** its subtasks are hidden and the parent row shows that it has 2

#### Scenario: Detail sections collapse independently
- **WHEN** the human collapses Revision history and then opens another task
- **THEN** Revision history is collapsed in that task's detail too, while the other sections keep their own state

### Requirement: Each tab keeps its view state while the page is open
Each area's search, filters, expanded items, and selection SHALL survive switching areas, opening a chat and returning, and reconnecting, for as long as the browser tab is open. They SHALL be kept per team, so two teams SHALL NOT share them. They SHALL NOT be sent to the server.

#### Scenario: State survives a chat visit
- **WHEN** the human searches Conversations › Delivery, expands two rows, opens a chat from one of them, and returns to Team mode
- **THEN** Delivery shows the same search and the same two rows expanded

#### Scenario: Teams keep separate state
- **WHEN** the human searches Tasks on team A and then opens team B in Team mode
- **THEN** team B's Tasks has no search applied

### Requirement: The Team page location is in the URL
The URL SHALL identify the team, the area, the Strategy or Conversations sub-view, the Insights window, and the selected task, thread, plan, revision, report, or call. Reloading SHALL reopen that location, the browser's Back and Forward SHALL move between locations visited, and a location for an unknown repository or a missing item SHALL open the nearest valid view with a notice.

#### Scenario: Reload keeps the location
- **WHEN** the human reloads while viewing task `t_12` on Tasks of `kawai`
- **THEN** Tasks reopens with `t_12` selected

#### Scenario: Back returns to the previous tab
- **WHEN** the human moves from Tasks to Conversations and presses the browser's Back
- **THEN** Tasks is shown again

#### Scenario: A missing task
- **WHEN** the URL names a task that no longer exists in the team
- **THEN** Tasks opens with no selection and a notice that the task was not found

#### Scenario: An old Mailbox link
- **WHEN** the human opens a saved link to the team's Mailbox tab
- **THEN** Conversations opens on Delivery, and Back leaves the page instead of returning to the old link


#### Scenario: A former tab link is replaced
- **WHEN** a location names a former tab (Messages, Mailbox, Members, Metrics)
- **THEN** it opens the area that replaced it and replaces the URL without adding a history entry

### Requirement: Failed turns are not finished work
The morning summary SHALL count only turns that completed successfully as finished turns. A turn the agent reported as failed, including one marked as an error under a success subtype, SHALL never count.

#### Scenario: Exhausted turn in the summary
- **WHEN** a task-bound session's turn ended with `Prompt is too long`
- **THEN** the morning summary does not count it as a finished turn

### Requirement: The attention queue lists exhausted sessions
The attention queue SHALL list each context-exhaustion item with its cause (the session and terminal reason), its owner, its impact (the dropped message and task, if any), and a next action that opens its source. A dropped message's item opens its Conversations › Delivery row, and otherwise the item opens the chat.

#### Scenario: Item with a dropped message
- **WHEN** an exhaustion dead-lettered the lead's go mail
- **THEN** the item names the session and reason, is owned by the lead, and its action opens that Delivery row expanded

#### Scenario: Item without mail
- **WHEN** a human-created session is flagged during a human-typed turn
- **THEN** the item is under needs you and its action opens the chat

### Requirement: The Members tab sets the team's default approval policy
The Agents area SHALL show the team's default approval policy (not set, manual, or auto) and let the human set it to manual or auto. It SHALL say the default covers spawned members of groups without `approval: manual` and seeds chats the human creates, changing only later chats, and SHALL name groups whose `approval: auto` has no effect. A refused save SHALL show inline; the control SHALL be disabled while disconnected. Every open view of the team SHALL follow a save.

#### Scenario: Setting the default updates the group rows
- **WHEN** the human sets the team default to auto on Agents
- **THEN** every group without `approval: manual` shows auto from the team default, and groups with `approval: manual` keep manual from the group file

#### Scenario: Another open view follows the change
- **WHEN** two browser tabs show the same team's Agents area and one sets the default to auto
- **THEN** the other tab shows auto without reloading

#### Scenario: The control is disabled while disconnected
- **WHEN** Team mode loses its server connection
- **THEN** the default approval control is disabled and the last known value stays shown

#### Scenario: Groups asking for auto are named next to the control
- **WHEN** the team default is not auto and the `devs` and `reviewers` groups set `approval: auto`
- **THEN** the control names `devs` and `reviewers` as asking for auto, and says setting the team default to auto grants it

#### Scenario: The notice clears once the default is auto
- **WHEN** the human sets the team default to auto while groups set `approval: auto`
- **THEN** the control no longer names any group as asking for auto

### Requirement: Members offers Set up team as its only group-file write
The Members tab SHALL present Set up team, as the `team-setup` capability defines it, as its only control that writes group files. It SHALL show the action above the group rows, or in place of an empty list, and SHALL disable it while disconnected. It SHALL never edit, rename, or delete an existing group file.

#### Scenario: The empty state offers setup
- **WHEN** the human opens the Members tab of a team with no group files anywhere
- **THEN** the tab shows Set up team where the group rows would be

#### Scenario: User-level groups show beneath the action
- **WHEN** the team has no project group files and `~/.kawai/groups/` defines `reviewers-sol`
- **THEN** the tab shows Set up team above the `reviewers-sol` row

#### Scenario: Setup is disabled while disconnected
- **WHEN** the Team page loses its server connection while Set up team is shown
- **THEN** the action is disabled

### Requirement: Team mode has its own shell
The Team page SHALL render in its own shell exactly when the URL names a team location, without mounting the session navigator. Its page header SHALL be the one Sessions shows, with the team switcher after the heading; at 768 px and wider the command palette is among its actions, and below 768 px the header follows the compact page header. Switching to Sessions SHALL leave the team route without changing the selected chat. The mode SHALL toggle with ⌘. except while focus is in a text field.

#### Scenario: Areas are grouped by work
- **WHEN** Team mode renders its rail
- **THEN** it shows Today; Work: Plans, Tasks, Conversations; Direction: Strategy; Team: Agents, Insights, Outbound audit

#### Scenario: Team mode hides the session navigator
- **WHEN** the human switches to Team from a chat
- **THEN** the team's last area is shown full width, the session navigator is not shown, the page header shows the team switcher and no New session, and the selected chat is unchanged

#### Scenario: Switching back restores the chat
- **WHEN** the human switches from Team to Sessions
- **THEN** the previously selected chat is shown and the URL no longer names a team location

#### Scenario: The shortcut leaves typing alone
- **WHEN** focus is in a message composer in Team mode and the human presses ⌘.
- **THEN** the mode does not change

#### Scenario: Switching teams keeps the area
- **WHEN** the human is on Tasks of team A and picks team B in the team switcher
- **THEN** Tasks of team B is shown

### Requirement: Sessions and Team share one page header
Both modes SHALL show one page header: the Sessions | Team switch, the context heading, the mode's context control (Sessions: Back to Team when offered; Team: the team switcher), then the mode's actions, the update chip while an update exists, and the connection state. At 768 px and wider the actions SHALL be New session or the command palette, followed by Settings and the Tailscale address when known; narrower, the compact page header applies. The navigator SHALL have no header.

#### Scenario: Both modes show the same header
- **WHEN** at desktop width the human views Sessions, then Team
- **THEN** Sessions' page header shows, in order, the mode switch, the heading, New session, Settings and the connection state, and Team's shows the mode switch, the heading, the team switcher, the command palette, Settings and the connection state

#### Scenario: Back to Team follows the heading
- **WHEN** the human opens a terminal session from Team
- **THEN** Sessions' page header shows Back to Team directly after the heading

#### Scenario: The session navigator has no header
- **WHEN** Sessions is shown at desktop width
- **THEN** the page shows one context heading, one New session control and one Settings control, all inside the page header, and the session navigator starts with its filter row

### Requirement: Phones show the compact page header
Below 768 px both modes SHALL show the page header compact: a whole 48 px tall, with Sessions | Team targets at least 44 px tall, no Settings and no Tailscale address. Its controls SHALL NOT overlap; the heading and team switcher truncate. New session SHALL stay in the terminal pane's header (a terminal or no selection); a selected chat offers none. Team's actions SHALL hold More areas: Strategy, Agents, Insights and Outbound audit, no Sessions; the mode switch returns to Sessions.

#### Scenario: The compact header on a phone
- **WHEN** the viewport is 390 or 360 px wide and the server reports a Tailscale address, in Sessions and in Team
- **THEN** the page header is 48 px tall, its Sessions and Team targets are at least 44 px tall, and it shows no Settings control and no Tailscale address

#### Scenario: Phone Sessions leaves New session to the pane
- **WHEN** Sessions shows the terminal pane on a 390 px wide viewport
- **THEN** the page header has no New session control, and the terminal pane's header offers it

#### Scenario: The More areas menu leaves Sessions to the mode switch
- **WHEN** on a phone the human opens More areas in Team
- **THEN** it lists Strategy, Agents, Insights and Outbound audit and no Sessions entry, and choosing Sessions in the page header's mode switch shows Sessions

#### Scenario: A long team name truncates on a phone
- **WHEN** Team is shown on a 390 or 360 px wide viewport for a team whose name is wider than the header's free space
- **THEN** the team switcher and the heading are cut short, and no two of the header's controls overlap

### Requirement: The mode switch shows where the human is needed
The **Team** side of the switch SHALL show the number of human-required attention items of the last team shown, in both modes. The **Sessions** side SHALL show a marker when a chat that is not a member of that team has a pending approval or question. An item SHALL count on only one side. Both markers SHALL have text for assistive technology.

#### Scenario: A team approval counts on Team only
- **WHEN** a member of the team has a pending approval and no other chat waits on the human
- **THEN** Team shows 1 and Sessions shows no marker

#### Scenario: A solo chat's question marks Sessions
- **WHEN** a chat outside the team asks a question while the human is in Team mode
- **THEN** Sessions shows its marker, named as one chat needing the human

### Requirement: Opening a chat from Team offers a way back
Opening a chat from Team mode SHALL switch to Sessions with a **Back to Team** control that returns to the exact Team location, including its selection. Selecting a chat any other way SHALL remove the control.

#### Scenario: Back to the same task
- **WHEN** the human opens an agent's chat from a task's side sheet on Tasks and then activates **Back to Team**
- **THEN** Tasks is shown with the same task's sheet open

#### Scenario: Navigating elsewhere drops the way back
- **WHEN** after opening a chat from Team the human selects another chat in the navigator
- **THEN** no **Back to Team** control is shown

### Requirement: Today lists what needs the human and acts in place
Team mode SHALL open on Today by default. Today SHALL group human-required attention under Needs you and agent waits under folded Waiting on agents. Expanding an item SHALL reuse its owning control and existing command, or show its source link when no inline control exists. Controls SHALL disable while disconnected and refusals SHALL render inline.

#### Scenario: Today keeps each owning action available
- **WHEN** the corresponding attention items appear on Today
- **THEN** their controls offer approve or deny, answer a question or decision card, accept or request fixes, retry or discard delivery, retry or stop execution, and promote again, using the existing commands

#### Scenario: Today shows the work overview
- **WHEN** Today opens
- **THEN** it shows task flow, plans in flight, live agents, and the last 24 hours alongside the inbox

#### Scenario: Approve from Today
- **WHEN** an agent waits on approval of a command and the human expands the item on Today and chooses **Approve once**
- **THEN** the same approval message the chat's card sends is sent for that request, and the item leaves Needs you

#### Scenario: Answer a decision card from Today
- **WHEN** a plan's decision card is open and the human answers it from Today
- **THEN** the plan's decision is recorded as if answered on the plan, and the plan's blocked changes resume

#### Scenario: A second answer is refused
- **WHEN** an approval was answered in the chat and the human then answers it from a stale Today view
- **THEN** the refusal is shown inline and the item disappears on the next update

#### Scenario: An unknown kind still has a way forward
- **WHEN** the workspace carries an attention kind this client does not know
- **THEN** Today lists it with its raw kind and a link to its source

### Requirement: The task flow strip shows where work piles up
Today and Tasks SHALL show open task counts and oldest stage waits for Planning, Writing, Review, QA, and Accept. Planning through QA SHALL qualify as bottleneck with at least two tasks; the greatest count wins, then oldest wait, then earlier stage. Accept SHALL never be the bottleneck and SHALL count results waiting on the human. Stages SHALL filter Tasks; a plan choice SHALL narrow the strip to that plan.

#### Scenario: Stages map to workflow
- **WHEN** open rows have unstarted, implementing, fixes-requested, in-review, ready-for-qa, or awaiting-acceptance stages
- **THEN** they count under Planning, Writing, Writing, Review, QA, or Accept respectively, and closed rows count nowhere

#### Scenario: Today opens a stage filter
- **WHEN** the human activates a stage on Today
- **THEN** Tasks opens with that stage filter

#### Scenario: Writing is the bottleneck
- **WHEN** three tasks are implementing, the oldest for six hours, and one is in review
- **THEN** the strip names Writing as the bottleneck with three tasks and an oldest wait of six hours

#### Scenario: Acceptance waits are the human's, not a bottleneck
- **WHEN** four results await acceptance, two of them on the human, and no other stage has two tasks
- **THEN** no bottleneck is named and Accept shows two waiting on the human

#### Scenario: A stage filters the board
- **WHEN** the human activates Review on the Tasks strip
- **THEN** the board shows only tasks in review and Review is marked pressed

### Requirement: Task rows report time in stage and rework rounds
Each task row SHALL carry the time it entered its current stage and the number of its results whose single newest review-or-QA findings record has verdict `fail`, ordered by creation time then rowid (rework rounds). Neither SHALL be stored; both SHALL be projected when the workspace is read.

#### Scenario: Re-review that passes does not count
- **WHEN** a result's first findings failed and a later review of the same result passed
- **THEN** that result does not add to the task's rework rounds

#### Scenario: Unchanged stage keeps its oldest wait
- **WHEN** a task receives a comment or another event that leaves its projected stage unchanged
- **THEN** its time in stage still starts at the last transition into that stage

#### Scenario: Two failed results and a passing one
- **WHEN** a task has three results whose newest findings are fail, fail, and pass
- **THEN** its rework rounds are 2

### Requirement: A task stuck in rework needs the human
Kawai SHALL raise human-required Stuck in rework for open implementing, fixes-requested, or review tasks at the team threshold, unless acknowledged. Let it continue SHALL record the current rounds under a command id and suppress the item until rounds exceed the highest acknowledgement. The strip SHALL mark only tasks with a raised item as stuck; other rework SHALL remain neutral. Closed tasks and tasks awaiting acceptance or QA SHALL have no stuck item.

#### Scenario: Stuck actions address the task
- **WHEN** a stuck item is expanded
- **THEN** it names the task and offers Make the call (message its thread), Take over in chat, and Let it continue

#### Scenario: Acknowledgement commands retain their response
- **WHEN** the human replays an acknowledgement after a later acknowledgement
- **THEN** the original response is returned; conflicting payloads, stale rounds, and tasks outside the addressed team are refused

#### Scenario: Third send-back raises the item
- **WHEN** the threshold is 3 and review sends a task back for the third time
- **THEN** Needs you lists the task as stuck in rework and the strip marks it stuck

#### Scenario: Normal rework stays quiet
- **WHEN** review sends a task back for the second time and the threshold is 3
- **THEN** no attention item is raised and the strip shows the task in rework without alarm

#### Scenario: Letting it continue until the next round
- **WHEN** the human chooses **Let it continue** on a task stuck at 3 rounds, and review later fails its next result
- **THEN** the item is hidden until that fourth failing round, and is listed again after it

#### Scenario: Convergence clears the item
- **WHEN** a stuck task's newest result passes review and awaits acceptance
- **THEN** the stuck item is no longer listed

#### Scenario: Only the human acknowledges rework
- **WHEN** an agent attempts either rework command
- **THEN** the command is refused without changing the threshold or acknowledgement

#### Scenario: Rework acknowledgement survives a lower count
- **WHEN** a task was acknowledged at 3 rounds and a passing re-review reduces it to 2 while the threshold is 2
- **THEN** no stuck item is raised until its rounds exceed 3

### Requirement: The rework threshold is a team setting
The team SHALL have a rework threshold from 2 to 10, defaulting to 3, set only by the human from Agents or from the task flow strip. A value outside the range SHALL be refused inline, the control SHALL be disabled while disconnected, and every open view of the team SHALL follow a change without reloading.

#### Scenario: Raising the threshold
- **WHEN** a task is stuck at 3 rounds and the human sets the threshold to 4
- **THEN** the task is no longer listed as stuck, and the strip shows it in rework

#### Scenario: Out of range
- **WHEN** the human tries to set the threshold to 1
- **THEN** the change is refused inline and the threshold is unchanged

### Requirement: Conversations holds threads and delivery operations
Conversations SHALL compose Threads (mail grouped by thread, with existing search, compose, reply, and textual delivery state) and Delivery (all unsettled messages and their waiting reasons). Unsettled messages in Threads SHALL offer applicable Delivery actions using the same commands. Delivery issues SHALL filter threads holding held, dead-lettered, or uncertain messages.

#### Scenario: Delivery retains all operations and routing
- **WHEN** Delivery opens
- **THEN** it offers applicable Cancel, Retry, Discard, Hand off, and Reload routing rules actions; Held for review, Dead letters, and Parked lead and start expanded, other sections start collapsed with counts, and routing has its own collapsible section

#### Scenario: Retry from the thread
- **WHEN** a message in a thread is held as an uncertain delivery and the human chooses Retry on it
- **THEN** the same retry the Delivery view offers is sent, and the message is marked as a possible duplicate

#### Scenario: Delivery issues filter
- **WHEN** the human turns on **Delivery issues** while one of six threads holds a dead letter
- **THEN** only that thread is listed

#### Scenario: Delivery sections lead with actions
- **WHEN** Delivery opens with one held message, two queued, and three scheduled
- **THEN** Held for review is first and expanded, Queued and Scheduled are collapsed showing 2 and 3, and the held row's Retry and Discard are available

### Requirement: The strategy status is shown in the rail and on Strategy
The rail's Strategy entry SHALL show a marker while a revision is in review. Strategy SHALL show the revision in review as a banner with its proposer, the sections it changes, its impact on plans, **Review changes**, and **Approve**; with no revision in review it SHALL show the approved revision, or that none is approved, or the capture affordance when there is no strategy.

#### Scenario: A revision awaits review
- **WHEN** revision 2 is approved and revision 3 is in review while the human is on Tasks
- **THEN** the rail's Strategy entry shows its review marker, and Strategy shows the banner for revision 3

#### Scenario: No strategy
- **WHEN** the team has no strategy record
- **THEN** the rail shows no review marker and Strategy offers capture

### Requirement: Team navigation preserves the application viewport

Team navigation and task or plan controls SHALL keep the application shell anchored to the viewport, with no document scrolling that clips its top or leaves a blank strip below it. Long navigator and chat content, including visually hidden accessibility labels, SHALL remain within their owning scroll areas.

#### Scenario: Answer a plan question from attention
- **GIVEN** the navigator contains enough worktree rows to scroll and a plan decision card is below the visible plan content
- **WHEN** the human activates **Answer the question** in the attention queue
- **THEN** the plan opens with the requested card revealed and focused
- **AND** the document stays at its origin and the application shell continues to fill the viewport
- **AND** the navigator keeps its scroll position

#### Scenario: Open a stopped change from attention
- **GIVEN** the navigator is scrolled and the requested stopped change is below the visible plan content
- **WHEN** the human activates the attention item's **Retry or stop execution** action
- **THEN** the requested change is revealed and focused inside the plan content
- **AND** the document and application shell keep their viewport positions

#### Scenario: Use controls inside a selected record
- **GIVEN** a task or plan detail is open with long content
- **WHEN** the human opens and cancels an inline action form, including a plan's **Answer** or **Retry** confirmation
- **THEN** the document stays at its origin and the application shell continues to fill the viewport
- **AND** the form and its controls remain reachable through the detail's own scroll area

### Requirement: Plan reveals scroll only the owning content pane

Revealing a plan decision card or change SHALL scroll only that plan's content pane and focus the requested target without additional ancestor scrolling. A target that fits SHALL be fully visible; a taller target SHALL expose its beginning and remain scrollable. A missing target SHALL retain the existing fallback to the plan title and consume the request once.

#### Scenario: Reveal a card that fits
- **WHEN** an attention link opens a decision card shorter than the available plan content height
- **THEN** the full card is visible within the plan content and owns keyboard focus
- **AND** the document, application shell, navigator, and attention list keep their scroll positions

#### Scenario: Reveal a target taller than the pane
- **WHEN** an attention link opens a change or card taller than the available plan content height
- **THEN** the target's beginning is visible and the target owns keyboard focus
- **AND** the human can scroll the plan content to reach the rest without shifting the application shell

#### Scenario: A reveal target no longer exists
- **WHEN** an attention link names a change or decision card absent from the loaded plan
- **THEN** the detail falls back to its title without a navigation error
- **AND** a later plan update does not replay the consumed reveal or unexpectedly move focus or scroll

### Requirement: Hidden labels retain accessibility without document overflow

Accessibility labels in the application surrounding the Team page SHALL remain available to assistive technology while visually hidden. Their positions SHALL NOT extend the document's scrollable height beyond the application viewport when their owning navigator or chat content is long or scrolled.

#### Scenario: Long navigator retains state labels
- **WHEN** a long navigator with dirty, detached, or stale worktree state labels is scrolled and the Team page is opened
- **THEN** those state labels remain available to assistive technology and visually hidden
- **AND** they do not add document-level scrollable space

#### Scenario: Return from a long chat transcript
- **GIVEN** a long chat transcript contains hidden full timestamps, repeated-author labels, and copy-feedback status regions
- **WHEN** the human scrolls the transcript and opens the Team page
- **THEN** the application stays anchored to and fills the viewport
- **AND** the hidden transcript metadata remains available when returning to the chat without creating document-level scrollable space

### Requirement: Tasks search finds a task by its id
The Tasks search SHALL also match task ids, trimmed and case-insensitive. An id query is `task-` then hex digits and dashes with at least one hex digit, or bare hex digits and dashes with at least 8 hex digits; dashes never count. It matches every task whose id begins with it, `task-` optional. Id matching SHALL add to the title and direction match, never replace it. A task found by its id SHALL be listed past the active filters, and its row SHALL say so only when those filters would exclude it.

#### Scenario: A short id finds its task
- **WHEN** the human searches `task-b557e64f` and the team has task `task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b`
- **THEN** that task is listed with the id match marked, and every other listed task either has an id beginning with `task-b557e64f`, contains the text in its title or direction, or is an ancestor kept so a matching subtask stays under its parent

#### Scenario: Full id, bare UUID, and case
- **WHEN** the human searches ` B557E64F-1C2D-4E5F-8A9B-0C1D2E3F4A5B ` (spaces included)
- **THEN** task `task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b` is listed

#### Scenario: A short hex word stays a text search
- **WHEN** the human searches `cafe` and some task's id begins with `task-cafe`
- **THEN** every listed task either contains `cafe` in its title or direction or is an ancestor kept so a matching subtask stays under its parent, and no id match is marked

#### Scenario: A closed task is found by its id
- **WHEN** the human searches the id of a done task and no filter is active
- **THEN** that task is listed with no filter notice

#### Scenario: An id match passes the filters
- **WHEN** the awaiting-human filter is active and the human searches the id of a task that does not await the human
- **THEN** that task is listed and its row says the active filters would hide it, while title and direction matches still respect the filter

#### Scenario: A subtask found by its id
- **WHEN** the human searches a subtask's id and its parent is listed
- **THEN** the subtask is shown under its parent

### Requirement: Enter opens the task a search names by id
Pressing Enter in the Tasks search box SHALL open the detail of the one task the text id-matches, and record it in the URL as selecting a row does. When the text id-matches no task or more than one, Enter SHALL leave the list and selection unchanged.

#### Scenario: Enter on a unique id match
- **WHEN** the human types a task's short id in the search box and presses Enter
- **THEN** that task's detail opens and the URL names the task

#### Scenario: Enter on an ambiguous prefix
- **WHEN** the human searches `task-ab` and two task ids begin with it, then presses Enter
- **THEN** both tasks stay listed and no detail opens

### Requirement: Task rows and detail show the task id
Each task row SHALL show the short id: `task-` and the first 8 hex digits of the UUID. The task detail SHALL show the full id with a Copy control that puts the full id on the clipboard.

#### Scenario: Row shows the short id
- **WHEN** the Tasks list shows task `task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b`
- **THEN** its row shows `task-b557e64f`

#### Scenario: Copy the full id
- **WHEN** the human opens that task's detail and presses Copy
- **THEN** the clipboard holds `task-b557e64f-1c2d-4e5f-8a9b-0c1d2e3f4a5b`

### Requirement: The attention queue lists pending publication handoffs
The attention queue SHALL hold one item per pending publication handoff, linked to the handoff in its task. An open handoff SHALL be owned by the task's live agent owner as an agent-owned wait, else by the human as human-required, with **Publish prepared revision** as its next action. A stale handoff SHALL be owned by its requester when live, else its group, with **Re-prepare or withdraw**.

#### Scenario: A Kawai task's handoff needs the human
- **WHEN** an agent records an open handoff for a task Kawai created
- **THEN** the queue lists a human-required item naming the task, the base revision, and the requester, with **Publish prepared revision** and a link to the handoff

#### Scenario: A live owner's handoff is an agent wait
- **WHEN** an open handoff is recorded for a task whose owner is a live agent session
- **THEN** the item is an agent-owned wait owned by that session, and the human can still publish the handoff from the task

#### Scenario: An archived owner hands the handoff to the human
- **WHEN** the task's agent owner is archived while its handoff is open
- **THEN** the item is human-required

#### Scenario: A stale handoff goes back to its requester
- **WHEN** the human publishes another revision while the handoff is open
- **THEN** the item is owned by the requester (or its group when the requester is gone) with **Re-prepare or withdraw**, and names the newer revision

#### Scenario: A disposition clears the item
- **WHEN** the handoff is declined, withdrawn, superseded, or its task is closed
- **THEN** its item leaves the queue, and a superseding handoff raises its own item

#### Scenario: Answering a card leaves the item
- **WHEN** the human answers a decision card about the same correction while its handoff is open
- **THEN** the card's item leaves the queue and the handoff's item stays

### Requirement: A published handoff stays visible until its holder acknowledges
After a handoff is published, the queue SHALL hold one follow-up item until the task's current claimed holder acknowledges that revision or a later one, or the task closes, whatever its notices' states. It SHALL wait for the holder once the revision was delivered to it, else send an uncertain notice to the Mailbox's Retry or Discard and a failed one to **Retry notification**; it SHALL name no session running the task when none holds it.

#### Scenario: Notice failure needs the human
- **WHEN** the revision 2 notice from a published handoff is dead-lettered and no other task mail has delivered revision 2 to the holder
- **THEN** the follow-up item is human-required with **Retry notification** and a link to the revision's publication detail

#### Scenario: Delivery after a failed notice waits for the holder
- **WHEN** the revision 2 notice was dead-lettered, later task mail carrying revision 2 is delivered to the same holder, and it has not acknowledged revision 2
- **THEN** the follow-up item is an agent-owned wait owned by the holder, naming delivered revision 2, and offers no **Retry notification**

#### Scenario: Waiting for the holder's acknowledgement
- **WHEN** the notice was delivered and the holder has not acknowledged revision 2
- **THEN** the follow-up item is an agent-owned wait owned by the holder, naming delivered revision 2 and acknowledged revision 1

#### Scenario: Acknowledgement clears the follow-up
- **WHEN** the holder acknowledges revision 2
- **THEN** the follow-up item leaves the queue

#### Scenario: Acknowledgement after a failed notice
- **WHEN** the revision 2 notice failed and the holder then acknowledges revision 2 after reading the task another way
- **THEN** the follow-up item leaves the queue, and no **Retry notification** item remains

#### Scenario: Acknowledgement without any delivery needs no notice
- **WHEN** a handoff is published as revision 2 without notify, and the holder reads the task and acknowledges revision 2 although no task mail carrying it was delivered
- **THEN** the follow-up item leaves the queue, and no **Notify** or **Retry notification** is offered

#### Scenario: An uncertain notice goes to the Mailbox
- **WHEN** the revision 2 notice from a published handoff is held as an uncertain delivery and revision 2 has not been delivered to the holder another way
- **THEN** the follow-up item is human-required with Resolve in the Mailbox (Retry or Discard) linked to that message, and offers neither **Notify** nor **Retry notification**

#### Scenario: Closing the task ends the follow-up
- **WHEN** the task of a published handoff closes before its holder acknowledges
- **THEN** the follow-up item leaves the queue, and no Hand off the task item is raised

#### Scenario: No session holds the task
- **WHEN** a handoff is published for a task with no live claimed assignment
- **THEN** the follow-up item names no session running the task; it is owned by Kawai with Wait for Kawai when a running execution owns the task, else it is human-required with Hand off the task

#### Scenario: Plain publication of a handoff
- **WHEN** a handoff whose notify choice is unset is published while a holder is live
- **THEN** the follow-up item is human-required with **Notify**, until the holder acknowledges

### Requirement: The Sessions-mode marker subscribes to attention only
While Sessions mode is shown, the client SHALL keep the Team count current through an attention-only subscription to the last team shown. The server SHALL answer and push only that team's attention items, with pushes only on change. Counts, assistive text, and toasts SHALL behave as with the full snapshot. Returning to Team SHALL wait for the current full open reply before showing or resolving task rows.

#### Scenario: Sessions mode receives attention only
- **WHEN** Sessions mode is shown and the last team shown has 875 task rows and 5 attention items
- **THEN** the connection receives those 5 attention items and no task rows, members, summary, or directory for that team

#### Scenario: A change outside attention sends nothing
- **WHEN** a task row of that team changes stage while Sessions mode is shown and the team's attention items stay the same
- **THEN** no message for that team is sent to the connection

#### Scenario: A new approval updates the count live
- **WHEN** a member of that team raises a pending approval while Sessions mode is shown
- **THEN** the Team count rises by one without a manual reload

#### Scenario: Reconnect reconciles without duplicate toasts
- **WHEN** the connection drops and reconnects while Sessions mode is shown and an approval toast was already shown
- **THEN** the Team count matches the server's attention items and that approval's toast is not shown again

#### Scenario: Entering Team mode loads the full snapshot
- **WHEN** the human switches from Sessions to Team mode on that team
- **THEN** Team mode receives the team's full workspace snapshot before it renders task rows

#### Scenario: A pending replacement open retires the old subscription
- **WHEN** a new open for the same connection and team path is awaiting resolution and the team publishes a change
- **THEN** the connection receives no push for its old subscription, and the surviving open receives its own scope's reply

#### Scenario: Cached rows wait for the returning full snapshot
- **WHEN** the human returns from Sessions to Team and the current full open is pending while an already-sent earlier snapshot arrives for the same team and projection
- **THEN** Team waits for the current full open reply before showing task rows or requesting session rows from them

### Requirement: Full opens correlate their direct snapshots
Each foreground full open SHALL use a fresh `requestId`. The server SHALL echo a supplied ID only in that open's direct full snapshot. The client SHALL settle the pending open with a direct snapshot for the same team carrying the matching ID and compatible `closedRows`. A direct full snapshot omitting both fields SHALL remain supported as closed-inclusive, with closed tasks filtered out outside Tasks.

#### Scenario: Only the direct full snapshot carries the request ID
- **WHEN** a client sends a tagged full open, then reopens with a different ID but the same projection
- **THEN** each surviving open's direct snapshot echoes its own ID, and diff keys, attention messages, and pushes are independent of those IDs

#### Scenario: The pending full open waits for its own reply
- **WHEN** a previous tagged snapshot, a full snapshot with `closedRows` but no request ID, a snapshot with the wrong projection, a push, or an attention message arrives before the matching direct reply
- **THEN** the workspace rows and session-row lookups remain gated until the matching direct reply arrives

#### Scenario: A legacy full snapshot still opens Team
- **WHEN** an older server answers a full open with a direct full snapshot that omits both `requestId` and `closedRows`
- **THEN** the client uses its closed-inclusive rows and excludes closed tasks outside Tasks

### Requirement: Closed task rows are sent only to a view that lists them
A team workspace snapshot and its pushes SHALL omit done and cancelled task rows unless requested. Tasks SHALL request them and retain its filters, search and explicit task ID lookup. A filter that needs task-row data SHALL wait for the matching projection. Outside Tasks the palette SHALL list open tasks only, including while a replacement snapshot is pending.

#### Scenario: Today receives open rows only
- **WHEN** Today opens on a team with 796 done or cancelled tasks and 79 other tasks
- **THEN** the workspace snapshot carries exactly the 79 rows that are neither done nor cancelled

#### Scenario: The Tasks area keeps closed-task filters exact
- **WHEN** the Tasks area is open with the Status filter set to done and a group filter set to group G
- **THEN** exactly the done tasks of group G are listed

#### Scenario: The Tasks area still finds closed tasks by search
- **WHEN** the human searches the Tasks area for the title of a cancelled task
- **THEN** that task is listed

#### Scenario: A task that closes leaves the default snapshot
- **WHEN** a task becomes done while Today is open
- **THEN** the next change push no longer carries that task's row

#### Scenario: The palette outside Tasks lists open tasks
- **WHEN** the human opens the command palette from Today and types the title of a done task
- **THEN** no Task entry for it is listed, and an open task with a matching title is

#### Scenario: Row-dependent filters wait for the matching snapshot
- **WHEN** Tasks is waiting for a closed-inclusive projection and a filter requires data from that projection
- **THEN** Tasks shows loading without unverified matches, while explicit task ID lookup remains available

#### Scenario: A stale Tasks snapshot cannot add a closed palette result
- **WHEN** the human leaves Tasks and opens the palette before the replacement snapshot arrives
- **THEN** the palette shows no closed task, even if the retained snapshot included it

### Requirement: The workspace directory names only sessions the snapshot names
The directory in a team workspace snapshot SHALL hold an entry only for a session id that the snapshot's task rows, attention items, or members name. It SHALL hold one for every such session the team's directory knows.

#### Scenario: A large team history stays out of the snapshot
- **WHEN** the team's directory knows 1,071 sessions and the snapshot's rows, items, and members name 4 of them
- **THEN** the snapshot's directory has exactly those 4 entries

#### Scenario: A killed accountable session keeps its name
- **WHEN** an open task's accountable session was killed and the team's directory knows its name
- **THEN** the snapshot's directory carries that session's entry and the task row shows its name

#### Scenario: Summary links and role IDs stay out of the directory
- **WHEN** a directory entry's ID appears only in the morning summary or matches only a group ID
- **THEN** the projected directory omits that entry

### Requirement: Team views request rows only for sessions they name
Team Today and Agents SHALL initially request only unloaded session IDs named by the task rows, attention items, and members they show. Directory entries, summary-only links, and group IDs SHALL add no eager requests. Summary links SHALL keep their existing user-initiated open behavior.

#### Scenario: Today does not fetch the archive
- **WHEN** Today opens on a team whose snapshot names 4 sessions that are not loaded and whose directory lists more sessions
- **THEN** the client requests rows for at most those 4 sessions

#### Scenario: Opening Team does not page through archived chats
- **WHEN** the Team page opens on Today for a team with 1,061 archived chats
- **THEN** the client sends no session-row request for an archived chat that no shown row, item, or member names

#### Scenario: Summary-only links load on demand
- **WHEN** Today shows a summary link to a session named only by that summary, and a group ID is also present in the workspace payload
- **THEN** neither adds an initial session-row request, and selecting the summary link still opens the named session

### Requirement: Today reminds the owner of plans awaiting promotion
While the shown team has open plans whose displayed state is Awaiting promotion, Today SHALL list each by title under **Awaiting promotion** with a **Promote** button that opens the plan in the Plans area and focuses its first enabled Promote control, falling back to the plan's title when none is enabled. A plan SHALL leave the list once its displayed state is anything else. The list SHALL be absent while no plan awaits promotion and SHALL raise no attention item or toast.

#### Scenario: A plan awaiting promotion is listed
- **WHEN** an integration plan's last change has landed and its work is unpromoted, and the human opens Today
- **THEN** Today lists the plan by title under Awaiting promotion with a Promote button

#### Scenario: Promote opens the plan's Promote control
- **WHEN** the human activates Promote on a listed plan while connected, no promotion request waits, and a branch of the plan has landed work to promote with no promotion of it running
- **THEN** the Plans area shows that plan and its first enabled Promote control has focus

#### Scenario: Promote during a running promotion focuses the plan title
- **WHEN** the human activates Promote on a listed plan whose only branch owing promotion has a promotion running
- **THEN** the Plans area shows that plan with focus on its title, not on a disabled control

#### Scenario: Promote while disconnected focuses the plan title
- **WHEN** the human activates Promote on a listed plan while disconnected
- **THEN** the Plans area shows that plan with focus on its title, not on a disabled control

#### Scenario: Promote for a plan never opened focuses its title while loading
- **WHEN** the human activates Promote on a listed plan whose detail was never loaded, while disconnected
- **THEN** the Plans area shows the plan's title from the list, focused, above the loading line, and once the detail loads focus moves to its first enabled Promote control, if any

#### Scenario: A promoted plan leaves the list
- **WHEN** a promotion merges and no branch of the plan holds landed work that is not promoted
- **THEN** the plan is no longer listed under Awaiting promotion

#### Scenario: A partial promotion keeps the reminder
- **WHEN** a promotion of one of the plan's branches merges while another branch still holds landed work that is not promoted
- **THEN** the plan stays listed under Awaiting promotion

#### Scenario: A cancelled promotion keeps the reminder
- **WHEN** the plan's promotion is cancelled before it merges
- **THEN** the plan stays listed under Awaiting promotion

#### Scenario: A closed plan leaves the list
- **WHEN** the owner completes the plan with a reason, or cancels it
- **THEN** the plan is no longer listed

#### Scenario: Another team's plans are not listed
- **WHEN** the human switches Today to another team
- **THEN** only that team's plans awaiting promotion are listed, and the section is absent when it has none

#### Scenario: The reminder raises no attention item
- **WHEN** a plan starts awaiting promotion
- **THEN** no Needs you item, toast or rail count is added for it
