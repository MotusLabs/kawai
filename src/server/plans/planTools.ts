// Plan tools on the per-session `kawai-team` MCP server (durable-plans design
// D11). The registered surface is EXACTLY the tools below — read, create,
// draft, submit, and the Lead role's two delegated actions
// (plan-lead-delegation D7, D8): `plan_publish_operational` approves an
// inheriting revision and `plan_start` starts a revision, each only when the
// plan's own content grants it to the caller's group. There is no
// plan_approve, plan_withdraw, plan_close, or plan_reopen handler, and none
// may be added: the owner's approval and the lifecycle belong to the human in
// the Plans view, and PlanService refuses an agent caller on those paths as
// well. The two Lead actions reach the services composed beside this
// PlanService (`leadActionsOf`); built without them, the tools refuse and
// write nothing. Handlers bind the calling
// session id and strip unknown arguments, so a forged actor or team in the
// input never reaches the service; `plan_create` reads `canCreatePlans` from
// the caller's current group file at each call.
import { z } from 'zod'
import type { PlanService } from './PlanService'
import { revisionControlOf } from './revisionControl/revisionControlServices'
import { leadActionsOf } from './delegation/leadActions'

export const PLAN_TOOL_NAMES = ['plan_list', 'plan_get', 'plan_create', 'plan_save_draft', 'plan_submit_for_review', 'plan_publish_operational', 'plan_start'] as const

/** Every name an agent might reach for that must NOT exist (D11). */
export const PLAN_FORBIDDEN_TOOL_NAMES = ['plan_approve', 'plan_withdraw', 'plan_close', 'plan_reopen', 'plan_complete', 'plan_cancel', 'plan_discard_draft', 'plan_promote', 'plan_promotion_cancel', 'plan_cancel_promotion', 'integration_create', 'integration_fast_forward', 'integration_promote'] as const

export const planSchemas = {
  plan_list: z.object({ status: z.string().optional() }),
  plan_get: z.object({ plan_id: z.string().min(1) }),
  plan_create: z.object({ title: z.string().min(1), content: z.record(z.string(), z.unknown()).optional() }),
  plan_save_draft: z.object({
    plan_id: z.string().min(1),
    /** The template's content object; normalized server-side. */
    content: z.record(z.string(), z.unknown()),
    draft_id: z.string().optional(),
    expected_base_revision: z.number().int().nullable().optional(),
    expected_draft_hash: z.string().nullable().optional(),
  }),
  plan_submit_for_review: z.object({ plan_id: z.string().min(1), draft_id: z.string().optional() }),
  plan_publish_operational: z.object({
    plan_id: z.string().min(1), revision: z.number().int(), content_hash: z.string(), rationale: z.string(), command_id: z.string(),
  }),
  plan_start: z.object({ plan_id: z.string().min(1), revision: z.number().int(), content_hash: z.string(), command_id: z.string() }),
}

const unavailable = { ok: false as const, reason: 'unavailable' as const, message: 'This Kawai instance has no delegated plan actions wired; nothing was written.' }

export const planDescriptions: Record<(typeof PLAN_TOOL_NAMES)[number], string> = {
  plan_list: "List this team's plans with lifecycle (open/completed/cancelled), displayed state, approved revision, strategy pin, and linked-task count. Optional status filters by lifecycle or state (draft, ready, in-progress, awaiting-promotion, completed, cancelled).",
  plan_get: 'Read one plan in full: the record, every revision with content, hash, and strategy pin, the drafts, the event history, linked tasks, per-change progress of the approved revision, its executions, its integration branches with their candidates and promotions, and the owner\'s holds and pauses (each pause target\'s state, causes, holder, checkpoints, and decision). Only the owner places, releases, or extends a hold, pauses, or resolves a pause — no tool of yours can.',
  plan_create: 'Create a plan (only if your group sets canCreatePlans: true): a title and optional template content (goal, success criteria, non-goals, approach, alignment, changes, acceptance, checks, landing, roles, review group). Your draft holds the content; nothing is approved.',
  plan_save_draft: 'Save a plan draft (template content; structural faults are refused with every violation). Optional content.leadGroup names the plan\'s Lead role, one of its roles; unset, questions and fixes go to the owner. A change\'s optional fixes lists the fix or correction task ids (task-<uuid>, no repeats) it answers; one task may span several changes, and an id that is no fix or correction task of the plan only warns. Pass expected_draft_hash (and optionally expected_base_revision) from your last read: a mismatch writes nothing and returns the stored draft — reconcile, do not overwrite. Never changes an approved revision.',
  plan_submit_for_review: 'Submit your draft (or draft_id) as the next numbered revision in review, pinned to the team\'s current approved strategy revision. The revision inherits the approved one (inheritsFrom) when that revision delegates operationalRevisions and the draft changes only operational fields at the same strategy pin. Only the human approves other revisions, and withdraws, completes, cancels, or reopens a plan.',
  plan_publish_operational: 'Lead role only: approve an in-review revision that inherits from the current approved one (plan_get shows inheritsFrom), when that base revision names your group as leadGroup and delegates operationalRevisions. Give the revision, its content_hash, a rationale, and a stable command_id (a resend replays). Every approval precondition runs as for the human; a revision that inherits nothing is refused naming each non-operational field.',
  plan_start: 'Lead role only: start an execution of the current approved revision when that revision names your group as leadGroup and delegates start. Give the revision, its content_hash, and a stable command_id (a resend returns the execution it started). Every Start precondition runs as for the human. Stop, Retry, Apply, holds, pauses, and promotion stay the human\'s.',
}

export function planHandlers(plans: PlanService, sessionId: string) {
  // Identity is bound here, never taken from arguments (D11).
  const caller = { kind: 'agent' as const, sessionId }
  return {
    plan_list: async (input: unknown) => plans.list(caller, planSchemas.plan_list.parse(input).status),
    plan_get: async (input: unknown) => {
      // get refuses another team's plan first (DV4); the holds and pauses
      // are read-only here, from the one revision-control reader (D15).
      const detail = await plans.get(caller, planSchemas.plan_get.parse(input).plan_id)
      const control = revisionControlOf(plans)?.read(detail.plan.teamId, detail.plan.id)
      return control ? { ...detail, holds: control.holds, pauses: control.pauses } : detail
    },
    plan_create: async (input: unknown) => {
      const { title, content } = planSchemas.plan_create.parse(input)
      return plans.create(caller, { title, ...(content !== undefined ? { content } : {}) })
    },
    plan_save_draft: async (input: unknown) => {
      const parsed = planSchemas.plan_save_draft.parse(input)
      return plans.saveDraft(caller, {
        plan_id: parsed.plan_id,
        content: parsed.content,
        ...(parsed.draft_id !== undefined ? { draft_id: parsed.draft_id } : {}),
        ...(parsed.expected_base_revision !== undefined ? { expected_base_revision: parsed.expected_base_revision } : {}),
        ...(parsed.expected_draft_hash !== undefined ? { expected_draft_hash: parsed.expected_draft_hash } : {}),
      })
    },
    plan_submit_for_review: async (input: unknown) => {
      const { plan_id, draft_id } = planSchemas.plan_submit_for_review.parse(input)
      return plans.submit(caller, { plan_id, ...(draft_id !== undefined ? { draft_id } : {}) })
    },
    plan_publish_operational: async (input: unknown) => {
      const parsed = planSchemas.plan_publish_operational.parse(input)
      const actions = leadActionsOf(plans)
      if (!actions) return unavailable
      return actions.publish(sessionId, { planId: parsed.plan_id, revision: parsed.revision, contentHash: parsed.content_hash, rationale: parsed.rationale, commandId: parsed.command_id })
    },
    plan_start: async (input: unknown) => {
      const parsed = planSchemas.plan_start.parse(input)
      const actions = leadActionsOf(plans)
      if (!actions) return unavailable
      return actions.start(sessionId, { planId: parsed.plan_id, revision: parsed.revision, contentHash: parsed.content_hash, commandId: parsed.command_id })
    },
  }
}
