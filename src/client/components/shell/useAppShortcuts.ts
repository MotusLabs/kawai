// App's global keyboard shortcuts, moved out of App (team-workspace-redesign
// 1.3/1.4): session navigation ([mod]+[ / ] and [mod]+1..9), new session
// ([mod]+N), search ([mod]+K — the command palette in Team mode), kill
// ([mod]+X), and ⌘. — the Sessions | Team mode toggle (D1), which leaves
// typing alone: it is ignored while focus is in a text field (M7). One
// keydown listener carries them all, as before.
import { useEffect } from 'react'
import type { AgentSession, Session, SessionKillSource } from '@shared/types'
import { useSessionSearchStore } from '../../stores/sessionSearchStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { getEffectiveModifier, matchesModifier } from '../../utils/device'

/** Whether keyboard focus is in a text field, where ⌘. belongs to the text (M7). */
export function focusInTextField(target: EventTarget | null): boolean {
  const element = target as { tagName?: string; isContentEditable?: boolean; type?: string } | null
  if (!element || typeof element.tagName !== 'string') return false
  if (element.isContentEditable) return true
  const tag = element.tagName.toUpperCase()
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (tag !== 'INPUT') return false
  return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes((element.type ?? 'text').toLowerCase())
}

export interface AppShortcutInput {
  isModalOpen: boolean
  isSettingsOpen: boolean
  settingsHydrated: boolean
  selectedSessionId: string | null
  selectedHibernatingSessionId: string | null
  setSelectedSessionId: (id: string | null) => void
  setSelectedHibernatingSessionId: (id: string | null) => void
  navigationLiveSessions: Session[]
  navigationHibernatingSessions: AgentSession[]
  handleKillSession: (sessionId: string, source?: SessionKillSource) => void
  setIsModalOpen: (open: boolean) => void
  /** True while Team mode is shown: [mod]+K opens the command palette there. */
  teamMode: boolean
  toggleMode: () => void
  openPalette: () => void
}

export function useAppShortcuts(input: AppShortcutInput): void {
  const {
    isModalOpen, isSettingsOpen, settingsHydrated, selectedSessionId, selectedHibernatingSessionId,
    setSelectedSessionId, setSelectedHibernatingSessionId, navigationLiveSessions, navigationHibernatingSessions,
    handleKillSession, setIsModalOpen, teamMode, toggleMode, openPalette,
  } = input
  const shortcutModifier = useSettingsStore((state) => state.shortcutModifier)
  useEffect(() => {
    const effectiveModifier = getEffectiveModifier(shortcutModifier)

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return

      // Use event.code for consistent detection across browsers
      // (event.key fails in Chrome/Arc on macOS due to Option dead keys)
      const code = event.code
      const isShortcut = matchesModifier(event, effectiveModifier)

      // Bracket navigation: [mod]+[ / ]
      // When only hibernating sessions are visible, fall back to navigating
      // within the hibernating bucket so the keyboard shortcut keeps working.
      // The order is the flattened grouped order when a workspace snapshot
      // exists, crossing expanded worktree groups.
      if (isShortcut && (code === 'BracketLeft' || code === 'BracketRight')) {
        event.preventDefault()
        const delta = code === 'BracketLeft' ? -1 : 1
        const activeNav = navigationLiveSessions
        if (activeNav.length === 0) {
          const hibernatingNav = navigationHibernatingSessions
          if (hibernatingNav.length === 0) return
          const currentIndex = hibernatingNav.findIndex(
            s => s.sessionId === selectedHibernatingSessionId
          )
          if (currentIndex === -1) {
            setSelectedHibernatingSessionId(hibernatingNav[0].sessionId)
            return
          }
          const newIndex =
            (currentIndex + delta + hibernatingNav.length) % hibernatingNav.length
          setSelectedHibernatingSessionId(hibernatingNav[newIndex].sessionId)
          return
        }
        const currentIndex = activeNav.findIndex(s => s.id === selectedSessionId)
        if (currentIndex === -1) {
          setSelectedSessionId(activeNav[0].id)
          return
        }
        const newIndex = (currentIndex + delta + activeNav.length) % activeNav.length
        setSelectedSessionId(activeNav[newIndex].id)
        return
      }

      // Direct navigation: [mod]+1..9 selects the corresponding visible
      // session. As with bracket navigation, use hibernating sessions only
      // when there are no visible live sessions. Invalid indices remain
      // unhandled so the browser/terminal keeps the key event.
      if (isShortcut && /^Digit[1-9]$/.test(code)) {
        const index = Number(code.slice('Digit'.length)) - 1
        if (navigationLiveSessions.length > 0) {
          const target = navigationLiveSessions[index]
          if (!target) return
          event.preventDefault()
          setSelectedSessionId(target.id)
          return
        }

        const target = navigationHibernatingSessions[index]
        if (!target) return
        event.preventDefault()
        setSelectedHibernatingSessionId(target.sessionId)
        return
      }

      // New session: [mod]+N
      if (isShortcut && code === 'KeyN') {
        event.preventDefault()
        // Never stack over Settings: its close would restore terminal focus under this dialog.
        if (!isModalOpen && !isSettingsOpen && settingsHydrated) {
          setIsModalOpen(true)
        }
        return
      }

      // Search chats: [mod]+K focuses the navigator's search box; Team mode
      // has no navigator, so there [mod]+K and plain ⌘K (Ctrl+K off macOS)
      // open the command palette (1.9, CP1).
      const plainCommand = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
      if ((isShortcut || (teamMode && plainCommand)) && code === 'KeyK') {
        event.preventDefault()
        if (teamMode) openPalette()
        else useSessionSearchStore.getState().requestFocus()
        return
      }

      // Mode toggle: ⌘. (Ctrl+. off macOS), or [mod]+. — never while typing (M7).
      if ((isShortcut || plainCommand) && code === 'Period') {
        if (focusInTextField(event.target)) return
        event.preventDefault()
        toggleMode()
        return
      }

      // Kill session: [mod]+X
      if (isShortcut && code === 'KeyX') {
        event.preventDefault()
        if (selectedSessionId && !isModalOpen) {
          handleKillSession(selectedSessionId, 'keyboard_shortcut')
        }
        return
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    isModalOpen,
    isSettingsOpen,
    selectedSessionId,
    selectedHibernatingSessionId,
    setSelectedSessionId,
    setSelectedHibernatingSessionId,
    navigationLiveSessions,
    navigationHibernatingSessions,
    handleKillSession,
    shortcutModifier,
    settingsHydrated,
    setIsModalOpen,
    teamMode,
    toggleMode,
    openPalette,
  ])
}
