// updateMerge.ts - the branch update Kawai merges itself when the team lists
// trailers (update-merge-trailers D1-D3). GitHub's update-branch takes no
// commit message, so a team whose commits must carry a trailer (for example
// `Model-Vendor: none`) gets the same merge through GitHub's merges API with
// GitHub's subject, a blank line, and the trailers. A trailer is one
// `Token: value` line, the form `git interpret-trailers` reads, so a setting
// can never add a second paragraph or a header.

import type { LandingAdapters } from '../execution/executionLanding'
import type { EffectAdapter, EffectCallResult } from '../execution/effects'
import type { GhCommandOptions } from './ghCommand'
import { ghMergeBranch } from './github'

/** At most this many trailers; a longer list is malformed (D1). */
export const MAX_UPDATE_MERGE_TRAILERS = 8

const TRAILER = /^[A-Za-z0-9][A-Za-z0-9-]*: \S[^\r\n]*$/

/** One git trailer line: a token of letters, digits and dashes, `: `, and a one-line value of at most 200 characters. */
export function isUpdateMergeTrailer(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200 && TRAILER.test(value)
}

/** GitHub's update-branch subject for merging `baseBranch` into `branch`, then a blank line and the trailers (D2). */
export function updateMergeMessage(baseBranch: string, branch: string, trailers: readonly string[]): string {
  const subject = `Merge branch '${baseBranch}' into ${branch}`
  return trailers.length === 0 ? subject : `${subject}\n\n${trailers.join('\n')}`
}

/** The update-branch command's trailer fields. */
export interface UpdateMergeFields {
  branch: string
  baseBranch: string
  trailers: string[]
}

/**
 * The fields an update-branch command carries when the team lists trailers
 * (D2). With no trailers, or no known branch, there are none, so the command
 * and the effect's identity stay what they were before trailers existed.
 */
export function updateMergeFields(trailers: readonly string[], branch: string | null, baseBranch: string): UpdateMergeFields | Record<string, never> {
  if (trailers.length === 0 || branch === null || branch === '' || baseBranch === '') return {}
  return { branch, baseBranch, trailers: [...trailers] }
}

/** Read the persisted trailer fields. A missing or malformed field selects the legacy update. */
export function commandUpdateMerge(command: Record<string, unknown>): UpdateMergeFields | null {
  const branch = typeof command.branch === 'string' ? command.branch : ''
  const baseBranch = typeof command.baseBranch === 'string' ? command.baseBranch : ''
  const trailers = command.trailers
  if (branch === '' || baseBranch === '' || !Array.isArray(trailers)
    || trailers.length === 0 || trailers.length > MAX_UPDATE_MERGE_TRAILERS || !trailers.every(isUpdateMergeTrailer)) return null
  return { branch, baseBranch, trailers: [...trailers] }
}

/** Bring a pull request up to date through the route recorded in its effect. */
export function updateBranchAdapter(adapters: LandingAdapters, ghOptions?: GhCommandOptions): EffectAdapter {
  return {
    async call({ command }): Promise<EffectCallResult> {
      const repo = String(command.repo ?? '')
      const pr = Number(command.pr ?? 0)
      const head = String(command.head ?? '')
      const trailered = commandUpdateMerge(command)
      if (trailered !== null) return mergeWithTrailers(adapters, { repo, pr, head, ...trailered }, ghOptions)
      const result = await adapters.updateBranch(repo, pr, head, ghOptions)
      // A conflict or moved pin settles as a refused update (D13).
      if (!result.ok && 'httpStatus' in result.error && result.error.httpStatus === 422) {
        return { ok: true, outcome: { requested: false, conflict: true, head, message: result.error.message } }
      }
      if (!result.ok) return { ok: false, error: result.error }
      return { ok: true, outcome: { requested: true, head } }
    },
  }
}

/** Preflight the persisted pin before sending a trailer merge. Settlement proves the observed parents and tree. */
async function mergeWithTrailers(adapters: LandingAdapters, update: { repo: string; pr: number; head: string } & UpdateMergeFields, ghOptions?: GhCommandOptions): Promise<EffectCallResult> {
  const { repo, pr, head } = update
  const view = await adapters.prView(repo, pr, ghOptions)
  if (!view.ok) return { ok: false, error: view.error }
  if (view.data.state !== 'OPEN') {
    return { ok: true, outcome: { requested: false, conflict: true, head, message: `the pull request is ${view.data.state.toLowerCase()}` } }
  }
  if (view.data.headRefOid !== head) {
    return { ok: true, outcome: { requested: false, conflict: true, head, message: `the pull request's head is ${view.data.headRefOid}, not the reviewed ${head}` } }
  }
  const merge = adapters.mergeBranch ?? ghMergeBranch
  const result = await merge(repo, update.branch, update.baseBranch, updateMergeMessage(update.baseBranch, update.branch, update.trailers), ghOptions)
  if (!result.ok && 'httpStatus' in result.error && result.error.httpStatus === 409) {
    return { ok: true, outcome: { requested: false, conflict: true, head, message: result.error.message } }
  }
  if (!result.ok) return { ok: false, error: result.error }
  return { ok: true, outcome: { requested: true, head } }
}
