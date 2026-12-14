// The pure delegation model (plan-lead-delegation D2–D5), shared by the
// server and the client: the operational diff between two revisions'
// contents, the inheritance rule a submission records, the product/delivery
// domain of an assessment item or report warning, and the one
// effective-decision function every reader of a revision's decisions goes
// through (invariant OP: no Lead decision outranks an owner decision on the
// same target, whatever its recency). SDK-free and side-effect free.
import { canonicalJson } from './productStrategy'
import type { PlanCheck, PlanContent, PlanStrategyPin } from './plans'
import { samePin } from './plans'

/** D2: whether an item is the owner's product judgement or a delivery fact the Lead may decide. */
export type ItemDomain = 'product' | 'delivery'
export const ITEM_DOMAINS: readonly ItemDomain[] = ['product', 'delivery']

/** D2: a stored value read as a domain; anything missing or unknown is `product`. */
export function domainOf(value: unknown): ItemDomain {
  return value === 'delivery' ? 'delivery' : 'product'
}

/** The assessment row shape the domain rules read (structural, so client rows fit). */
export interface DomainRow {
  id: string
  kind: 'alignment' | 'question' | 'finding'
  payload: unknown
}

/**
 * D2: an item's domain — a question's or finding's own `domain`, or for an
 * alignment row the `domain` of its condition at `index`. Missing or
 * unknown reads as `product`, as does an index past the conditions.
 */
export function itemDomain(row: DomainRow, index?: number): ItemDomain {
  const payload = (row.payload ?? {}) as { domain?: unknown; conditions?: Array<{ domain?: unknown }> }
  if (row.kind === 'alignment') {
    const condition = index === undefined || !Array.isArray(payload.conditions) ? undefined : payload.conditions[index]
    return domainOf(condition?.domain)
  }
  return domainOf(payload.domain)
}

/**
 * D2: a report warning's domain. A warning of the report's own checks
 * (overlap, claimed elsewhere, profile not shared) is `delivery`; a
 * `finding:<id>` warning takes its finding's domain, `product` when the
 * finding is not in the view.
 */
export function warningDomain(key: string, rows: readonly DomainRow[]): ItemDomain {
  if (!key.startsWith('finding:')) return 'delivery'
  const id = key.slice('finding:'.length)
  const finding = rows.find(row => row.id === id && row.kind === 'finding')
  return finding ? itemDomain(finding) : 'product'
}

// --- D3: owner precedence ---

/** Who recorded a decision: the owner, or a Lead session. Absent reads as the owner (rows from before the change). */
export type DecisionActor = { kind: 'human'; sessionId: null } | { kind: 'agent'; sessionId: string }

/** The decision fields the effective-decision rule reads. */
export interface PrecedenceDecision {
  target: string
  kind: string
  createdAt: string
  actor?: DecisionActor | { kind: 'human' | 'agent'; sessionId: string | null }
}

const isOwner = (decision: PrecedenceDecision): boolean => decision.actor === undefined || decision.actor.kind === 'human'

/**
 * D3's reader rule over one view, given in its total order (`created_at`,
 * then insertion): the newest owner decision on `target`, else the newest
 * Lead decision on it, else null. The view's order decides ties, so equal
 * timestamps keep insertion order.
 */
export function effectiveDecision<T extends PrecedenceDecision>(decisions: readonly T[], target: string): T | null {
  const ordered = decisions
    .filter(decision => decision.target === target)
    // Stable sort: ties keep the view's store order (created_at, rowid).
    .sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0))
  const owner = ordered.filter(isOwner).at(-1)
  return owner ?? ordered.filter(decision => !isOwner(decision)).at(-1) ?? null
}

/** Whether `target` is decided as `kind`: its effective decision exists, is that kind, and is no `revoke`. */
export function decidedAs(decisions: readonly PrecedenceDecision[], kind: string, target: string): boolean {
  const effective = effectiveDecision(decisions, target)
  return effective !== null && effective.kind === kind
}

/** D3's writer rule: whether any owner decision (any kind, `revoke` included) targets `target`. */
export function ownerDecided(decisions: readonly PrecedenceDecision[], target: string): boolean {
  return decisions.some(decision => decision.target === target && isOwner(decision))
}

// --- D5: the operational diff ---

const same = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b)

/** D5's check rule: every base check present by name with equal description and command; new names and order free. */
function checksKept(base: readonly PlanCheck[], next: readonly PlanCheck[]): boolean {
  return base.every(check => next.some(entry => entry.name === check.name && entry.description === check.description && entry.command === check.command))
}

/**
 * D5: the fields on which `next` departs from `base` beyond the operational
 * ones (roles and profiles, implementing and review groups, guidance, added
 * `dependsOn` edges, added checks), in the table's fixed order. Empty means
 * `next` differs only operationally. Both contents are normalized.
 */
export function operationalDiff(base: PlanContent, next: PlanContent): string[] {
  const violations: string[] = []
  for (const field of ['goal', 'successCriteria', 'nonGoals', 'approach', 'alignment'] as const) {
    if (!same(base[field], next[field])) violations.push(field)
  }
  const names = (content: PlanContent) => content.changes.map(change => change.change)
  if (!same(names(base), names(next))) violations.push('changes')
  for (const before of base.changes) {
    const after = next.changes.find(change => change.change === before.change)
    if (!after) continue
    const label = `changes[${before.change}]`
    if (!same(before.acceptance, after.acceptance)) violations.push(`${label}.acceptance`)
    if (!same(before.fixes ?? null, after.fixes ?? null)) violations.push(`${label}.fixes`)
    if (!before.dependsOn.every(edge => after.dependsOn.includes(edge))) violations.push(`${label}.dependsOn`)
    if (!checksKept(before.extraChecks, after.extraChecks)) violations.push(`${label}.extraChecks`)
  }
  if (!same(base.acceptanceRules, next.acceptanceRules)) violations.push('acceptanceRules')
  if (!checksKept(base.extraChecks, next.extraChecks)) violations.push('extraChecks')
  for (const field of ['landing', 'leadGroup', 'delegate'] as const) {
    if (!same(base[field] ?? null, next[field] ?? null)) violations.push(field)
  }
  return violations
}

// --- D4: inheritance ---

/** The current approved revision as inheritance reads it. */
export interface InheritanceBase {
  revision: number
  content: PlanContent
  pin: PlanStrategyPin | null
}

/**
 * D4: why a candidate would not inherit from the approved revision — the
 * missing grant, `pin` when the pins differ, then each operational-diff
 * violation. Empty means it inherits.
 */
export function inheritanceViolations(approved: InheritanceBase | null, candidate: PlanContent, pin: PlanStrategyPin | null): string[] {
  if (!approved) return ['no approved revision']
  return [
    ...(approved.content.delegate?.operationalRevisions === true ? [] : ['operationalRevisions not delegated']),
    ...(samePin(approved.pin, pin) ? [] : ['pin']),
    ...operationalDiff(approved.content, candidate),
  ]
}

/** D4: the revision a candidate inherits from — the approved one when it delegates, the pins match, and the diff is empty — else null. */
export function inheritanceOf(approved: InheritanceBase | null, candidate: PlanContent, pin: PlanStrategyPin | null): number | null {
  return approved && inheritanceViolations(approved, candidate, pin).length === 0 ? approved.revision : null
}
