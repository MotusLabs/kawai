// The read-only process workflow tool (process-workflow-observability,
// "Agent reads advice"): a lead reads the same recommendation, decisions,
// digests and experiments the human's Metrics snapshot carries, bound to its
// own team, and no tool on its server decides, links, records, stops, or
// applies anything.
import { expect, test } from 'bun:test'
import { MetricsReader } from '../metrics/computeMetrics'
import { RecommendationStore } from '../metrics/recommendations/store'
import { recommendationHandlers } from '../metrics/recommendations/tools'
import { ProcessWorkflow } from '../metrics/workflow/processWorkflow'
import { WORKFLOW_TOOL_NAMES, workflowHandlers } from '../metrics/workflow/workflowTools'
import { TEAM_ALLOWED_TOOLS } from '../team/mailboxTools'
import { advice, appendAssessment, seedRecommendation } from './helpers/workflowFixtures'
import { END, Seed, TEAM } from './metricsSeed'

const OTHER = '/other/.git'

// @covers: process-recommendations › Recommendations share the existing Metrics and report surfaces › Agent reads advice
test('a lead reads the same advice, decisions, and digests the human sees, and has no tool to approve or apply them', async () => {
  const s = new Seed()
  const now = () => END
  const store = new RecommendationStore(s.db, now)
  const workflow = new ProcessWorkflow({ db: s.db, metrics: new MetricsReader(s.db, now), advice: () => store, teams: () => [TEAM, OTHER], now })
  const rec = seedRecommendation(s.db, TEAM)
  appendAssessment(s.db, rec, advice('switch', ['codex']))
  const theirs = seedRecommendation(s.db, OTHER)
  appendAssessment(s.db, theirs, advice('wait'))
  workflow.decisions.decide(TEAM, { recommendationId: rec, assessmentVersion: 1, decision: 'accepted', commandId: 'k1' })
  workflow.digests.startup()
  const sessions: Record<string, string> = { 'chat-lead': TEAM, 'chat-other': OTHER }
  const teamOf = (id: string) => sessions[id] ?? null
  const tools = (id: string) => ({ ...workflowHandlers({ teamOf, workflow }, id), ...recommendationHandlers({ teamOf, store }, id) })

  const human = workflow.snapshot(TEAM, [store.get(TEAM, rec)!])
  const read = await tools('chat-lead').process_workflow_get({ recommendation_id: rec })
  expect(read.recommendation).toEqual(human.workflows[0])
  expect(read.recommendation!.current).toMatchObject({ decision: 'accepted', assessmentVersion: 1 })
  const { workflows: _workflows, ...humanRest } = human
  const { recommendation: _recommendation, ...readRest } = read
  expect(readRest).toEqual(humanRest)
  expect(await tools('chat-lead').process_recommendation_get({ id: rec })).toEqual(store.get(TEAM, rec)!)
  // Bound to the caller's team: another team's recommendation is unknown, and a teamless session reads nothing.
  await expect(tools('chat-lead').process_workflow_get({ recommendation_id: theirs })).rejects.toThrow(`Unknown recommendation "${theirs}" in your team.`)
  await expect(tools('chat-nobody').process_workflow_get({})).rejects.toThrow('belongs to no team')
  await expect(tools('chat-lead').process_workflow_get({ team_id: OTHER })).rejects.toThrow()
  // Read-only: the only workflow tool reads; nothing on the server decides or applies.
  expect([...WORKFLOW_TOOL_NAMES]).toEqual(['process_workflow_get'])
  expect(TEAM_ALLOWED_TOOLS.filter(name => /workflow|digest|experiment|advice|intervention|recommendation/.test(name)
    && /decide|approve|apply|accept|link|record|stop|complete|settings|switch/.test(name))).toEqual([])
  s.db.close()
})
