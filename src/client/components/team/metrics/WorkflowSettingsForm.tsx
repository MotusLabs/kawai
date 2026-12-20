// The team's digest schedule and collection retention
// (process-workflow-observability 7.1, D5): IANA time zone, local HH:MM
// time, the daily cadence, completed-usage retention (90–365 days) and
// detail retention (14–90 days). Saving is the human's keyed command; the
// server validates and refuses an invalid value with nothing stored (DG-7),
// and editing the schedule never changes an earlier digest (DG-6). Save
// reads "Working…" while its command waits (team-pending-feedback D8).
import { useState } from 'react'
import type { WorkflowSettings } from '@shared/processRecommendations'
import type { SendClientMessage } from '@shared/types'
import { slotPending, useMetricsStore } from '../../../stores/metricsStore'
import PendingButton from '../PendingButton'

export default function WorkflowSettingsForm({ teamPath, settings, sendMessage, connected }: {
  teamPath: string
  settings: WorkflowSettings
  sendMessage: SendClientMessage
  connected: boolean
}) {
  const slot = useMetricsStore(state => state.views[teamPath]?.commands.settings)
  const [timeZone, setTimeZone] = useState(settings.timeZone)
  const [localTime, setLocalTime] = useState(settings.localTime)
  const [usage, setUsage] = useState(String(settings.usageRetentionDays))
  const [detail, setDetail] = useState(String(settings.detailRetentionDays))
  const disabled = !connected || !!slot?.busy

  const save = () => {
    const payload = { timeZone: timeZone.trim(), localTime: localTime.trim(), cadence: 'daily', usageRetentionDays: Number(usage), detailRetentionDays: Number(detail) }
    const commandId = useMetricsStore.getState().arm(teamPath, 'settings', payload, 'save')
    sendMessage({ type: 'process-workflow-settings', teamPath, ...payload, commandId })
  }
  const field = (label: string, value: string, set: (v: string) => void, testId: string, extra: Record<string, string> = {}) =>
    <label className="text-sm">{label}{' '}
      <input value={value} disabled={disabled} aria-label={label} data-testid={testId} {...extra}
        className="w-28 border border-border bg-base px-1 text-sm" onChange={event => set(event.target.value)} />
    </label>

  return <section className="border border-border p-2" data-testid="workflow-settings">
    <h3 className="font-medium">Digest schedule and retention</h3>
    <form className="mt-1 flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); save() }}>
      {field('Time zone', timeZone, setTimeZone, 'workflow-time-zone')}
      {field('Local time', localTime, setLocalTime, 'workflow-local-time', { placeholder: '09:00' })}
      <span className="text-sm text-secondary">daily</span>
      {field('Usage retention (days)', usage, setUsage, 'workflow-usage-retention', { inputMode: 'numeric' })}
      {field('Detail retention (days)', detail, setDetail, 'workflow-detail-retention', { inputMode: 'numeric' })}
      <PendingButton type="submit" className="btn text-sm" disabled={disabled} testId="workflow-settings-save"
        state={slotPending(slot, 'save') ? 'pending' : 'idle'} label="Save" pendingLabel="Working…" />
    </form>
    <p className="text-chat-meta text-secondary">
      {settings.version === 0 ? 'Defaults apply.' : `Version ${settings.version}.`} Earlier digests keep the schedule they were written under.
    </p>
    {slot?.error && <p role="alert" className="text-chat-meta text-chat-danger" data-testid="workflow-settings-error">{slot.error}</p>}
  </section>
}
