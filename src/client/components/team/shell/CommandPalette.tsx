// Team mode's command palette (team-workspace-redesign 1.9, CP1–CP3): areas,
// tasks, plans, agents, and threads by title or id, plus the New task and
// Message team commands. Results come only from stores already loaded — the
// workspace snapshot, the plan list, and the loaded messages — so opening
// and searching send nothing to the server (CP3). The results are a
// labelled listbox the arrow keys move through; Enter runs the active one
// (a typed task id selects that task on Tasks, CP1); Esc closes and the
// shell returns focus to the trigger (CP2).
import { useEffect, useMemo, useRef, useState } from 'react'
import { isClosedTaskStatus, type TeamWorkspaceSnapshot } from '@shared/teamWorkspace'
import type { PlanSummary } from '@shared/plans'
import type { TeamMessage } from '@shared/team'
import { AREA_LABELS, TEAM_AREAS, type TeamLocation } from '../../../utils/teamLocation'

export interface PaletteEntry {
  id: string
  kind: 'Area' | 'Task' | 'Plan' | 'Agent' | 'Thread' | 'Command'
  label: string
  /** Extra text a query also matches (an id). */
  keywords: string
  run: () => void
}

/** The palette's entries from loaded stores; pure so tests can read it directly. */
export function paletteEntries(input: {
  teamKey: string
  snapshot: TeamWorkspaceSnapshot | null
  includeClosed: boolean
  plans: readonly PlanSummary[] | null
  messages: readonly TeamMessage[]
  navigate: (location: TeamLocation) => void
  openChat: (sessionId: string) => void
  newTask: () => void
}): PaletteEntry[] {
  const { teamKey, snapshot, includeClosed, plans, messages, navigate, openChat, newTask } = input
  const entries: PaletteEntry[] = TEAM_AREAS.map(area => ({
    id: `area:${area}`, kind: 'Area', label: AREA_LABELS[area], keywords: area,
    run: () => navigate(area === 'conversations' ? { teamKey, tab: area, sub: 'threads' } : { teamKey, tab: area }),
  }))
  entries.push(
    { id: 'command:new-task', kind: 'Command', label: 'New task', keywords: 'create task', run: newTask },
    { id: 'command:message-team', kind: 'Command', label: 'Message team', keywords: 'send mail compose',
      run: () => navigate({ teamKey, tab: 'conversations', sub: 'threads' }) },
  )
  for (const row of snapshot?.tasks ?? []) {
    if (!includeClosed && isClosedTaskStatus(row.status)) continue
    entries.push({ id: `task:${row.id}`, kind: 'Task', label: row.title, keywords: row.id,
      run: () => navigate({ teamKey, tab: 'tasks', id: row.id }) })
  }
  for (const plan of plans ?? []) {
    entries.push({ id: `plan:${plan.id}`, kind: 'Plan', label: plan.title, keywords: plan.id,
      run: () => navigate({ teamKey, tab: 'plans', id: plan.id }) })
  }
  for (const group of snapshot?.members ?? []) {
    for (const member of group.members) {
      entries.push({ id: `agent:${member.sessionId}`, kind: 'Agent', label: `${member.name} (${group.label})`,
        keywords: member.sessionId, run: () => openChat(member.sessionId) })
    }
  }
  const threads = new Map<string, string>()
  for (const message of messages) {
    if (!threads.has(message.threadId)) threads.set(message.threadId, message.body.split('\n')[0]?.slice(0, 80) ?? message.threadId)
  }
  for (const [threadId, title] of threads) {
    entries.push({ id: `thread:${threadId}`, kind: 'Thread', label: title, keywords: threadId,
      run: () => navigate({ teamKey, tab: 'conversations', sub: 'threads', id: threadId }) })
  }
  return entries
}

/** The entries a query keeps: label or keywords contain it; an exact id match leads. */
export function matchPalette(entries: readonly PaletteEntry[], query: string): PaletteEntry[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return entries.filter(entry => entry.kind === 'Area' || entry.kind === 'Command')
  const kept = entries.filter(entry => entry.label.toLowerCase().includes(needle) || entry.keywords.toLowerCase().includes(needle))
  const exact = kept.filter(entry => entry.keywords.toLowerCase() === needle)
  return [...exact, ...kept.filter(entry => !exact.includes(entry))]
}

export default function CommandPalette({ entries, onClose }: {
  entries: readonly PaletteEntry[]
  /** Close; the shell returns focus to the trigger. */
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const results = useMemo(() => matchPalette(entries, query).slice(0, 50), [entries, query])
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => { setActive(0) }, [query])
  const run = (entry: PaletteEntry | undefined) => {
    if (!entry) return
    onClose()
    entry.run()
  }
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return }
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(index + 1, Math.max(results.length - 1, 0))); return }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(index - 1, 0)); return }
    if (event.key === 'Enter') { event.preventDefault(); run(results[active]) }
  }
  const optionId = (index: number) => `command-palette-option-${index}`
  return <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[10vh]" data-testid="command-palette-backdrop"
    onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div role="dialog" aria-modal="true" aria-label="Command palette" data-testid="command-palette"
      className="w-full max-w-lg rounded border border-team-border bg-team-panel text-team-text shadow-xl">
      <input ref={input} role="combobox" aria-expanded="true" aria-controls="command-palette-results" aria-autocomplete="list"
        aria-label="Search areas, tasks, plans, agents, and threads" data-testid="command-palette-input"
        aria-activedescendant={results[active] ? optionId(active) : undefined}
        className="w-full border-b border-team-border bg-transparent px-3 py-3 text-sm outline-none placeholder:text-team-text-2"
        placeholder="Go to an area, task, plan, agent, or thread…" value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={onKeyDown} />
      <ul id="command-palette-results" role="listbox" aria-label="Results" data-testid="command-palette-results"
        className="max-h-[50vh] overflow-y-auto py-1">
        {results.length === 0 && <li role="option" aria-selected="false" aria-disabled="true" className="px-3 py-2 text-sm text-team-text-2">No results</li>}
        {results.map((entry, index) => <li key={entry.id} id={optionId(index)} role="option" aria-selected={index === active}
          data-testid="command-palette-option" data-entry-id={entry.id}
          className={`flex min-h-[36px] cursor-pointer items-center gap-2 px-3 text-sm ${index === active ? 'bg-white/10' : ''}`}
          onMouseEnter={() => setActive(index)} onClick={() => run(entry)}>
          <span className="w-16 shrink-0 text-xs text-team-text-2">{entry.kind}</span>
          <span className="truncate">{entry.label}</span>
        </li>)}
      </ul>
    </div>
  </div>
}
