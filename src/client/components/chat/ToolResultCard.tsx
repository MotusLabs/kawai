import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { ChatEvent } from '@shared/chat'

type ToolResult = Extract<ChatEvent, { type: 'tool_result' }>
type Download =
  | { state: 'preview' | 'loading' | 'unavailable' | 'retry' }
  | { state: 'complete'; text: string }

export function ToolResultCard({ anchor, className, summary, children, result, sessionId }: {
  anchor: string
  className: string
  summary: ReactNode
  children?: ReactNode
  result?: ToolResult
  sessionId?: string
}) {
  const details = useRef<HTMLDetailsElement>(null)
  const [expanded, setExpanded] = useState(false)
  return <details ref={details} data-anchor-id={anchor} className={className}
    onToggle={event => setExpanded(event.currentTarget.open)}>
    {summary}
    {children}
    {result && (sessionId && result.outputElided
      ? <FullToolOutput key={JSON.stringify([sessionId, result.id, result.outputElided.totalBytes])}
        sessionId={sessionId} eventId={result.id} preview={result.output}
        totalBytes={result.outputElided.totalBytes} expanded={expanded} details={details} />
      : <pre className="mt-2 overflow-auto whitespace-pre-wrap">{result.output}</pre>)}
  </details>
}

function FullToolOutput({ sessionId, eventId, preview, totalBytes, expanded, details }: {
  sessionId: string
  eventId: string
  preview: string
  totalBytes: number
  expanded: boolean
  details: RefObject<HTMLDetailsElement>
}) {
  const [download, setDownload] = useState<Download>({ state: 'preview' })
  const [attempt, setAttempt] = useState(0)

  useLayoutEffect(() => {
    if (!expanded) {
      setDownload(previous => previous.state === 'preview' ? previous : { state: 'preview' })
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
        setDownload(body.byteLength === totalBytes
          ? { state: 'complete', text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(body) }
          : { state: 'retry' })
      } catch {
        if (current()) setDownload({ state: 'retry' })
      }
    })()
    // The card owns the download across WS reconnects. A collapsed or
    // unmounted card retires the controller even if fetch settles late.
    return () => controller.abort()
  }, [sessionId, eventId, totalBytes, expanded, details, attempt])

  return <>
    <pre className="mt-2 overflow-auto whitespace-pre-wrap">{download.state === 'complete' ? download.text : preview}</pre>
    {download.state === 'loading' && <p role="status" className="mt-2">Loading full output…</p>}
    {download.state === 'unavailable' && <p role="status" className="mt-2">Full output unavailable</p>}
    {download.state === 'retry' && <button type="button" className="btn btn-secondary mt-2"
      onClick={() => setAttempt(previous => previous + 1)}>Retry</button>}
  </>
}
