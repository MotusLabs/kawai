// A refusal of a command sent from Today, shown inline (team-workspace-
// redesign D3, C1). The chat and mailbox commands Today reuses answer a
// refusal with a plain `error` frame to the sender only: the chat's names the
// request id it refused ("No pending approval with id …"), the mailbox's does
// not. So once armed, the hook takes the first `error` frame that names the
// expected text — or, with no text to match, the first one within the window
// — and drops later ones. A success sends nothing back here: the item leaves
// with the next workspace push.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ServerMessage } from '@shared/types'

/** How long after a send an unmatched error still reads as its refusal. */
export const REFUSAL_WINDOW_MS = 10_000

export function useCommandRefusal(subscribe: ((listener: (message: ServerMessage) => void) => () => void) | undefined) {
  const [refusal, setRefusal] = useState<string | null>(null)
  const armed = useRef<{ match: string | null; until: number } | null>(null)
  useEffect(() => {
    if (!subscribe) return
    return subscribe(message => {
      const waiting = armed.current
      if (message.type !== 'error' || !waiting) return
      if (Date.now() > waiting.until) { armed.current = null; return }
      if (waiting.match !== null && !message.message.includes(waiting.match)) return
      armed.current = null
      setRefusal(message.message)
    })
  }, [subscribe])
  /** Arm before sending; `match` is text the refusal names (a request id), or null. */
  const arm = useCallback((match: string | null) => {
    armed.current = { match, until: Date.now() + REFUSAL_WINDOW_MS }
    setRefusal(null)
  }, [])
  return { refusal, arm }
}
