// Run by Bun from tests/e2e/team-mode.spec.ts against Playwright's disposable
// database: one approved plan whose Lead role is the `leads` group, and one
// ordinary decision card with two options asked by the lead on that plan —
// addressed to the owner, so it is a human-required item on Today. With
// `stopped`, the plan also gets a running execution whose one change stopped
// (`plan-stop`, Today's TD6 Retry). The live server owns every answer under test.
import { realpathSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { initDatabase } from '../../../src/server/db'
import { normalizePlanContent } from '../../../src/shared/plans'
import { DecisionService } from '../../../src/server/plans/decisions/DecisionService'
import { decisionHandlers } from '../../../src/server/plans/decisions/decisionTools'
import { DecisionStore } from '../../../src/server/plans/decisions/decisionStore'
import { ExecutionStore } from '../../../src/server/plans/execution/executionStore'
import { hashPlanRevision } from '../../../src/server/plans/planHash'
import { PlanStore } from '../../../src/server/plans/planStore'
import { ExecutionRevisionStore } from '../../../src/server/plans/revisionControl/executionRevisionStore'
import { TaskService } from '../../../src/server/team/TaskService'
import { TeamMailbox } from '../../../src/server/team/TeamMailbox'
import { AssignmentStore } from '../../../src/server/team/assignmentStore'
import type { AssignmentService } from '../../../src/server/team/AssignmentService'
import { MailboxStore } from '../../../src/server/team/mailboxStore'
import { TaskStore } from '../../../src/server/team/taskStore'
import { resolveTeam } from '../../../src/server/team/teamIdentity'
import { retryOnSqliteBusy } from '../../../src/server/__tests__/sqliteBusyRetry'

interface SeedRequest { repo: string; lead: string; title: string; question: string; options: string[]; stopped?: boolean }

async function main({ repo, lead, title, question, options, stopped = false }: SeedRequest) {
  const database = process.env.AGENTBOARD_DB_PATH
  const fixtureRoot = process.env.E2E_TMUX_TMPDIR
  const refusal = 'Team mode seed requires the isolated Playwright fixture database'
  if (!database || !fixtureRoot) throw new Error(refusal)
  const file = realpathSync(database)
  if (basename(file) !== 'agentboard.db' || dirname(file) !== realpathSync(fixtureRoot)) throw new Error(refusal)
  const team = await resolveTeam(repo)
  const sessions = initDatabase({ path: file })
  try {
    const { db } = sessions
    db.exec('PRAGMA busy_timeout = 5000')
    const plans = new PlanStore(db)
    const human = { kind: 'human', sessionId: null } as const
    const planId = await retryOnSqliteBusy(async () => plans.atomically(() => {
      const id = plans.insertPlan({ teamId: team.teamId, title, creator: human })
      const content = normalizePlanContent({
        goal: 'Answer a decision from a phone', roles: [{ group: 'leads', profiles: [] }], leadGroup: 'leads',
        changes: [{ change: 'phone-api', group: 'leads', dependsOn: [], acceptance: [], extraChecks: [], guidance: '' }],
      })
      const revision = plans.insertRevision(id, { content, contentHash: hashPlanRevision(content, null), pin: null, author: human })
      plans.setRevisionStatus(id, revision, 'approved')
      plans.setCurrentApproved(id, revision)
      return id
    }))
    const getSession = (id: string) => sessions.getChatSession(id) ?? undefined
    const mail = new MailboxStore(db)
    const taskStore = new TaskStore(db, mail, new AssignmentStore(db, mail))
    const decide = new DecisionService({
      db, decisions: new DecisionStore(db), plans, tasks: new TaskService(taskStore, { getSession, plans }), taskStore,
      mailbox: new TeamMailbox(mail, { getSession, tasks: taskStore }), getSession,
      publication: { executions: new ExecutionStore(db), revisions: new ExecutionRevisionStore(db) },
      assignments: {} as AssignmentService, planService: {} as ConstructorParameters<typeof DecisionService>[0]['planService'],
    })
    const card = await retryOnSqliteBusy(() => decisionHandlers(decide, lead).decision_ask({ question, options, plan_id: planId }))
    if (stopped) {
      // Inserted and stopped in one transaction, so the live server never sees the change waiting.
      const executions = new ExecutionStore(db)
      await retryOnSqliteBusy(async () => db.transaction(() => {
        const revision = plans.approvedRevision(planId)!.revision
        const execution = executions.insertExecution({ teamId: team.teamId, planId, revision, contentHash: 'fixture-hash',
          reportId: 'fixture-report', inputHash: 'fixture-input', landingMode: 'direct', baseBranch: 'master', baseCommit: 'abc',
          floor: { version: 1, map: {} }, maxParallel: 1, mergeMethod: 'merge', changes: [{ change: 'phone-api', landed: false }] })
        const row = executions.change(execution.id, 'phone-api')!
        executions.transition(execution.id, 'phone-api', { state: row.state, generation: row.generation }, { state: 'stopped', stopReason: 'ci-timeout' })
      }).immediate())
    }
    process.stdout.write(`TEAM_MODE_SEED ${JSON.stringify({ planId, cardId: card.card_id })}\n`)
  } finally { sessions.close() }
}

if (import.meta.main) await main(JSON.parse(await Bun.stdin.text()))
