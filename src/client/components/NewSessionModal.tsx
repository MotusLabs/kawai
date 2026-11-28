// New-session dialog: project/worktree/branch selection, agent and chat
// profile choice, and per-session approval policy. A chat for a project
// whose team is offered setup and has no group to choose, user-level groups
// included, shows the missing-groups notice.
import { useClaudeProfiles } from './chat/useClaudeProfiles'
import ProviderSetupSection, { profileOptionLabel, warningsBesideSources } from './providerSetup/ProviderSetupSection'
import { capWarning, useTeamGroups } from './chat/useTeamGroups'
import MissingGroupsNotice from './chat/MissingGroupsNotice'
import { useEffect, useRef, useState } from 'react'
import { type ClaudeProfileMetadata } from '@shared/chat'
import { type CommandPreset, getFullCommand, useSettingsStore } from '../stores/settingsStore'
import { DirectoryBrowser } from './DirectoryBrowser'
import AgentIcon from './AgentIcon'
import { shortRevision } from '@shared/workspace'
import { autoStartAgentFromToken, resolveAgentToken } from '@shared/agentToken'
import { getPathLeaf } from '../utils/sessionLabel'
import { restoreTerminalFocus } from '../utils/terminalFocus'
import type { AutoStartAgent, ChatApprovalPolicy, HostStatus } from '@shared/types'

/** A discovered local worktree offered by the picker. */
export interface NewSessionWorktreeOption {
  worktreeId: string
  repositoryName: string
  path: string
  branch?: string
  detached: boolean
  headRevision: string
}

function worktreeOptionLabel(worktree: NewSessionWorktreeOption): string {
  const revision = worktree.detached || !worktree.branch
    ? `@${shortRevision(worktree.headRevision)}`
    : worktree.branch
  const leaf = getPathLeaf(worktree.path)
  return `${worktree.repositoryName} · ${revision}${leaf ? ` (${leaf})` : ''}`
}

/**
 * The command Custom mode starts from, so an untouched Custom choice opens a
 * shell: an empty command would make the server start `claude` instead
 * (new-session-dialog-defaults D1).
 */
const DEFAULT_CUSTOM_COMMAND = '/bin/bash'

/** Values of the first-prompt ("Start with") selector. */
type StartWithValue = AutoStartAgent | 'none'

/**
 * The session kind a fresh open preselects. A change-section launch exists to
 * offer the terminal-only first-prompt ("Start with") selector, so that entry
 * point keeps Terminal; every other open defaults to chat. Recalculated
 * on every open rather than remembered, so the previous open's choice never
 * leaks into the next one.
 */
function defaultKind(initialAutoStartChange?: string): 'terminal' | 'chat' {
  return initialAutoStartChange ? 'terminal' : 'chat'
}

/**
 * The first-prompt selector's default: the selected preset's declared agent
 * type (an explicit user declaration; `pi` has no apply equivalent), else the
 * claude/codex prefix rule on the command's resolved agent token, else
 * Nothing.
 */
function defaultStartWith(
  command: string,
  presetId: string | null,
  presets: CommandPreset[]
): StartWithValue {
  const declared = presets.find((preset) => preset.id === presetId)?.agentType
  if (declared === 'claude') return 'claude'
  if (declared === 'codex') return 'codex'
  if (declared === 'pi') return 'none'
  return autoStartAgentFromToken(resolveAgentToken(command)) ?? 'none'
}

interface NewSessionModalProps {
  isOpen: boolean
  onClose: () => void
  /** How the dialog flow ended, reported beside the close: `created` is true
      only when a creation was just requested through the form — the
      create-then-bind arm distinguishes a cancel from a create-close
      (plan-workspace §6.2, B5). */
  onDismiss?: (created: boolean) => void
  /** The missing-groups notice's opener (starter-team-setup D2); absent = navigate only. */
  onOpenTeamMembers?: (projectPath: string) => void
  onCreate: (
    projectPath: string,
    name?: string,
    command?: string,
    host?: string,
    autoStartChange?: string,
    autoStartAgent?: AutoStartAgent,
    kind?: 'terminal' | 'chat',
    claudeProfileId?: string,
    approvalPolicy?: ChatApprovalPolicy,
    groupId?: string
  ) => void
  defaultProjectDir: string
  commandPresets: CommandPreset[]
  defaultPresetId: string
  lastProjectPath?: string | null
  activeProjectPath?: string
  remoteHosts?: HostStatus[]
  remoteAllowControl?: boolean
  /** Discovered local worktrees for the compact picker. */
  worktrees?: NewSessionWorktreeOption[]
  /** Pre-fill host for duplicate of remote session */
  initialHost?: string
  /** Pre-fill path (e.g. when duplicating an existing session) */
  initialPath?: string
  /** Pre-fill command (e.g. when duplicating an existing session) */
  initialCommand?: string
  /**
   * OpenSpec change name when opened from a change section: offers the
   * first-prompt ("Start with") selector for the change's apply command.
   */
  initialAutoStartChange?: string
}

/**
 * The picker's provider grouping (design D13): entries arrive in catalog
 * order, so runs of one `providerId` are its models. A provider with two or
 * more models, or whose label differs from its single model's, renders as an
 * `<optgroup>`; a one-model provider with equal labels stays a plain option,
 * so a profiles-only catalog looks as it always did.
 */
export function profilePickerGroups(profiles: ClaudeProfileMetadata[]): Array<{
  providerId: string
  providerLabel: string
  optgroup: boolean
  models: ClaudeProfileMetadata[]
}> {
  const groups: Array<{ providerId: string; providerLabel: string; optgroup: boolean; models: ClaudeProfileMetadata[] }> = []
  for (const profile of profiles) {
    const providerId = profile.providerId ?? profile.id
    const providerLabel = profile.providerLabel ?? profile.label
    const last = groups[groups.length - 1]
    if (last?.providerId === providerId) {
      last.models.push(profile)
    } else {
      groups.push({ providerId, providerLabel, optgroup: false, models: [profile] })
    }
  }
  for (const group of groups) {
    const first = group.models[0]
    group.optgroup = group.models.length > 1 || group.providerLabel !== (first?.label ?? group.providerId)
  }
  return groups
}

export default function NewSessionModal({
  isOpen,
  onClose,
  onOpenTeamMembers,
  onDismiss,
  onCreate,
  defaultProjectDir,
  commandPresets,
  defaultPresetId,
  lastProjectPath,
  activeProjectPath,
  remoteHosts = [],
  remoteAllowControl = false,
  worktrees = [],
  initialHost,
  initialPath,
  initialCommand,
  initialAutoStartChange,
}: NewSessionModalProps) {
  const [projectPath, setProjectPath] = useState('')
  /** Inline refusal for an empty Project Path — Create must never no-op silently. */
  const [projectPathError, setProjectPathError] = useState<string | null>(null)
  /** Seeded with the generic default; every open re-derives it (see `defaultKind`). */
  const [kind, setKind] = useState<'terminal' | 'chat'>(defaultKind())
  const [claudeProfileId, setClaudeProfileId] = useState('default')
  // Auto-approve follows the team default of the picked path until the user
  // toggles it (unify-approval-defaults D2): `autoApproveChoice` is null while
  // untouched, reset on every open. Derived in render, so a late lookup can
  // never overwrite a click, and a path whose answer is pending shows manual.
  const [autoApproveChoice, setAutoApproveChoice] = useState<boolean | null>(null)
  // The catalog is resolved for the entered project path: a `.kawai`
  // directory in the project (or above it) extends the picker live.
  const catalog = useClaudeProfiles(isOpen && kind === 'chat', projectPath)
  // Team groups (agent-teams): the project's roles; "" = no group.
  const teamGroups = useTeamGroups(isOpen && kind === 'chat', projectPath)
  const teamApproval = teamGroups.approvalDefault?.projectPath === projectPath.trim() ? teamGroups.approvalDefault : null
  // starter-team-setup D2: the answer for the shown path only, so the notice follows path changes.
  // starter-setup-with-user-level-groups: and only while that same answer offers no group — the options
  // the picker below renders; "No group" is none — so a user-level group, which never withdraws the
  // Members action, does not raise the notice.
  const missingGroups = teamGroups.setupAvailable?.projectPath === projectPath.trim() && teamGroups.setupAvailable.available && teamGroups.groups.length === 0
  const autoApprove = autoApproveChoice ?? teamApproval?.policy === 'auto'
  const [groupId, setGroupId] = useState('')
  const [name, setName] = useState('')
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null)
  const [command, setCommand] = useState('')
  const [showBrowser, setShowBrowser] = useState(false)
  const [selectedHost, setSelectedHost] = useState('')
  // First-prompt selector: offered with a change context (a change section's
  // action). Follows command/preset changes until the user picks explicitly.
  const [startWith, setStartWith] = useState<StartWithValue>('none')
  const [startWithTouched, setStartWithTouched] = useState(false)
  const formRef = useRef<HTMLFormElement>(null)
  const projectPathRef = useRef<HTMLInputElement>(null)
  const defaultButtonRef = useRef<HTMLButtonElement>(null)
  const kindSelectRef = useRef<HTMLSelectElement>(null)
  /**
   * The element the dialog focused provisionally at open. The catalog catch-up
   * below may replace it with Create, but only while it is still what has focus
   * — a focus the user moved themselves is never stolen.
   */
  const provisionalFocusRef = useRef<HTMLElement | null>(null)
  /**
   * Whether Create can currently take focus, read by the deferred focus attempt
   * that outlives the render which scheduled it. Create is disabled while the
   * chat profile catalog loads or errors, and a disabled button cannot be
   * focused, so the attempt needs a live answer to pick its fallback.
   */
  const focusStateRef = useRef<{ kind: 'terminal' | 'chat'; createDisabled: boolean }>({
    kind: defaultKind(),
    createDisabled: true,
  })
  /**
   * Whether the dialog is currently in its open state. Field initialization
   * runs during render on the open/close transition (the block below), not in
   * an effect: a passive effect fires only after the dialog has painted and
   * become interactive, so input landing between paint and the effect — the
   * CI e2e race — was silently overwritten by the late defaults. Render-phase
   * initialization commits the defaults with the dialog itself, leaving no
   * window after open where a field write can race the user. It also runs
   * exactly once per transition, so values that change while the dialog is
   * open (server-info arriving, presets, active path) never re-initialize
   * anything under the user's hands.
   */
  const [wasOpen, setWasOpen] = useState(false)

  const showHostPicker = kind === 'terminal' && remoteAllowControl && remoteHosts.length > 0

  if (isOpen !== wasOpen) {
    setWasOpen(isOpen)
    if (!isOpen) {
      // `kind` is deliberately left alone: the next open re-derives it from its
      // own entry point (see `defaultKind`), so a reset here would only record
      // the open that just ended. `claudeProfileId` and `groupId` likewise come
      // from their useState seeds plus this close reset, never the open block.
      setClaudeProfileId('default')
      setGroupId('')
      setProjectPath('')
      setProjectPathError(null)
      setName('')
      setSelectedPresetId(null)
      setCommand('')
      setShowBrowser(false)
      setSelectedHost(initialHost ?? '')
      setStartWith('none')
      setStartWithTouched(false)
    } else {
      setKind(defaultKind(initialAutoStartChange))
      setAutoApproveChoice(null)
      const basePath =
        initialPath?.trim() ||
        activeProjectPath?.trim() ||
        lastProjectPath ||
        defaultProjectDir ||
        ''
      setProjectPath(basePath)
      setProjectPathError(null)
      setName('')
      setSelectedHost(initialHost ?? '')
      setStartWith('none')
      setStartWithTouched(false)
      const trimmedInitialCommand = initialCommand?.trim()
      if (trimmedInitialCommand) {
        const matchingPreset = commandPresets.find((p) => getFullCommand(p) === trimmedInitialCommand)
        if (matchingPreset) {
          setSelectedPresetId(matchingPreset.id)
          setCommand(getFullCommand(matchingPreset))
        } else {
          setSelectedPresetId(null)
          setCommand(trimmedInitialCommand)
        }
      } else {
        // Select default preset and set full command
        const defaultPreset = commandPresets.find(p => p.id === defaultPresetId)
        if (defaultPreset) {
          setSelectedPresetId(defaultPresetId)
          setCommand(getFullCommand(defaultPreset))
        } else if (commandPresets.length > 0) {
          setSelectedPresetId(commandPresets[0].id)
          setCommand(getFullCommand(commandPresets[0]))
        } else {
          setSelectedPresetId(null)
          setCommand(DEFAULT_CUSTOM_COMMAND)
        }
      }
    }
  }

  /**
   * The open state this effect last saw. Its branches must run only on a real
   * closed↔open transition: App mounts the modal with `isOpen=false`, so a
   * mount-while-closed close branch would schedule the terminal-focus timeout
   * on every page load, and a close→reopen within 300 ms would let that stale
   * timeout re-enable the terminal textarea under the open dialog.
   */
  const prevOpenRef = useRef(false)

  useEffect(() => {
    // Imperative open/close side effects only; every field default is applied
    // during render on the transition (see the block above), never here.
    const wasOpen = prevOpenRef.current
    prevOpenRef.current = isOpen
    if (!isOpen) {
      // A mount while closed is no transition: nothing to restore.
      if (!wasOpen) return
      provisionalFocusRef.current = null
      // Focus terminal after modal closes
      const closeTimer = setTimeout(restoreTerminalFocus, 300)
      // Reopening before the timeout fires cancels it, so it can never
      // re-enable the terminal textarea under the open dialog.
      return () => clearTimeout(closeTimer)
    }
    // Disable terminal textarea when modal opens to prevent keyboard capture
    if (typeof document !== 'undefined' && typeof document.querySelector === 'function') {
      const textarea = document.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null
      if (textarea && typeof textarea.setAttribute === 'function') {
        if (typeof textarea.blur === 'function') textarea.blur()
        textarea.setAttribute('disabled', 'true')
      }
    }
    provisionalFocusRef.current = null
    // Provisional focus after DOM update: the dialog's primary action (the
    // active command-preset chip for Terminal, Create for chat) when it can
    // take focus, otherwise the always-enabled session-kind select. Whichever
    // lands is recorded as provisional so the catalog catch-up can promote it.
    const focusBeforeAttempt = typeof document === 'undefined' ? null : document.activeElement
    const focusTimer = setTimeout(() => {
      // This attempt is deferred, so it can arrive after the user has already
      // picked a control of their own — inside the form or out of it, such as
      // the directory browser that sits outside the form. Take focus only while
      // nothing meaningful holds it (or the opener still does); anything else is
      // theirs. Leaving `provisionalFocusRef` unset then also keeps the catalog
      // catch-up from promoting onto them later.
      const activeElement = typeof document === 'undefined' ? null : document.activeElement
      const userHasFocus =
        !!activeElement && activeElement !== document.body && activeElement !== focusBeforeAttempt
      if (!userHasFocus) {
        const { kind: currentKind, createDisabled } = focusStateRef.current
        const target =
          currentKind === 'chat' && createDisabled
            ? kindSelectRef.current
            : (defaultButtonRef.current ?? kindSelectRef.current)
        target?.focus()
        provisionalFocusRef.current = target ?? null
      }
      if (projectPathRef.current) {
        const input = projectPathRef.current
        input.scrollLeft = input.scrollWidth
      }
    }, 50)
    return () => clearTimeout(focusTimer)
  }, [isOpen])

  // Keep the deferred focus attempt's view of Create current; that attempt is
  // scheduled once per open and reads this after the catalog has moved on.
  useEffect(() => {
    focusStateRef.current = {
      kind,
      createDisabled: kind === 'chat' && (catalog.loading || !!catalog.error),
    }
  })

  // Provisional-focus catch-up. Create cannot take focus while the chat
  // profile catalog loads, so the open attempt settles for the kind select;
  // once the catalog settles, promote that provisional focus to Create — but
  // only while it is still what has focus. A focus the user moved themselves
  // never matches the provisional ref, so it is never stolen.
  useEffect(() => {
    if (!isOpen || kind !== 'chat') return
    if (catalog.loading || !!catalog.error) return
    const provisional = provisionalFocusRef.current
    if (!provisional) return
    if (typeof document !== 'undefined' && document.activeElement !== provisional) return
    const create = defaultButtonRef.current
    if (!create) return
    create.focus()
    provisionalFocusRef.current = create
  }, [isOpen, kind, catalog.loading, catalog.error])

  // The first-prompt default follows command and preset changes until the
  // user selects a value explicitly, after which their choice sticks.
  useEffect(() => {
    if (!isOpen || !initialAutoStartChange || startWithTouched) return
    setStartWith(defaultStartWith(command, selectedPresetId, commandPresets))
  }, [isOpen, initialAutoStartChange, startWithTouched, command, selectedPresetId, commandPresets])

  useEffect(() => {
    if (!isOpen) return
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return

    const getFocusableElements = () => {
      if (!formRef.current) return []
      const selector =
        'input:not([disabled]), select:not([disabled]), button:not([disabled]):not([tabindex="-1"]), [tabindex="0"]'
      return Array.from(formRef.current.querySelectorAll<HTMLElement>(selector))
    }

      const handleKeyDown = (e: KeyboardEvent) => {
      if (showBrowser) return

      if (e.key === 'Escape') {
        if (typeof e.stopPropagation === 'function') e.stopPropagation()
        dismiss(false)
        return
      }

      if (e.key === 'Enter') {
        const activeEl = document.activeElement as HTMLElement | null
        if (!activeEl) return
        if (activeEl.tagName === 'INPUT') return
        // Don't auto-submit from the host picker; Enter should only select the host chip.
        if (activeEl.closest('[data-testid="host-select"]')) return
        // Preserve the "Enter submits" behavior when focus is on command preset chips.
        if (!activeEl.closest('[data-testid="command-select"]')) return

        e.preventDefault()
        if (typeof e.stopPropagation === 'function') e.stopPropagation()
        formRef.current?.requestSubmit()
        return
      }

      if (e.key === 'Tab') {
        e.preventDefault()
        if (typeof e.stopPropagation === 'function') e.stopPropagation()
        const focusableElements = getFocusableElements()
        if (focusableElements.length === 0) return

        const activeEl = document.activeElement as HTMLElement
        const currentIndex = focusableElements.indexOf(activeEl)

        let nextIndex: number
        if (currentIndex === -1) {
          // If current element not in list, start from beginning or end
          nextIndex = e.shiftKey ? focusableElements.length - 1 : 0
        } else if (e.shiftKey) {
          nextIndex = currentIndex <= 0 ? focusableElements.length - 1 : currentIndex - 1
        } else {
          nextIndex = currentIndex >= focusableElements.length - 1 ? 0 : currentIndex + 1
        }

        focusableElements[nextIndex]?.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen, onClose, onDismiss, showBrowser])

  // One close path so every exit reports how the flow ended (B5).
  const dismiss = (created: boolean) => {
    onClose()
    onDismiss?.(created)
  }

  if (!isOpen) {
    return null
  }

  const handlePresetSelect = (presetId: string) => {
    const preset = commandPresets.find(p => p.id === presetId)
    if (preset) {
      setSelectedPresetId(presetId)
      setCommand(getFullCommand(preset))
    }
  }

  const handleCustomSelect = () => {
    setSelectedPresetId(null)
    setCommand(DEFAULT_CUSTOM_COMMAND)
  }

  const isCustomMode = selectedPresetId === null
  const isRemoteHost = kind === 'terminal' && selectedHost !== ''

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault()
    const trimmedPath = projectPath.trim()
    if (!trimmedPath) {
      // Refuse in place with a visible reason: a silent return leaves the user
      // staring at a Create button that appears to do nothing (§ chat create).
      setProjectPathError('Enter a project path to create the session.')
      projectPathRef.current?.focus()
      return
    }
    setProjectPathError(null)
    if (kind === 'chat') {
      if (catalog.loading || catalog.error || !catalog.profiles.some(profile => profile.id === claudeProfileId)) return
      // A group no longer offered (path changed since picking) is dropped.
      const group = teamGroups.groups.some(option => option.id === groupId) ? groupId : undefined
      onCreate(trimmedPath, name.trim() || undefined, undefined, undefined, undefined, undefined, 'chat', claudeProfileId, autoApprove ? 'auto' : 'manual', group)
      dismiss(true)
      return
    }

    const finalCommand = command.trim()
    // First-prompt selection applies to every host: the server composes the
    // mapped apply command into the start command as a launch argument, so
    // remote creation needs no local terminal-input path.
    const startWithAgent = startWith !== 'none' ? startWith : undefined
    onCreate(
      trimmedPath,
      name.trim() || undefined,
      finalCommand || undefined,
      isRemoteHost ? selectedHost : undefined,
      initialAutoStartChange && startWithAgent ? initialAutoStartChange : undefined,
      startWithAgent
    )
    dismiss(true)
  }

  // Build button list: presets + Custom
  const allOptions = [
    ...commandPresets.map(p => ({ id: p.id, label: p.label, isCustom: false, agentType: p.agentType, command: p.command })),
    { id: 'custom', label: 'Custom', isCustom: true, agentType: undefined, command: undefined },
  ]

  const hostOptions = [
    { id: '', label: 'Local', ok: true, error: undefined },
    ...remoteHosts.map((hostStatus) => ({
      id: hostStatus.host,
      label: hostStatus.host,
      ok: hostStatus.ok,
      error: hostStatus.error,
    })),
  ]

  const browserInitialPath = projectPath.trim() || '~'

  // The picker mirrors the path input: it shows the worktree whose path the
  // input currently holds (e.g. preselected from a worktree header action)
  // and falls back to the placeholder for manual or edited paths.
  const showWorktreePicker = worktrees.length > 0 && !isRemoteHost
  const selectedWorktreeId =
    worktrees.find((worktree) => worktree.path === projectPath.trim())?.worktreeId ?? ''

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-session-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss(false)
      }}
    >
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto border border-border bg-elevated p-6"
      >
        <h2 id="new-session-title" className="text-sm font-semibold uppercase tracking-wider text-primary text-balance">
          New Session
        </h2>

        <div className="mt-4 space-y-4">
          <label className="block text-xs text-secondary">
            Session kind
            <select ref={kindSelectRef} aria-label="Session kind" className="input mt-1.5" value={kind}
              onChange={event => setKind(event.target.value as 'terminal' | 'chat')}>
              <option value="chat">AI agent</option>
              <option value="terminal">Terminal</option>
            </select>
          </label>
          {kind === 'chat' && <div>
            <label className="block text-xs text-secondary">Profile
              <select aria-label="Profile" className="input mt-1.5" value={claudeProfileId}
                disabled={catalog.loading || !!catalog.error}
                onChange={event => setClaudeProfileId(event.target.value)}>
                {profilePickerGroups(catalog.profiles).map(group => group.optgroup
                  ? <optgroup key={group.providerId} label={group.providerLabel}>
                      {group.models.map(profile => <option key={profile.id} value={profile.id}>{profileOptionLabel(profile.label, catalog.absent.has(profile.id))}</option>)}
                    </optgroup>
                  : group.models.map(profile => <option key={profile.id} value={profile.id}>{profileOptionLabel(profile.label, catalog.absent.has(profile.id))}</option>))}
              </select>
            </label>
            {catalog.loading && <p className="mt-1 text-xs text-secondary">Loading profiles…</p>}
            {catalog.error && <div className="mt-1 text-xs text-red-400">
              <p role="alert">{catalog.error}</p>
              <button type="button" className="btn mt-1" onClick={catalog.retry}>Retry profiles</button>
            </div>}
            {warningsBesideSources(catalog.warnings, catalog.sources).map(warning => <p key={warning} role="status" className="mt-1 text-xs text-amber-400">{warning}</p>)}
            {!catalog.loading && !catalog.error && <ProviderSetupSection sources={catalog.sources} profileId={claudeProfileId} projectPath={projectPath} onCatalogChanged={catalog.retry} />}
            <label className="mt-3 block text-xs text-secondary">Group
              <select aria-label="Group" className="input mt-1.5" value={groupId}
                onChange={event => setGroupId(event.target.value)}>
                <option value="">No group</option>
                {teamGroups.groups.map(group => <option key={group.id} value={group.id} title={group.description}>{group.label}</option>)}
              </select>
            </label>
            {teamGroups.warnings.map(warning => <p key={warning} role="status" className="mt-1 text-xs text-amber-400">{warning}</p>)}
            {missingGroups && <MissingGroupsNotice projectPath={projectPath.trim()} onLeave={() => dismiss(false)} {...(onOpenTeamMembers ? { onOpen: onOpenTeamMembers } : {})} />}
            {(() => {
              const warning = capWarning(teamGroups.groups.find(group => group.id === groupId), claudeProfileId)
              return warning && <p role="status" data-testid="group-cap-warning" className="mt-1 text-xs text-amber-400">{warning}</p>
            })()}
            <label className="mt-3 flex items-center gap-2 text-xs text-secondary">
              <input
                type="checkbox"
                aria-label="Auto-approve tools"
                data-testid="chat-auto-approve"
                checked={autoApprove}
                onChange={(event) => setAutoApproveChoice(event.target.checked)}
              />
              Auto-approve tools
            </label>
            <p className="mt-1 text-[10px] text-secondary" data-testid="chat-auto-approve-source">
              {teamApproval === null
                ? 'Checking the team default…'
                : teamApproval.policy === null
                  ? 'No team default applies: starts on manual.'
                  : `Team default: ${teamApproval.policy === 'auto' ? 'auto' : 'manual'}.`}
            </p>
            <p className="mt-1 text-[10px] text-muted">
              Tools run without asking for this session. Change it anytime from the chat header.
            </p>
          </div>}
          {showHostPicker && (
            <div>
              <label className="mb-1.5 block text-xs text-secondary">
                Host
              </label>
              <div
                className="flex flex-wrap gap-2"
                role="radiogroup"
                aria-label="Host"
                data-testid="host-select"
              >
                {hostOptions.map((option, index) => {
                  const isActive = selectedHost === option.id
                  const isMuted = !option.ok && !isActive
                  return (
                    <button
                      key={option.id || 'local'}
                      type="button"
                      role="radio"
                      aria-checked={isActive}
                      aria-label={option.label}
                      title={!option.ok ? (option.error || 'Unreachable') : undefined}
                      tabIndex={isActive ? 0 : -1}
                      onClick={() => setSelectedHost(option.id)}
                      onKeyDown={(e) => {
                        let newIndex = index
                        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                          e.preventDefault()
                          newIndex = (index + 1) % hostOptions.length
                        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                          e.preventDefault()
                          newIndex = (index - 1 + hostOptions.length) % hostOptions.length
                        } else {
                          return
                        }
                        const next = hostOptions[newIndex]
                        setSelectedHost(next.id)
                        const container = e.currentTarget.parentElement
                        const buttons = container?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                        buttons?.[newIndex]?.focus()
                      }}
                      className={`btn text-xs focus:outline-none focus:ring-2 focus:ring-primary ${isActive ? 'btn-primary' : ''} ${isMuted ? 'opacity-60' : ''}`}
                    >
                      {option.label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {kind === 'terminal' && <div>
            <label className="mb-1.5 block text-xs text-secondary">
              Command
            </label>
            <div
              className="flex flex-wrap gap-2"
              role="radiogroup"
              aria-label="Command preset"
              data-testid="command-select"
            >
              {allOptions.map((option, index) => {
                const isActive = option.isCustom ? isCustomMode : selectedPresetId === option.id
                return (
                  <button
                    key={option.id}
                    ref={isActive ? defaultButtonRef : undefined}
                    type="button"
                    role="radio"
                    aria-checked={isActive}
                    tabIndex={isActive ? 0 : -1}
                    onClick={() => {
                      if (option.isCustom) {
                        handleCustomSelect()
                      } else {
                        handlePresetSelect(option.id)
                      }
                    }}
                    onKeyDown={(e) => {
                      let newIndex = index
                      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                        e.preventDefault()
                        newIndex = (index + 1) % allOptions.length
                      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                        e.preventDefault()
                        newIndex = (index - 1 + allOptions.length) % allOptions.length
                      } else {
                        return
                      }
                      const newOption = allOptions[newIndex]
                      if (newOption.isCustom) {
                        handleCustomSelect()
                      } else {
                        handlePresetSelect(newOption.id)
                      }
                      const container = e.currentTarget.parentElement
                      const buttons = container?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
                      buttons?.[newIndex]?.focus()
                    }}
                    className={`btn text-xs focus:outline-none focus:ring-2 focus:ring-primary ${isActive ? 'btn-primary' : ''}`}
                  >
                    <AgentIcon agentType={option.agentType} command={option.command} className="inline-block h-3.5 w-3.5 shrink-0" />
                    {option.label}
                  </button>
                )
              })}
            </div>

            {/* Full command input */}
            <input
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="Enter command..."
              className="input mt-2 font-mono text-xs"
            />
          </div>}
          <div>
            <label className="mb-1.5 block text-xs text-secondary">
              Project Path
            </label>
            <div className="flex gap-2">
              <input
                ref={projectPathRef}
                aria-label="Project Path"
                value={projectPath}
                onChange={(event) => {
                  setProjectPath(event.target.value)
                  setProjectPathError(null)
                }}
                aria-invalid={projectPathError !== null ? 'true' : undefined}
                placeholder={
                  isRemoteHost
                    ? '/home/user/project'
                    : activeProjectPath ||
                      lastProjectPath ||
                      defaultProjectDir ||
                      '/Users/you/code/my-project'
                }
                className="input flex-1 text-sm"
              />
              {!isRemoteHost && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowBrowser(true)}
                >
                  Browse
                </button>
              )}
            </div>
            {projectPathError !== null ? (
              <p
                role="alert"
                className="mt-1 text-xs text-red-500"
                data-testid="project-path-error"
              >
                {projectPathError}
              </p>
            ) : null}
            {showWorktreePicker && (
              <select
                data-testid="worktree-picker"
                aria-label="Discovered worktrees"
                className="input mt-2 text-xs"
                value={selectedWorktreeId}
                onChange={(event) => {
                  const worktree = worktrees.find(
                    (option) => option.worktreeId === event.target.value
                  )
                  if (worktree) {
                    setProjectPath(worktree.path)
                    setProjectPathError(null)
                  }
                }}
              >
                <option value="">Discovered worktrees…</option>
                {worktrees.map((worktree) => (
                  <option key={worktree.worktreeId} value={worktree.worktreeId}>
                    {worktreeOptionLabel(worktree)}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div>
            <label className="mb-1.5 block text-xs text-secondary">
              Display Name
            </label>
            <input
              aria-label="Display Name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="auto-generated"
              className="input text-sm placeholder:italic"
            />
          </div>
          {kind === 'terminal' && initialAutoStartChange && (
            <div>
              <label className="mb-1.5 block text-xs text-secondary">
                Start with
              </label>
              <select
                data-testid="start-with-select"
                aria-label="First prompt for the change's apply command"
                className="input text-xs"
                value={startWith}
                title={`The selected prompt is composed into the session's start command as a launch argument — the agent holds its first prompt until it is ready, so it survives trust and sign-in gates. Nothing is sent as terminal input.`}
                onChange={(event) => {
                  setStartWith(event.target.value as StartWithValue)
                  setStartWithTouched(true)
                }}
              >
                <option value="claude">Claude - /opsx:apply {initialAutoStartChange}</option>
                <option value="codex">Codex - $openspec-apply-change {initialAutoStartChange}</option>
                <option value="none">Nothing</option>
              </select>
            </div>
          )}
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button type="button" onClick={() => dismiss(false)} className="btn">
            Cancel
          </button>
          <button
            ref={kind === 'chat' ? defaultButtonRef : undefined}
            type="submit"
            className="btn btn-primary"
            disabled={kind === 'chat' && (catalog.loading || !!catalog.error)}
          >
            Create
          </button>
        </div>
      </form>
      {showBrowser && !isRemoteHost && (
        <DirectoryBrowser
          initialPath={browserInitialPath}
          onSelect={(path) => {
            setProjectPath(path)
            setProjectPathError(null)
            setShowBrowser(false)
          }}
          onCancel={() => setShowBrowser(false)}
        />
      )}
    </div>
  )
}
