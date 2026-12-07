// Composer state stays below ChatView so editing never renders history.
// Remounted by session id to reset caret/menu state while stored drafts survive.
// Key map (chat-held-messages D7): Enter sends `when-idle` (the server holds it
// while a turn runs), Ctrl/Cmd+Enter sends `now` even with the slash menu
// open, Shift+Enter is a newline. While the turn runs or messages are held the
// primary button reads Queue and a Send now button appears; the labels follow
// the client's status copy, the server still decides (D1).
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ChatCommandState } from '@shared/chat'
import type { ChatSendDelivery, SessionStatus } from '@shared/types'
import { EMPTY_HELD, useChatStore } from '../../stores/chatStore'
import SlashCommandMenu from './SlashCommandMenu'
import { filterChatCommands, insertCommand, slashTokenAt } from './slashCommandFilter'
import { EMPTY_DRAFT_IMAGES, pastedImages, useChatImageDrafts } from '../../stores/chatImageDrafts'
import ChatDraftImages from './ChatDraftImages'
import ChatHeldMessages from './ChatHeldMessages'

export default function ChatComposer({ sessionId, status, connected, commandState, onSubmit, onInterrupt, onHeldCancel, onHeldTake, attachment }: {
  sessionId: string; status: SessionStatus; connected: boolean; commandState: ChatCommandState
  onSubmit: (text: string, delivery: ChatSendDelivery) => void | boolean; onInterrupt: () => void
  /** Held-list controls (D9): cancel one entry, or take it back into this draft. */
  onHeldCancel?: (heldId: string) => void
  onHeldTake?: (heldId: string) => void
  /** The captured-plan-attachment line (§6.3); absent in ordinary hosts. */
  attachment?: ReactNode
}) {
  const held = useChatStore(state => state.held[sessionId] ?? EMPTY_HELD)
  const queueing = status === 'working' || status === 'permission' || held.length > 0
  // The delivery of the submit in flight: set by the key or button that
  // requested it, read and reset by the form's submit handler.
  const deliveryRef = useRef<ChatSendDelivery>('when-idle')
  const submitWith = (form: HTMLFormElement | null | undefined, delivery: ChatSendDelivery) => {
    deliveryRef.current = delivery
    form?.requestSubmit()
  }
  const text = useChatStore(state => state.drafts[sessionId] ?? '')
  const images = useChatImageDrafts(state => state.drafts[sessionId] ?? EMPTY_DRAFT_IMAGES)
  const revision = useChatImageDrafts(state => state.revisions[sessionId] ?? 0)
  const attempts = useChatImageDrafts(state => state.attempts)
  const sending = Object.values(attempts).some(p => p.sessionId === sessionId && p.revision === revision && ['uploading', 'awaiting-result'].includes(p.state))
  const setDraft = useChatStore(state => state.setDraft)
  const setText = (value: string) => setDraft(sessionId, value)
  // Slash-command menu: open while the caret is inside a `/` word anywhere in
  // the message (slash-command-autocomplete-anywhere design D2) and a list can
  // exist. Escape dismisses until the token changes; Enter/Tab choose only with
  // a highlighted match, so unknown commands still send as typed.
  const [highlighted, setHighlighted] = useState(0)
  const [menuDismissed, setMenuDismissed] = useState(false)
  const [caret, setCaret] = useState<number | null>(null)
  const token = useMemo(() => (caret == null ? null : slashTokenAt(text, caret)), [text, caret])
  // A new token starts on its first match and undismissed in the same render
  // that first sees it (React's adjust-state-while-rendering pattern), so the
  // next key never acts on the previous token's highlight or Escape. A
  // passive-effect reset is a deferred update that a quick key can beat.
  const tokenKey = token ? `${token.start}:${token.query}` : null
  const [seenTokenKey, setSeenTokenKey] = useState(tokenKey)
  if (seenTokenKey !== tokenKey) {
    setSeenTokenKey(tokenKey)
    setHighlighted(0)
    setMenuDismissed(false)
  }
  const menuOpen =
    token !== null && !menuDismissed && commandState.status !== 'unavailable'
  const matches = useMemo(
    () => (menuOpen && token ? filterChatCommands(commandState.commands, token.query) : []),
    [menuOpen, commandState.commands, token]
  )
  // Choosing replaces only the token's word, in place (design D3): the caret
  // state lands just after the inserted `/name `, and the layout effect below
  // restores the DOM caret there after the choice commits. The restore is
  // keyed on a fresh object per choice, not on the text: choosing a command
  // that is already spelled out in the word leaves the value unchanged, so a
  // text-keyed effect would never fire — the DOM caret would stay mid-word and
  // the stale restore would land on the next keystroke instead.
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const [caretRestore, setCaretRestore] = useState<{ caret: number } | null>(null)
  useLayoutEffect(() => {
    if (caretRestore) composerRef.current?.setSelectionRange(caretRestore.caret, caretRestore.caret)
  }, [caretRestore])
  const chooseCommand = (name: string) => {
    if (!token) return
    const next = insertCommand(text, token, name)
    setText(next.text)
    setCaret(next.caret)
    setCaretRestore({ caret: next.caret })
  }
  const handleComposerKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Send now wins over the slash menu (D7): Ctrl/Cmd+Enter always sends.
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      submitWith(event.currentTarget.form, 'now')
      return
    }
    if (matches.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setHighlighted((highlighted + 1) % matches.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setHighlighted((highlighted - 1 + matches.length) % matches.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        const chosen = matches[highlighted] ?? matches[0]!
        chooseCommand(chosen.name)
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenuDismissed(true)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submitWith(event.currentTarget.form, 'when-idle')
    }
  }
  // The caret drives the slash menu (design D2). A non-collapsed selection has
  // no single caret and keeps the menu closed; when the event carries no
  // selectionStart (the test renderer), typing left the caret at the end.
  const handleComposerChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    const { value, selectionStart, selectionEnd } = event.target
    setText(value)
    if (selectionStart == null) setCaret(value.length)
    else setCaret(selectionStart === selectionEnd ? selectionStart : null)
  }
  // onSelect covers caret moves that never type: arrows, clicks, selections.
  const handleComposerSelect = (event: React.SyntheticEvent<HTMLTextAreaElement>) => {
    const { selectionStart, selectionEnd } = event.target as HTMLTextAreaElement
    if (selectionStart == null) return
    setCaret(selectionStart === selectionEnd ? selectionStart : null)
  }
  // The argument hint of a just-inserted or typed `/<name> ` directly before
  // the caret (design D4) shows until the user types arguments (the
  // trailing-space match stops matching then).
  const hintName = caret == null ? null : /(?:^|\s)\/(\S+) $/.exec(text.slice(0, caret))?.[1]
  const hintCommand = hintName
    ? commandState.commands.find(
        (command) => command.name === hintName || command.aliases.includes(hintName)
      )
    : undefined
  return <form className="border-t border-border p-3" onSubmit={event => {
    event.preventDefault()
    const delivery = deliveryRef.current
    deliveryRef.current = 'when-idle'
    if (!connected || sending || (!text.trim() && !images.length)) return
    if (onSubmit(text.trim(), delivery) !== false) setText('')
  }}>
    <div className="mx-auto max-w-4xl">
      {menuOpen && (
        <div className="mb-2">
          <SlashCommandMenu matches={matches} loading={commandState.status === 'loading'}
            highlightedIndex={highlighted} onHighlight={setHighlighted}
            onChoose={command => chooseCommand(command.name)} />
        </div>
      )}
      {attachment}
      <ChatHeldMessages held={held} onCancel={id => onHeldCancel?.(id)} onTake={id => onHeldTake?.(id)} />
      <ChatDraftImages sessionId={sessionId} />
      <div className="flex items-end gap-2">
        <textarea ref={composerRef} aria-label="Message Claude" className="input chat-composer min-h-20 flex-1 resize-y text-chat-body" value={text}
          disabled={!connected} placeholder="Message Claude…" onChange={handleComposerChange}
          onSelect={handleComposerSelect} onKeyDown={handleComposerKeyDown}
          onPaste={event => {
            const pasted = pastedImages(event.clipboardData)
            if (!pasted.hasImages) return
            event.preventDefault()
            if (!pasted.files.length) useChatImageDrafts.getState().error(sessionId, 'The browser did not provide image data. Copy the image itself and try again.')
            else useChatImageDrafts.getState().add(sessionId, pasted.files)
          }} />
        <button className="btn btn-primary text-chat-meta" disabled={!connected || sending || (!text.trim() && !images.length)}>
          {queueing ? 'Queue' : 'Send'}
        </button>
        {queueing && <button type="button" className="btn text-chat-meta"
          disabled={!connected || sending || (!text.trim() && !images.length)}
          onClick={event => submitWith(event.currentTarget.form, 'now')}>Send now</button>}
        <button type="button" className="btn text-chat-meta" disabled={!connected || status === 'waiting'}
          onClick={onInterrupt}>Stop</button>
      </div>
      {hintCommand?.argumentHint && (
        <p className="mt-1 font-mono text-xs text-muted" data-testid="command-argument-hint">
          /{hintCommand.name} {hintCommand.argumentHint}
        </p>
      )}
    </div>
  </form>
}
