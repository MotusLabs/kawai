// The held-message list above the composer (chat-held-messages D9): one row
// per message the server holds until the turn ends, in order, with its text
// on one line (the full text in the title), an image count, and Edit and
// cancel controls. Edit takes the entry back into this tab's draft; the
// server answers it with chat-held-returned.
import type { ChatHeldMessage } from '@shared/chat'

export default function ChatHeldMessages({ held, onCancel, onTake }: {
  held: ChatHeldMessage[]
  onCancel: (heldId: string) => void
  onTake: (heldId: string) => void
}) {
  if (!held.length) return null
  return <ul aria-label="Queued messages" className="mb-2 flex flex-col gap-1">
    {held.map(entry => <li key={entry.id} data-testid="held-message"
      className="flex items-center gap-2 rounded border border-border px-2 py-1 text-chat-meta">
      <span className="text-muted">Queued</span>
      <span className="min-w-0 flex-1 truncate" title={entry.text}>{entry.text || '(image only)'}</span>
      {entry.images.length > 0 && <span className="text-muted">
        {entry.images.length} image{entry.images.length === 1 ? '' : 's'}
      </span>}
      <button type="button" className="btn text-xs" aria-label="Edit queued message"
        onClick={() => onTake(entry.id)}>Edit</button>
      <button type="button" className="btn text-xs" aria-label="Cancel queued message"
        onClick={() => onCancel(entry.id)}>×</button>
    </li>)}
  </ul>
}
