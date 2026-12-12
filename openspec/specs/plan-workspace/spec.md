# plan-workspace Specification

## Purpose

Give the human a repository-level workspace for designing plans and understanding their execution through dependencies, OpenSpec work breakdowns, supporting documents, and existing planning and coordination chats.

## Requirements

### Requirement: Plans have a dependency-oriented workspace
The repository's Plans tab SHALL offer plan selection, an expandable work breakdown, a dependency map, a document reader, and an optional conversation panel. Dependencies SHALL determine sequence; independent changes SHALL be visibly parallel. Position and size SHALL NOT imply dates, estimates, or duration.

#### Scenario: Parallel branches converge
- **WHEN** changes A and B have no prerequisites and C depends on both
- **THEN** A and B appear as parallel work preceding C, with both dependency edges shown

#### Scenario: Repository without a plan
- **WHEN** Plans opens for a repository with no plan records
- **THEN** it shows an empty state without inventing a plan, and the conversation panel sends unscoped messages

### Requirement: The displayed plan version is explicit
The workspace SHALL identify the displayed approved revision, proposed revision, or draft and separately identify any selected execution and its pinned revision. Switching the displayed version SHALL NOT modify running work. Changes outside the displayed version SHALL remain discoverable separately when linked execution work exists.

#### Scenario: Planning during execution
- **WHEN** a plan displays one version while an execution runs on a pinned revision
- **THEN** the displayed version and execution selectors are shown separately, switching selectors requests the chosen view without mutating execution, and changes outside the displayed version appear separately

### Requirement: OpenSpec checklists expand beneath changes
Expanding a change SHALL show headings and task checkboxes from its canonical tasks artifact, preserving order and checked state. Checklists SHALL be read-only in this view. Missing, unsupported, or unreadable artifacts SHALL have explicit states rather than fabricated items or zero completion.

#### Scenario: Expand work breakdown
- **WHEN** tasks.md contains two sections with checked and unchecked task items
- **THEN** expanding the change shows those sections and items in source order with their checked states

#### Scenario: External update
- **WHEN** the canonical tasks artifact changes externally
- **THEN** the workspace re-projects and pushes the refreshed checklist without a page reload

### Requirement: Checklist completion and execution outcomes stay distinct
The workspace SHALL label task-checkbox counts separately from authoritative execution outcomes and stages. Checkbox completion, agent idleness, and turn completion SHALL NOT establish review success, landing, or plan completion. Plan summaries SHALL use execution outcome counts rather than a fabricated overall completion percentage.

#### Scenario: All boxes checked before review
- **WHEN** a change has 12 of 12 task boxes checked and its execution is in review
- **THEN** it shows both facts and does not label the change landed

### Requirement: Assignments are shown at change level
Each change SHALL show its linked work's actual assignment holders and requested groups, stages, and waiting causes. An unclaimed assignment SHALL show its group without claiming an agent owns it. Multiple holders SHALL remain distinguishable. Checklist items SHALL NOT have individual assignments in this version.

#### Scenario: Group assignment awaits staffing
- **WHEN** a change's instruction targets Developers and has no claimant
- **THEN** the change shows Developers, an unclaimed state, and the available waiting reason with no invented agent

#### Scenario: Review handoff
- **WHEN** the outstanding assignment passes from an implementer to a reviewer
- **THEN** the current holder shows the reviewer and previous participation remains inspectable without appearing as current ownership

### Requirement: Agent health is compact and explainable
Assigned agents SHALL have an accessible green, yellow, red, or unknown indicator summarizing known context pressure and profile quota. Inspection SHALL distinguish the two readings and expose context percentage, threshold approximation, quota source, measurement times, and reset times. Unknown or expired readings SHALL NOT imply available capacity.

#### Scenario: Shared quota constraint
- **WHEN** two assigned agents share a provider reporting a current limited status
- **THEN** both read the shared quota report and derive a red indicator

#### Scenario: Incomplete telemetry
- **WHEN** an agent has a fresh low context reading and no applicable quota reading
- **THEN** inspection identifies quota as unknown and the combined indicator does not claim all capacity is healthy

#### Scenario: Stale measurements
- **WHEN** a reading exceeds the workspace's documented freshness interval or its quota reset has passed without a replacement
- **THEN** it yields an unknown indicator with its measurement timestamp and cannot establish a green indicator

### Requirement: Health observation does not start workers
Opening the workspace or inspecting assigned-agent health SHALL read already available telemetry without attaching to worker chats, starting or restoring their agents, sending prompts, or initiating new provider polling. Opening the selected Architect or Lead conversation SHALL retain ordinary chat attachment behavior.

#### Scenario: Worker has no running process
- **WHEN** Plans opens with a bound worker that has no running process or telemetry
- **THEN** its process is not started and missing telemetry is reported as unknown rather than zero

### Requirement: Plan documents render with provenance
The reader SHALL render a selected change's available OpenSpec artifacts and associated supporting Markdown and image documents. It SHALL show the source worktree/path, current-file identity, and whether it matches a selected execution's artifact pin when known. Missing or changed files SHALL NOT be presented as exact historical execution inputs.

#### Scenario: Design changed since execution began
- **WHEN** the current design file differs from the selected execution's recorded artifact identity
- **THEN** the reader labels it as current content differing from that execution's input

#### Scenario: Canonical worktree lacks an artifact
- **WHEN** a change's canonical worktree exists but lacks design.md
- **THEN** the reader shows the missing state rather than silently substituting the main checkout's copy

### Requirement: Supporting document associations are durable
The human SHALL be able to add and remove labelled document references at plan or change scope. Supported local references SHALL identify a repository worktree and relative path; external references SHALL be explicit links. Associations SHALL survive restart and SHALL NOT modify source files or plan approval. Broken references SHALL remain visible as broken until removed.

#### Scenario: Attach architecture and mockup
- **WHEN** the human associates a local document reference at plan or change scope
- **THEN** the reference is sent at its scope and survives a database restart

### Requirement: Document reading respects repository boundaries
Document and asset reads SHALL be scoped to the selected repository's known worktrees and supported file types with bounded size. Traversal and symlink escapes SHALL be refused. Raw HTML and executable mockups SHALL NOT run; external references SHALL open as links rather than being fetched or embedded by the server.

#### Scenario: Relative image in Markdown
- **WHEN** a supported Markdown document references a supported image within the same permitted worktree
- **THEN** the image renders through the same scoped reader and relative document links navigate within it

#### Scenario: Reference escapes the worktree
- **WHEN** a document or image reference resolves outside its permitted worktree through traversal or a symlink
- **THEN** the read is refused without exposing the target file

### Requirement: Architect and Lead reuse distinct repository chat sessions
Each repository SHALL hold durable bindings for Architect and Team Lead to two distinct same-team chat sessions shared across plans. The human SHALL choose the existing coordination chat for Lead and SHALL be able to select or create an ordinary chat for an empty role. Binding or opening Plans SHALL NOT automatically create or replace a session or grant tools or rights.

#### Scenario: Reuse the coordination session
- **WHEN** the human binds an existing same-team chat to a repository role
- **THEN** the binding is persisted for the team and pushed to every subscribed plan of that team

#### Scenario: Separate Architect
- **WHEN** the Lead chat is already bound and the human selects it for Architect
- **THEN** the duplicate binding is refused and the existing bindings remain intact

#### Scenario: Binding is unavailable
- **WHEN** a bound chat is archived or becomes unavailable
- **THEN** the workspace reports its archived or unavailable state and surfaces that availability in the panel

### Requirement: The conversation panel preserves ordinary chat behavior
The panel SHALL switch between Architect and Lead conversations and open the same conversation full-screen. Streaming, questions, tool approvals, interruption, drafts, background work, slash commands, and archive/restore SHALL keep their existing behavior. Switching role SHALL preserve the map and document selection and SHALL NOT stop either session's work.

#### Scenario: Lead awaits an answer
- **WHEN** the bound Lead has a pending tool approval and the human opens its panel
- **THEN** the existing approval renders in the embedded host and answering settles it through the surface

### Requirement: Workspace messages explicitly carry plan context
Each ordinary message sent from a selected plan's workspace SHALL carry a visible attachment naming the repository, plan, and exact displayed revision/hash or draft/hash; optional change and document references refine it. The server SHALL validate these references, record the accepted context, and deliver it with the user's text. Ordinary chat messages outside the workspace SHALL remain usable without attachments.

#### Scenario: Shared Lead receives plan-specific messages
- **WHEN** the human sends messages attached to distinct plan contexts to the same session
- **THEN** each message carries its own explicit context and recorded attachments are preserved on transcript replay and restart

#### Scenario: Context changed before sending
- **WHEN** a referenced plan version or draft changes after the composer captured its hash
- **THEN** sending is refused with an explanation, the text and attachment remain, and the human can explicitly replace the attachment

#### Scenario: Cross-repository reference
- **WHEN** a workspace message targets a plan belonging to another repository
- **THEN** validation refuses it and a refused send opens no turn, emits no event, and enqueues no prompt

### Requirement: Navigation cannot silently retarget a message
A nonempty composer SHALL retain its captured plan context when the user changes plan, version, role, or selected work. A differing visible selection SHALL be explained before send and offer explicit context replacement. Local conversation-reset commands SHALL retain their ordinary semantics and SHALL NOT become contextual agent prompts.

#### Scenario: Switch plans while drafting
- **WHEN** the human drafts a message attached to one plan version and navigates to another displayed version
- **THEN** the draft keeps its captured attachment with a visible mismatch and is not silently retargeted unless explicitly replaced

#### Scenario: Reset bound conversation
- **WHEN** a successful local new-chat command replaces a bound session
- **THEN** ordinary creation/archive semantics apply and the repository role follows the successfully created replacement without changing the other role
