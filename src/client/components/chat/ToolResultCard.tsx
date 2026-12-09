// A tool row whose withheld payloads download over HTTP on expand
// (bounded-chat-snapshot D3, quiet-tool-rows D3): a call's input (JSON) and a
// result's output (text). A payload delivered whole shows at once with no
// request. A withheld one shows only its whole body: a loading line naming
// its size, then the body, or Retry, or "Full output unavailable", never a
// part. Each download has its own AbortController and adopts only a whole,
// current body of the expected length; collapse, re-expand, chat switch and
// unmount abort it.
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { ChatEvent } from '@shared/chat'

type ToolCall = Extract<ChatEvent, { type: 'tool_call' }>
type ToolResult = Extract<ChatEvent, { type: 'tool_result' }>
type Download =
  | { state: 'idle' | 'loading' | 'unavailable' | 'retry' }
  | { state: 'complete'; text: string }

const PRE = 'mt-2 overflow-auto whitespace-pre-wrap'
const inputText = (input: unknown) => JSON.stringify(input, null, 2)

/** The shown form of a downloaded input: pretty JSON, or null when the body is not JSON. */
function adoptInput(body: string): string | null {
  try {
    return inputText(JSON.parse(body))
  } catch {
    return null
  }
}

/** The first line of a policy-granted call's expanded body (quiet-tool-rows D5). */
export function AutoApprovedMark() {
  return <p className="mt-2 text-chat-meta text-secondary" data-testid="tool-auto-approved">Auto-approved</p>
}

export function ToolResultCard({ anchor, className, summary, call, result, sessionId, autoApproved = false }: {
  anchor: string
  className: string
  summary: ReactNode
  call?: ToolCall
  result?: ToolResult
  sessionId?: string
  autoApproved?: boolean
}) {
  const details = useRef<HTMLDetailsElement>(null)
  const [expanded, setExpanded] = useState(false)
  return <details ref={details} data-anchor-id={anchor} className={className}
    onToggle={event => setExpanded(event.currentTarget.open)}>
    {summary}
    {autoApproved && <AutoApprovedMark />}
    {call && (call.inputElided
      ? <FullToolPayload key={JSON.stringify([sessionId, call.id, call.inputElided.totalBytes])}
        kind="input" sessionId={sessionId} eventId={call.id} adopt={adoptInput}
        totalBytes={call.inputElided.totalBytes} expanded={expanded} details={details} />
      : <pre className={PRE}>{inputText(call.input)}</pre>)}
    {result && (result.outputElided
      ? <FullToolPayload key={JSON.stringify([sessionId, result.id, result.outputElided.totalBytes])}
        kind="output" sessionId={sessionId} eventId={result.id}
        totalBytes={result.outputElided.totalBytes} expanded={expanded} details={details} />
      : <pre className={PRE}>{result.output}</pre>)}
  </details>
}

function FullToolPayload({ kind, sessionId, eventId, totalBytes, expanded, details, adopt = text => text }: {
  kind: 'input' | 'output'
  /** Absent in a transcript with no session (nothing to download from). */
  sessionId: string | undefined
  eventId: string
  totalBytes: number
  expanded: boolean
  details: RefObject<HTMLDetailsElement>
  /** The text to show for a whole body, or null for Retry. */
  adopt?: (body: string) => string | null
}) {
  const [download, setDownload] = useState<Download>({ state: 'idle' })
  const [attempt, setAttempt] = useState(0)
  const adoptRef = useRef(adopt)
  adoptRef.current = adopt

  useLayoutEffect(() => {
    if (!expanded) {
      setDownload(previous => previous.state === 'idle' ? previous : { state: 'idle' })
      return
    }
    if (sessionId === undefined) {
      setDownload({ state: 'unavailable' })
      return
    }
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && details.current?.open !== false
    setDownload({ state: 'loading' })
    void (async () => {
      try {
        const response = await fetch(
          `/api/chat/sessions/${encodeURIComponent(sessionId)}/tool-output/${encodeURIComponent(eventId)}`,
          { signal: controller.signal },
        )
        if (!current()) return
        if (response.status === 404) {
          setDownload({ state: 'unavailable' })
          return
        }
        if (!response.ok) throw new Error('Tool output download failed')
        const body = await response.arrayBuffer()
        if (!current()) return
        const text = body.byteLength === totalBytes
          ? adoptRef.current(new TextDecoder('utf-8', { ignoreBOM: true }).decode(body))
          : null
        setDownload(text === null ? { state: 'retry' } : { state: 'complete', text })
      } catch {
        if (current()) setDownload({ state: 'retry' })
      }
    })()
    // The card owns the download across WS reconnects. A collapsed or
    // unmounted card retires the controller even if fetch settles late.
    return () => controller.abort()
  }, [sessionId, eventId, totalBytes, expanded, details, attempt])

  // Whole or nothing (quiet-tool-rows D3): the size shows only while loading.
  return <>
    {download.state === 'complete' && <pre className={PRE}>{download.text}</pre>}
    {download.state === 'loading' && <p role="status" className="mt-2">
      Loading {kind} — {Math.ceil(totalBytes / 1024)} KB…
    </p>}
    {download.state === 'unavailable' && <p role="status" className="mt-2">Full output unavailable</p>}
    {download.state === 'retry' && <button type="button" className="btn btn-secondary mt-2"
      onClick={() => setAttempt(previous => previous + 1)}>Retry</button>}
  </>
}
