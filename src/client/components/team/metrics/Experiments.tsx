// Experiments in the Metrics tab (process-workflow-observability 8.4, D6):
// the compaction suggestion over what chats actually loaded, a form to record
// a model or compaction comparison (hypothesis, baseline and treatment
// settings, scope, guardrails, stopping), and each experiment with its
// version history, explicitly linked members, observational outcome per arm,
// and confounded tasks. Membership is recorded, not randomized, so every
// outcome reads "observational"; below the sample it is undetermined.
// Recording, stopping, or completing executes nothing: Kawai changes no
// routing or threshold and touches no chat; the treatment's configuration is
// applied, if ever, through the existing authorized paths. Each command
// disables the entry's controls while it waits; the one that sent it reads
// "Working…" (team-pending-feedback D8).
import { useState } from 'react'
import type { ExperimentKind, ProcessExperiment, WorkflowSnapshot } from '@shared/processRecommendations'
import type { SendClientMessage } from '@shared/types'
import { slotPending, useMetricsStore } from '../../../stores/metricsStore'
import PendingButton from '../PendingButton'

const pairs = (text: string): Record<string, string> =>
  Object.fromEntries(text.split(',').map(p => p.split('=').map(s => s.trim())).filter(([k, v]) => k && v !== undefined) as Array<[string, string]>)
const list = (text: string) => text.split(',').map(s => s.trim()).filter(Boolean)
const hours = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)} h`)

function ExperimentEntry({ teamPath, experiment, sendMessage, disabled }: {
  teamPath: string; experiment: ProcessExperiment; sendMessage: SendClientMessage; disabled: boolean
}) {
  const slot = useMetricsStore(state => state.views[teamPath]?.commands[`experiment:${experiment.id}`])
  const [arm, setArm] = useState<'baseline' | 'treatment'>('treatment')
  const [targetKind, setTargetKind] = useState<'assignment' | 'start'>('start')
  const [targetId, setTargetId] = useState('')
  const busy = disabled || !!slot?.busy
  const send = (payload: { action: 'stop' | 'complete' } | { action: 'link'; arm: 'baseline' | 'treatment'; targetKind: 'assignment' | 'start'; targetId: string }) => {
    const commandId = useMetricsStore.getState().arm(teamPath, `experiment:${experiment.id}`, payload, payload.action)
    sendMessage({ type: 'process-experiment', teamPath, experimentId: experiment.id, ...payload, commandId })
  }
  const { definition: d, outcome } = experiment
  return <li className="flex flex-col gap-1 border-t border-border pt-1 text-sm" data-testid="experiment" data-experiment={experiment.id} data-state={experiment.state}>
    <p><span className="font-medium">{d.title}</span> · {d.kind} · v{experiment.version} {experiment.state}</p>
    <p className="text-secondary">{d.hypothesis}</p>
    <p className="text-chat-meta text-secondary">
      Baseline {d.baseline.label} vs treatment {d.treatment.label} · scope {[...d.scope.groups, ...d.scope.taskIds].join(', ')} ·
      at least {d.stopping.minAcceptedPerArm} accepted per arm{d.stopping.maxDays ? ` · up to ${d.stopping.maxDays} days` : ''}
    </p>
    <p data-testid="experiment-outcome" data-verdict={outcome.verdict}><span className="text-chat-meta">Observational</span> — {outcome.reason}</p>
    <ul className="text-chat-meta text-secondary">{outcome.arms.map(a => <li key={a.arm} data-testid="experiment-arm" data-arm={a.arm}>
      {a.arm}: {a.accepted} accepted · p50 {hours(a.acceptanceHoursP50)} · FPY {a.firstPassYield === null ? '—' : a.firstPassYield.toFixed(2)} ·
      fixes {a.fixIterations === null ? '—' : a.fixIterations.toFixed(1)} · reworked {a.reopened} · unfinished {a.unfinished}
    </li>)}</ul>
    {outcome.confounded.length > 0 && <p className="text-chat-meta" data-testid="experiment-confounded">In both arms (confounded): {outcome.confounded.join(', ')}</p>}
    <p className="text-chat-meta text-secondary">{experiment.members.length} linked member(s)</p>
    {experiment.state === 'recorded' && <div className="flex flex-wrap items-center gap-1">
      <select value={arm} disabled={busy} aria-label="Arm" className="border border-border bg-base text-sm" onChange={e => setArm(e.target.value as typeof arm)}>
        <option value="baseline">baseline</option><option value="treatment">treatment</option>
      </select>
      <select value={targetKind} disabled={busy} aria-label="Member kind" className="border border-border bg-base text-sm" onChange={e => setTargetKind(e.target.value as typeof targetKind)}>
        <option value="start">agent start</option><option value="assignment">assignment</option>
      </select>
      <input value={targetId} disabled={busy} aria-label="Member id" placeholder="Record id" className="border border-border bg-base px-1 text-sm"
        onChange={e => setTargetId(e.target.value)} />
      <PendingButton className="btn text-sm" disabled={busy || !targetId.trim()} testId="experiment-link"
        state={slotPending(slot, 'link') ? 'pending' : 'idle'} label="Link member" pendingLabel="Working…"
        onClick={() => send({ action: 'link', arm, targetKind, targetId: targetId.trim() })} />
      <PendingButton className="btn text-sm" disabled={busy} testId="experiment-stop" onClick={() => send({ action: 'stop' })}
        state={slotPending(slot, 'stop') ? 'pending' : 'idle'} label="Stop" pendingLabel="Working…" />
      <PendingButton className="btn text-sm" disabled={busy} testId="experiment-complete" onClick={() => send({ action: 'complete' })}
        state={slotPending(slot, 'complete') ? 'pending' : 'idle'} label="Complete" pendingLabel="Working…" />
    </div>}
    {slot?.error && <p role="alert" className="text-chat-meta text-chat-danger" data-testid="experiment-error">{slot.error}</p>}
  </li>
}

export default function Experiments({ teamPath, workflow, sendMessage, connected }: {
  teamPath: string; workflow: WorkflowSnapshot; sendMessage: SendClientMessage; connected: boolean
}) {
  const slot = useMetricsStore(state => state.views[teamPath]?.commands['experiment:new'])
  const [form, setForm] = useState({ title: '', kind: 'compaction' as ExperimentKind, hypothesis: '', baseline: '', baselineSettings: '',
    treatment: '', treatmentSettings: '', groups: '', minFpy: '', maxDays: '' })
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [key]: e.target.value }))
  const disabled = !connected || !!slot?.busy
  const record = () => {
    const definition = {
      title: form.title, kind: form.kind, hypothesis: form.hypothesis,
      baseline: { label: form.baseline, settings: pairs(form.baselineSettings) }, treatment: { label: form.treatment, settings: pairs(form.treatmentSettings) },
      scope: { groups: list(form.groups) },
      guardrails: { minFirstPassYield: form.minFpy ? Number(form.minFpy) : null }, stopping: { maxDays: form.maxDays ? Number(form.maxDays) : null },
    }
    const commandId = useMetricsStore.getState().arm(teamPath, 'experiment:new', { definition }, 'record')
    sendMessage({ type: 'process-experiment', teamPath, action: 'record', definition, commandId })
  }
  const input = (key: keyof typeof form, label: string) => <input value={form[key]} disabled={disabled} aria-label={label} placeholder={label}
    className="border border-border bg-base px-1 text-sm" onChange={set(key)} data-testid={`experiment-${key}`} />
  const { compaction } = workflow
  return <section className="border border-border p-2" data-testid="experiments">
    <h3 className="font-medium">Experiments</h3>
    <p className="text-chat-meta text-secondary" data-testid="compaction-suggestion" data-measured={compaction.measured}>
      Compaction: {compaction.compactions} observed{compaction.thresholds.length > 0
        ? ` · thresholds ${compaction.thresholds.map(t => `${t.tokens} (${t.source}, ${t.count}×)`).join(', ')}` : ''} — {compaction.advice}
    </p>
    <p className="text-chat-meta text-secondary">
      Recording an experiment executes nothing: apply its settings through the usual paths, then link the assignments and starts that used them.
    </p>
    <form className="mt-1 flex flex-wrap items-center gap-1" onSubmit={e => { e.preventDefault(); record() }}>
      {input('title', 'Title')}
      <select value={form.kind} disabled={disabled} aria-label="Experiment kind" className="border border-border bg-base text-sm" onChange={set('kind')}>
        <option value="compaction">compaction</option><option value="model">model</option>
      </select>
      {input('hypothesis', 'Hypothesis')}{input('baseline', 'Baseline label')}{input('baselineSettings', 'Baseline settings (k=v, …)')}
      {input('treatment', 'Treatment label')}{input('treatmentSettings', 'Treatment settings (k=v, …)')}{input('groups', 'Groups (comma-separated)')}
      {input('minFpy', 'Min first-pass yield')}{input('maxDays', 'Max days')}
      <PendingButton type="submit" className="btn text-sm" disabled={disabled} testId="experiment-record"
        state={slotPending(slot, 'record') ? 'pending' : 'idle'} label="Record" pendingLabel="Working…" />
    </form>
    {slot?.error && <p role="alert" className="text-chat-meta text-chat-danger" data-testid="experiment-record-error">{slot.error}</p>}
    {workflow.experiments.length === 0 && <p className="text-sm text-secondary">No experiments recorded.</p>}
    <ul className="mt-1 flex flex-col gap-1">{workflow.experiments.map(x =>
      <ExperimentEntry key={x.id} teamPath={teamPath} experiment={x} sendMessage={sendMessage} disabled={!connected} />)}</ul>
  </section>
}
