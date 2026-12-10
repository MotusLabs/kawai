// Pure formatting for the Metrics tab (team-process-metrics D5): a value in
// its unit, the baseline delta with which way is better, the sample note,
// and a bottleneck entry's facts line.
// Shared by the rows and their tests so the wording has one source.
import { MIN_SAMPLE, type BottleneckAssessment, type MetricDef, type MetricStat, type MetricUnit } from '@shared/processMetrics'

const trim = (value: number, digits: number) => Number(value.toFixed(digits)).toString()

export function formatValue(value: number | null, unit: MetricUnit): string {
  if (value === null) return '—'
  switch (unit) {
    case 'hours': return `${trim(value, 1)} h`
    case 'minutes': return `${trim(value, 1)} min`
    case 'share': return `${trim(value * 100, 1)}%`
    case 'count': return trim(value, 2)
    case 'tokens': return Math.round(value).toLocaleString('en-US')
  }
}

/** `+2.5 h vs baseline (worse)`; shares differ in percentage points. Null when either side has no value. */
export function formatDelta(def: MetricDef, current: MetricStat, baseline: MetricStat): string | null {
  if (current.value === null || baseline.value === null) return null
  const diff = current.value - baseline.value
  const sign = diff > 0 ? '+' : diff < 0 ? '−' : '±'
  const magnitude = def.unit === 'share'
    ? `${trim(Math.abs(diff) * 100, 1)} pp`
    : formatValue(Math.abs(diff), def.unit)
  const verdict = diff === 0 || def.higherIsBetter === null
    ? ''
    : (diff > 0) === def.higherIsBetter ? ' (better)' : ' (worse)'
  return `${sign}${magnitude} vs baseline${verdict}`
}

export function baselineLabel(def: MetricDef, baseline: MetricStat): string {
  return baseline.value === null ? 'no baseline' : `baseline ${formatValue(baseline.value, def.unit)} (n=${baseline.n})`
}

export const insufficientLabel = (stat: MetricStat): string | null =>
  stat.insufficient ? `insufficient sample (n=${stat.n} < ${MIN_SAMPLE})` : null

const FORM_LABELS: Record<string, string> = {
  execution: 'fix over fix and execution time',
  'all-agent-time': 'fix over all agent time',
}

/** An age in hours, as days from two days on. */
export function formatAge(hours: number): string {
  return hours >= 48 ? `${Number((hours / 24).toFixed(1))} d` : formatValue(hours, 'hours')
}

/** A bottleneck entry's facts line: share, hours, task count, form or median age when present, sufficiency. */
export function bottleneckFacts(entry: BottleneckAssessment): string[] {
  const facts = [
    `${formatValue(entry.share, 'share')} share`,
    formatValue(entry.hours, 'hours'),
    `${entry.tasks} ${entry.tasks === 1 ? 'task' : 'tasks'}`,
  ]
  if (entry.form) facts.push(FORM_LABELS[entry.form] ?? entry.form)
  if (entry.ageP50Hours !== undefined) facts.push(`median age ${formatAge(entry.ageP50Hours)}`)
  facts.push(entry.insufficient ? 'insufficient sample' : 'sufficient sample')
  return facts
}
