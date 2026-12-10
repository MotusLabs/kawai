// The Metrics tab's bottleneck section (rework-loop-metrics task 2.4, D7):
// every entry of the read's assessment, in the read's order — the four
// established rules, `rework`, and `idle-backlog` — with its rule, share,
// hours, task count and sufficiency, plus the rework entry's form and the
// idle backlog's median age when the entry carries them. A snapshot stored
// by an earlier build renders its own entries and values; a rule this build
// does not name is listed by its id. Advice follows each entry.
import type { BottleneckAssessment } from '@shared/processMetrics'
import { bottleneckFacts } from './metricFormat'

const RULE_LABELS: Record<string, string> = {
  'queue-investigation': 'Review queue',
  'intentional-wait': 'Holds and dependencies',
  execution: 'Agent execution',
  'insufficient-coverage': 'Insufficient coverage',
  rework: 'Rework',
  'idle-backlog': 'Idle backlog',
}

export default function Bottlenecks({ entries }: { entries: readonly BottleneckAssessment[] }) {
  return <section className="border border-border p-3" data-testid="metrics-bottlenecks">
    <h3 className="font-medium">Bottlenecks</h3>
    {entries.length === 0
      ? <p className="text-sm text-secondary" data-testid="metrics-bottlenecks-empty">No rule fires for this window.</p>
      : <ul className="mt-1 flex flex-col gap-1">{entries.map(entry => <li key={entry.rule} className="text-sm"
        data-testid="metrics-bottleneck" data-rule={entry.rule}>
        <span className="font-medium">{RULE_LABELS[entry.rule] ?? entry.rule}</span>
        {' · '}<span data-testid="metrics-bottleneck-facts">{bottleneckFacts(entry).join(' · ')}</span>
        <p className="text-chat-meta text-secondary">{entry.advice}</p>
      </li>)}</ul>}
  </section>
}
