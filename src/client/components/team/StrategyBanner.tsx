// The Strategy area's banner for the revision in review (team-workspace-
// redesign D7, AH3): its proposer, the sections it changes from the
// approved revision, its impact on plans, **Review changes**, and
// **Approve**. Approve sends the review's own `strategy-approve` command —
// the same message, the same content-hash and expected-revision guards, one
// command id per revision so a retry replays — and the human-only rule
// stays the server's. A newer revision in review replaces the banner's.
import { useState } from 'react'
import type { SendClientMessage, Session } from '@shared/types'
import type { StrategyDetail, StrategyRevision } from '@shared/productStrategy'
import type { StrategyAction } from '../../stores/strategyStore'
import { actorLabel } from '../chat/strategyLabels'
import { newClientId } from '../../utils/clientId'

export const DIRECTION_SECTIONS = ['purpose', 'primaryUsers', 'needsOutcomes', 'productApproach'] as const

export const SECTION_LABELS: Record<(typeof DIRECTION_SECTIONS)[number], string> = {
  purpose: 'Purpose',
  primaryUsers: 'Primary users',
  needsOutcomes: 'Needs and outcomes',
  productApproach: 'Product approach',
}

/** The sections `to` changes from `from` (every section when there is no approved revision). */
export function changedSections(from: StrategyRevision | null, to: StrategyRevision): string[] {
  if (!from) return [...DIRECTION_SECTIONS.map(key => SECTION_LABELS[key]), 'Boundaries and non-goals']
  return [
    ...DIRECTION_SECTIONS.filter(key => from.content[key] !== to.content[key]).map(key => SECTION_LABELS[key]),
    ...(JSON.stringify(from.content.useCases) !== JSON.stringify(to.content.useCases) ? ['Main use cases'] : []),
    ...(JSON.stringify(from.content.principles) !== JSON.stringify(to.content.principles) ? ['Principles and trade-offs'] : []),
    ...(from.content.boundaries.join('\n') !== to.content.boundaries.join('\n') ? ['Boundaries and non-goals'] : []),
    ...(JSON.stringify(from.content.successMeasures) !== JSON.stringify(to.content.successMeasures) ? ['Success measures'] : []),
  ]
}

export default function StrategyBanner({ teamPath, detail, revision, sessions, pinnedOpenPlans, connected, busy, request, onReview }: {
  teamPath: string
  detail: StrategyDetail
  /** The newest revision in review. */
  revision: StrategyRevision
  sessions: Session[]
  /** Open plans pinned to a strategy revision, when the Plans list is loaded; approval opens their impact review. */
  pinnedOpenPlans: number | null
  connected: boolean
  busy: boolean
  request: (message: Parameters<SendClientMessage>[0], action: StrategyAction) => void
  onReview: () => void
}) {
  // One command id per revision shown (the host keys the banner by revision), so a retried Approve replays.
  const [commandId] = useState(() => newClientId())
  const approved = detail.strategy.currentApprovedRevision != null
    ? detail.revisions.find(entry => entry.revision === detail.strategy.currentApprovedRevision) ?? null : null
  const sections = changedSections(approved, revision)
  return <section role="region" aria-label={`Revision ${revision.revision} in review`} data-testid="strategy-banner"
    data-revision={revision.revision} className="border-b border-team-attention bg-team-panel px-3 py-2">
    <p className="font-medium">Revision {revision.revision} awaits review</p>
    <p className="text-sm text-team-text-2" data-testid="strategy-banner-proposer">Proposed by {actorLabel(revision.author, sessions)}</p>
    <p className="text-sm text-team-text-2" data-testid="strategy-banner-sections">
      Changes: {sections.length > 0 ? sections.join(', ') : 'no direction sections'}
    </p>
    <p className="text-sm text-team-text-2" data-testid="strategy-banner-impact">
      {pinnedOpenPlans === null ? 'Impact on plans: approval opens an impact review of the plans pinned to an earlier revision'
        : pinnedOpenPlans === 0 ? 'Impact on plans: no open plan is pinned to a strategy revision'
          : `Impact on plans: approval opens an impact review of ${pinnedOpenPlans} open plan${pinnedOpenPlans === 1 ? '' : 's'}`}
    </p>
    <div className="mt-2 flex gap-2">
      <button type="button" className="btn" data-testid="strategy-banner-review" onClick={onReview}>Review changes</button>
      <button type="button" className="btn btn-primary" data-testid="strategy-banner-approve" disabled={!connected || busy}
        onClick={() => request({
          type: 'strategy-approve', teamPath, requestId: newClientId(),
          revision: revision.revision, contentHash: revision.contentHash, commandId,
          expectedCurrentRevision: detail.strategy.currentApprovedRevision,
        }, 'approve')}>Approve</button>
    </div>
  </section>
}
