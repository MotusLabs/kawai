// The task flow strip (team-workspace-redesign D4): five stages with their
// counts and oldest wait, the bottleneck named in text, Accept's rows
// waiting on the human as "You", and the stuck rows (red, each a link to its
// task) beside the neutral rework count. On Tasks each stage is a filter
// toggle (`aria-pressed`); on Today each opens Tasks with that filter. The
// model is the pure `flowStrip`; the client reads a row's acknowledgement
// state from its projected `reworkStuck`.
import type { ReactNode } from 'react'
import type { TeamTaskRow } from '@shared/teamWorkspace'
import { ackedFromRow, DEFAULT_REWORK_ALERT_ROUNDS, FLOW_STAGE_LABELS, flowRowOf, flowStrip, type FlowStage } from '@shared/flowStrip'

/** "3h", "2d": the age of the oldest wait, coarse on purpose. */
export function ageLabel(since: string | null, now: Date): string {
  if (since === null) return ''
  const minutes = Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`
}

export default function FlowStrip({ rows, reworkAlertRounds, now = new Date(), selected = null, onStage, onOpenTask, thresholdControl }: {
  rows: readonly TeamTaskRow[]
  reworkAlertRounds: number | undefined
  now?: Date
  /** The stage filter in effect (Tasks); null = none. */
  selected?: FlowStage | null
  /** Tasks: toggle the stage's filter; Today: open Tasks filtered to it. */
  onStage: (stage: FlowStage) => void
  onOpenTask: (taskId: string) => void
  thresholdControl?: ReactNode
}) {
  const flowRows = rows.map(flowRowOf)
  const stuckOf = new Map(flowRows.map(row => [row.id, row.reworkStuck]))
  const model = flowStrip(flowRows, now, {
    reworkAlertRounds: reworkAlertRounds ?? DEFAULT_REWORK_ALERT_ROUNDS,
    ackedRounds: row => ackedFromRow({ ...row, reworkStuck: stuckOf.get(row.id) ?? false }),
  })
  const title = (id: string) => rows.find(row => row.id === id)?.title ?? id
  return <section aria-label="Task flow" data-testid="flow-strip" className="rounded border border-team-border bg-team-panel p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">Task flow</h3>
      <p className="text-xs text-team-text-2" data-testid="flow-bottleneck">
        {model.bottleneck ? `Bottleneck: ${FLOW_STAGE_LABELS[model.bottleneck]}` : 'No bottleneck'}
      </p>
    </div>
    <ol className="mt-2 grid grid-cols-5 gap-1" data-testid="flow-stages">
      {model.stages.map(cell => {
        const bottleneck = model.bottleneck === cell.stage
        return <li key={cell.stage}>
          <button type="button" data-testid={`flow-stage-${cell.stage}`} aria-pressed={selected === cell.stage}
            className={`flex min-h-[44px] w-full flex-col items-start rounded border px-2 py-1 text-left text-xs ${bottleneck ? 'border-team-attention' : 'border-team-border'} ${selected === cell.stage ? 'bg-white/10' : ''}`}
            aria-label={`${FLOW_STAGE_LABELS[cell.stage]}: ${cell.count}${cell.oldestSince ? `, oldest ${ageLabel(cell.oldestSince, now)}` : ''}${bottleneck ? ', bottleneck' : ''}${cell.stage === 'accept' && model.waitingOnYou > 0 ? `, ${model.waitingOnYou} waiting on you` : ''}`}
            onClick={() => onStage(cell.stage)}>
            <span className="font-medium">{FLOW_STAGE_LABELS[cell.stage]}</span>
            <span className="text-base font-semibold">{cell.count}</span>
            {cell.oldestSince && <span className="text-team-text-2">oldest {ageLabel(cell.oldestSince, now)}</span>}
            {cell.stage === 'accept' && model.waitingOnYou > 0 && <span className="text-team-attention" data-testid="flow-accept-you">You: {model.waitingOnYou}</span>}
          </button>
        </li>
      })}
    </ol>
    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
      <span data-testid="flow-rework">In rework: {model.rework.length}</span>
      {model.stuck.length > 0 && <span data-testid="flow-stuck" className="text-team-stopped">
        Stuck: {model.stuck.map((id, index) => <span key={id}>{index > 0 && ', '}
          <button type="button" className="underline" data-testid="flow-stuck-task" onClick={() => onOpenTask(id)}>{title(id)}</button>
        </span>)}
      </span>}
      {thresholdControl}
    </div>
  </section>
}
