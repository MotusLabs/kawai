// Which inline control an attention item mounts on Today (team-workspace-
// redesign D3, rows TD1–TD10). Pure, so the table is tested directly: every
// kind maps to the control that already owns its action, or to a navigation
// button when it has none; an unrecognized kind keeps its raw kind and an
// Open button (TD10), never dropped. Approvals and questions need the
// item's `detail`; without it (an older server) they fall back to Open.
import type { AttentionItem } from '@shared/teamWorkspace'

export type TodayControl =
  | 'approval' // TD1: Approve once / Deny → chat-approval
  | 'question' // TD2: the chat's question form → chat-answer
  | 'decision' // TD3: the plan's decision card → team-plan-decide
  | 'acceptance' // TD4: the task's results → team-task-accept-result / team-task-handoff
  | 'delivery' // TD5: Retry / Discard / Hand off → the Mailbox's commands
  | 'plan-execution' // TD6: the plan's execution section → retry / stop / promote
  | 'open-plan' // TD7: summary + Open plan
  | 'rework' // TD8: decision note + Send / Take over / Let it continue
  | 'open-audit' // TD9: Open audit
  | 'open' // TD10 (and items without what their control needs): Open

const BY_KIND: Record<string, TodayControl> = {
  'decision-question': 'decision',
  'pending-acceptance': 'acceptance',
  'uncertain-delivery': 'delivery',
  'plan-stop': 'plan-execution',
  'plan-promotion': 'plan-execution',
  'plan-condition': 'open-plan',
  'plan-fix': 'open-plan',
  'plan-stall': 'open-plan',
  'rework-stuck': 'rework',
  'outbound-violation': 'open-audit',
}

export function todayControlOf(item: AttentionItem): TodayControl {
  if (item.kind === 'approval') return item.detail?.kind === 'approval' ? 'approval' : 'open'
  if (item.kind === 'question') return item.detail?.kind === 'question' ? 'question' : 'open'
  const control = BY_KIND[item.kind]
  if (control === 'decision' || control === 'plan-execution' || control === 'open-plan') {
    return planIdOf(item) ? control : 'open'
  }
  return control ?? 'open'
}

/** The plan an item addresses: a plan link's id, or a card link's plan. */
export function planIdOf(item: AttentionItem): string | null {
  if (item.link.kind === 'plan') return item.link.planId ?? item.link.id
  if (item.link.kind === 'card') return item.link.planId ?? null
  return null
}
