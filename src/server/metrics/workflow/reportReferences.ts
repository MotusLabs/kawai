// A report's references (process-workflow-observability 6.3, process-reports
// "Reports reference immutable recommendation assessments" and
// "Recommendation updates preserve proposal decisions"). A reporting agent
// may cite its team's recommendation assessments, digests, and existing
// process proposals. An assessment reference binds to one version, the
// current one at submission unless an earlier one is named; it is read back
// as that frozen version beside the recommendation's newest one, so a later
// withdrawal never rewrites the report. A proposal reference cites an
// earlier proposal, typically to revise its predicted benefit, instead of
// proposing the same action again: the cited proposal keeps its decision and
// implementation links, read live. An unknown or other-team reference
// refuses the whole submission and nothing is written. References grant no
// execution or approval right.
import type { Database } from 'bun:sqlite'
import type { ReportReference, ReportReferenceInput } from '../../../shared/processReports'
import type { ProcessAssessment } from '../../../shared/processRecommendations'
import { RecommendationStore } from '../recommendations/store'

export const MAX_REPORT_REFERENCES = 20

export type ReferenceInsert =
  | { kind: 'assessment'; id: string; version: number }
  | { kind: 'digest'; id: string }
  | { kind: 'proposal'; id: string }

type Row = Record<string, unknown>

/** Validates every reference against the caller's team; the first problem refuses the submission. */
export function parseReferences(db: Database, teamId: string, inputs: readonly ReportReferenceInput[] | undefined): ReferenceInsert[] {
  const list = inputs ?? []
  if (list.length > MAX_REPORT_REFERENCES) throw new Error(`A report cites at most ${MAX_REPORT_REFERENCES} references. Nothing was written.`)
  const advice = new RecommendationStore(db)
  return list.map((input, index) => {
    const at = `Reference ${index + 1}`
    const named = [input.recommendation_id, input.digest_id, input.proposal_id].filter(v => v !== undefined && v !== null)
    if (named.length !== 1) throw new Error(`${at}: name exactly one of recommendation_id, digest_id, or proposal_id. Nothing was written.`)
    if (input.recommendation_id) {
      const rec = advice.get(teamId, input.recommendation_id)
      if (!rec) throw new Error(`${at}: unknown recommendation of this team: ${input.recommendation_id}. Nothing was written.`)
      const current = rec.assessments.at(-1)?.version ?? 0
      const version = input.version ?? current
      if (!rec.assessments.some(a => a.version === version)) {
        throw new Error(`${at}: recommendation ${rec.id} has no assessment version ${version}; the current version is ${current}. Nothing was written.`)
      }
      return { kind: 'assessment', id: rec.id, version }
    }
    if (input.version !== undefined) throw new Error(`${at}: version applies only to a recommendation. Nothing was written.`)
    if (input.digest_id) {
      if (!db.prepare('SELECT 1 FROM process_digests WHERE id = ? AND team_id = ?').get(input.digest_id, teamId)) {
        throw new Error(`${at}: unknown digest of this team: ${input.digest_id}. Nothing was written.`)
      }
      return { kind: 'digest', id: input.digest_id }
    }
    if (!db.prepare('SELECT 1 FROM process_proposals WHERE id = ? AND team_id = ?').get(input.proposal_id!, teamId)) {
      throw new Error(`${at}: unknown proposal of this team: ${input.proposal_id}. Nothing was written.`)
    }
    return { kind: 'proposal', id: input.proposal_id! }
  })
}

/** Writes the references inside the report's own transaction. */
export function insertReferences(db: Database, reportId: string, references: readonly ReferenceInsert[]): void {
  const insert = db.prepare(`INSERT INTO process_report_references (report_id, ordinal, ref_kind, ref_id, recommendation_id, assessment_version)
    VALUES (?, ?, ?, ?, ?, ?)`)
  references.forEach((ref, ordinal) => {
    insert.run(reportId, ordinal, ref.kind, ref.id, ref.kind === 'assessment' ? ref.id : null, ref.kind === 'assessment' ? ref.version : null)
  })
}

/**
 * A report's references as read now: assessments frozen at their version
 * with the recommendation's newest, digests by date, and proposals through
 * `proposal(id)`, which reads the cited proposal's live decision and link.
 */
export function readReferences(db: Database, teamId: string, reportId: string,
  proposal: (id: string) => Extract<ReportReference, { kind: 'proposal' }>['proposal'] | null): ReportReference[] {
  const rows = db.prepare('SELECT * FROM process_report_references WHERE report_id = ? ORDER BY ordinal').all(reportId) as Row[]
  if (rows.length === 0) return []
  const advice = new RecommendationStore(db)
  return rows.flatMap((row): ReportReference[] => {
    const id = String(row.ref_id)
    if (row.ref_kind === 'assessment') {
      const rec = advice.get(teamId, id)
      const frozen = rec?.assessments.find(a => a.version === Number(row.assessment_version))
      if (!rec || !frozen) return []
      const newest = rec.assessments.at(-1) as ProcessAssessment
      return [{ kind: 'assessment', recommendationId: id, recommendationKind: rec.kind, version: frozen.version, assessment: frozen,
        currentVersion: newest.version, currentState: newest.state }]
    }
    if (row.ref_kind === 'digest') {
      const digest = db.prepare('SELECT local_date, kind FROM process_digests WHERE id = ? AND team_id = ?').get(id, teamId) as Row | null
      return digest ? [{ kind: 'digest', digestId: id, localDate: String(digest.local_date), digestKind: String(digest.kind) as 'scheduled' | 'catch-up' }] : []
    }
    const read = proposal(id)
    return read ? [{ kind: 'proposal', proposalId: id, proposal: read }] : []
  })
}
