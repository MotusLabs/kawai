// updateMerge.ts - the branch update Kawai merges itself when the team lists
// trailers (update-merge-trailers D1-D3). GitHub's update-branch takes no
// commit message, so a team whose commits must carry a trailer (for example
// `Model-Vendor: none`) gets the same merge through GitHub's merges API with
// GitHub's subject, a blank line, and the trailers. A trailer is one
// `Token: value` line, the form `git interpret-trailers` reads, so a setting
// can never add a second paragraph or a header.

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

/** The trailer fields an effect's command carries, or null when it carries none (an older command, or a team without trailers). */
export function commandUpdateMerge(command: Record<string, unknown>): UpdateMergeFields | null {
  const trailers = Array.isArray(command.trailers) ? command.trailers.filter(isUpdateMergeTrailer) : []
  const branch = typeof command.branch === 'string' ? command.branch : ''
  const baseBranch = typeof command.baseBranch === 'string' ? command.baseBranch : ''
  if (trailers.length === 0 || branch === '' || baseBranch === '') return null
  return { branch, baseBranch, trailers }
}
