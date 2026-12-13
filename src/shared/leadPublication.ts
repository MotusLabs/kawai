// The Lead bounds (plan-lead-task-publication design D2): what a plan's Lead
// role may change when it publishes a revision of a task Kawai created. Pure
// and SDK-independent, so the server checks it and a client may preview it.
// Compared with the revision it replaces, a Lead publication keeps the task's
// acceptance criteria and the contract's Acceptance, Invariants, and Excluded
// parts identical (same ids, same order, same text) and keeps every
// Verification clause id; it may change the direction and Scope, edit a
// Verification clause's text, and add Verification clauses. A contract
// supplied where the base has none counts each of its A, I, and X clauses as
// added. Violations come in part order (acceptance criteria, A, I, V, X) and,
// within a part, in the base's clause order followed by added clauses in the
// new contract's order, so the refusal text is deterministic.
import type { ContractClause, ImplementationContract } from './implementationContract'

export type LeadViolationKind = 'added' | 'removed' | 'edited' | 'moved' | 'changed'

export interface LeadViolation {
  /** A clause id, or `acceptance criteria` for the task's acceptance text. */
  subject: string
  kind: LeadViolationKind
}

export interface LeadBoundsBase {
  /** The current revision's stored acceptance criteria (already normalized). */
  acceptance: string | null
  contract: ImplementationContract | null
}

export interface LeadBoundsNext {
  /** Omitted (undefined) carries the base's acceptance criteria forward. */
  acceptance?: string | null
  /** Omitted (undefined) carries the base's contract forward. */
  contract?: ImplementationContract
}

/** The store's normalization of acceptance text: trimmed, blank as null. */
export function normalizeAcceptance(value: string | null | undefined): string | null {
  return value?.trim() ? value.trim() : null
}

const FROZEN_PARTS = ['acceptance', 'invariants'] as const

/** Every way `next` leaves the Lead bounds of `base`; empty when it stays inside them. */
export function leadBoundsViolations(base: LeadBoundsBase, next: LeadBoundsNext): LeadViolation[] {
  const violations: LeadViolation[] = []
  if (next.acceptance !== undefined && normalizeAcceptance(next.acceptance) !== normalizeAcceptance(base.acceptance)) {
    violations.push({ subject: 'acceptance criteria', kind: 'changed' })
  }
  if (next.contract === undefined) return violations
  const before = base.contract
  const after = next.contract
  for (const part of FROZEN_PARTS) violations.push(...frozenPart(before?.[part] ?? [], after[part]))
  violations.push(...verificationPart(before?.verification ?? [], after.verification))
  violations.push(...frozenPart(before?.excluded ?? [], after.excluded))
  return violations
}

/** A part that must stay identical: every added, removed, edited, or moved clause. */
function frozenPart(before: readonly ContractClause[], after: readonly ContractClause[]): LeadViolation[] {
  const out: LeadViolation[] = []
  const afterIndex = new Map(after.map((clause, index) => [clause.id, index]))
  const beforeIds = new Set(before.map(clause => clause.id))
  before.forEach((clause, index) => {
    const at = afterIndex.get(clause.id)
    if (at === undefined) out.push({ subject: clause.id, kind: 'removed' })
    else if (after[at]!.text !== clause.text) out.push({ subject: clause.id, kind: 'edited' })
    else if (at !== index) out.push({ subject: clause.id, kind: 'moved' })
  })
  for (const clause of after) if (!beforeIds.has(clause.id)) out.push({ subject: clause.id, kind: 'added' })
  return out
}

/** Verification: text and additions are free; only a removed id leaves the bounds. */
function verificationPart(before: readonly ContractClause[], after: readonly ContractClause[]): LeadViolation[] {
  const ids = new Set(after.map(clause => clause.id))
  return before.filter(clause => !ids.has(clause.id)).map(clause => ({ subject: clause.id, kind: 'removed' as const }))
}

/** `A1 edited, V2 removed` — the refusal's list. */
export function describeViolations(violations: readonly LeadViolation[]): string {
  return violations.map(violation => `${violation.subject} ${violation.kind}`).join(', ')
}

/** The refusal text (D2): every violation, nothing published, and the review paths. */
export function leadBoundsRefusal(violations: readonly LeadViolation[]): string {
  return 'A Lead publication may change the direction, Scope, and Verification text, and add Verification clauses; '
    + `it changed: ${describeViolations(violations)}. Nothing was published. `
    + 'Prepare it with task_request_publication for human review (with permission to author task directions); '
    + 'the original requester of an eligible notifying handoff on a persisted plan-change task that routes to the plan owner '
    + 'may also pass publication_handoff_id to decision_ask, while fix and correction tasks use the task\'s Publication handoff panel.'
}
