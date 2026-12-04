// Run by Bun from the team mode specs against Playwright's disposable
// database (team-workspace-redesign 3.6–3.7, AX1): task rows the SDK-free
// fixture agents cannot produce, written with the server's own stores.
// - `rounds`: a human-created task (new, or `taskId`) gains that many
//   submitted results, each with failing review findings — the rework rounds
//   `workspaceRead` counts, so at the default threshold of 3 the task raises
//   `rework-stuck` through the real attention sources.
// - `acceptance`: a human-created task with one agent result and no findings,
//   so the human accepts it (`pending-acceptance`).
// Prints `TEAM_TASK_SEED {"taskId":…}`.
import { realpathSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { initDatabase } from '../../../src/server/db'
import { AssignmentStore } from '../../../src/server/team/assignmentStore'
import { MailboxStore } from '../../../src/server/team/mailboxStore'
import { TaskStore } from '../../../src/server/team/taskStore'
import { resolveTeam } from '../../../src/server/team/teamIdentity'
import { retryOnSqliteBusy } from '../../../src/server/__tests__/sqliteBusyRetry'

interface SeedRequest {
  repo: string
  /** The submitting agent session of every seeded result. */
  session: string
  title?: string
  taskId?: string
  rounds?: number
  acceptance?: boolean
}

async function main({ repo, session, title, taskId, rounds = 0, acceptance = false }: SeedRequest) {
  const database = process.env.AGENTBOARD_DB_PATH
  const fixtureRoot = process.env.E2E_TMUX_TMPDIR
  const refusal = 'Team task seed requires the isolated Playwright fixture database'
  if (!database || !fixtureRoot) throw new Error(refusal)
  const file = realpathSync(database)
  if (basename(file) !== 'agentboard.db' || dirname(file) !== realpathSync(fixtureRoot)) throw new Error(refusal)
  const { teamId } = await resolveTeam(repo)
  const sessions = initDatabase({ path: file })
  try {
    const { db } = sessions
    db.exec('PRAGMA busy_timeout = 5000')
    const mail = new MailboxStore(db)
    const store = new TaskStore(db, mail, new AssignmentStore(db, mail))
    const human = { kind: 'human', sessionId: null } as const
    // One immediate transaction: the live server must never read a half-seeded task.
    const id = await retryOnSqliteBusy(async () => db.transaction(() => {
      const task = taskId ? store.get(taskId)! : store.create({ teamId, title: title ?? 'Seeded task', direction: 'Seeded by the team mode spec', creator: human })
      const submit = () => store.results.insert({ teamId, taskId: task.id, summary: 'Seeded result', commit: null, diff: null, worktree: null,
        tests: [], limitations: null, taskRevision: task.revision, submittedBy: { kind: 'agent', sessionId: session } })
      for (let round = 0; round < rounds; round++) {
        const result = submit()
        store.results.insertFindings({ teamId, taskId: task.id, resultId: result.id, handoffId: null, kind: 'review', verdict: 'fail',
          findings: `Round ${round + 1}: not yet`, author: { kind: 'agent', sessionId: session } })
      }
      if (acceptance) submit()
      return task.id
    }).immediate())
    process.stdout.write(`TEAM_TASK_SEED ${JSON.stringify({ taskId: id })}\n`)
  } finally { sessions.close() }
}

if (import.meta.main) await main(JSON.parse(await Bun.stdin.text()))
