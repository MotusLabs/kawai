// Plan delivery (plan-completes-on-promotion D1): whether a plan's work is
// delivered (complete it now), awaiting promotion (stay open), or neither.
// One pure derivation that the displayed state, both completion triggers, and
// the Complete reason rule read through the server's `planDeliveryOf`, so no
// two readers disagree. A `direct` last execution delivers on landing; an
// `integration-branch` one only once no landed candidate on any of the plan's
// integration branches is unpromoted. Nothing here is stored.
import type { PlanLifecycle } from './plans'

export type PlanDelivery = 'none' | 'awaiting-promotion' | 'delivered'

/** The plan's last execution, as the derivation reads it: `done` is a finished, completed execution. */
export interface DeliveryExecution {
  state: 'running' | 'stopped' | 'done'
  revision: number
  /** The execution's landing mode: only `integration-branch` waits for promotion. */
  landingMode: string
}

export interface PlanDeliveryInput {
  lifecycle: PlanLifecycle
  currentApprovedRevision: number | null
  /** The plan's last execution (`latestForPlan`); null when it never started one. */
  last: DeliveryExecution | null
  /** Whether a landed increment on any of the plan's integration branches is above its promoted `seq`. */
  unpromoted: boolean
}

/** Table T1–T8 with T3u of the design's acceptance oracles. */
export function planDelivery(input: PlanDeliveryInput): PlanDelivery {
  if (input.lifecycle !== 'open') return 'none' // T1
  if (input.currentApprovedRevision === null) return 'none' // T2
  const last = input.last
  if (last === null || last.state !== 'done') return 'none' // T6, T7
  if (last.revision !== input.currentApprovedRevision) return 'none' // T8
  if (last.landingMode !== 'integration-branch') return 'delivered' // T3, T3u
  return input.unpromoted ? 'awaiting-promotion' : 'delivered' // T4, T5
}

/** One integration branch with landed work no merged promotion carried, and its promotion target. */
export interface UnpromotedBranch {
  branch: string
  targetBranch: string
}

/** The server reader's answer (D1): the delivery, the last execution's id, and the unpromoted branches. */
export interface PlanDeliveryReading {
  delivery: PlanDelivery
  executionId: string | null
  unpromoted: UnpromotedBranch[]
}

/** The reading of a store with no reader set: today's states (D1). */
export function noDelivery(): PlanDeliveryReading {
  return { delivery: 'none', executionId: null, unpromoted: [] }
}
