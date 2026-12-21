// Seed one task with a result requiring an acceptance reason and a holder
// awaiting notification of a published revision.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export function seedPendingTask(root: string, sessionId: string): { taskId: string; resultId: string } {
  const dbPath = process.env.KAWAI_DB_PATH
  if (!process.env.E2E_TMUX_TMPDIR || dbPath !== join(process.env.E2E_TMUX_TMPDIR, 'kawai.db')) {
    throw new Error('Task seeding requires the Playwright fixture database')
  }
  return JSON.parse(execFileSync('bun', ['-e', `
    import { Database } from 'bun:sqlite'
    import { AssignmentStore } from './src/server/team/assignmentStore'
    import { MailboxStore } from './src/server/team/mailboxStore'
    import { TaskStore } from './src/server/team/taskStore'
    import { resolveTeam } from './src/server/team/teamIdentity'
    import { retryOnSqliteBusy } from './src/server/__tests__/sqliteBusyRetry'

    const { dbPath, root, sessionId } = JSON.parse(await Bun.stdin.text())
    const { teamId } = await resolveTeam(root)
    const db = new Database(dbPath)
    db.exec('PRAGMA busy_timeout = 5000')
    const mail = new MailboxStore(db)
    const assignments = new AssignmentStore(db, mail)
    const tasks = new TaskStore(db, mail, assignments)
    const creator = { kind: 'human', sessionId: null }
    const result = await retryOnSqliteBusy(() => db.transaction(() => {
      const task = tasks.create({ teamId, title: 'Export report', direction: 'Export a CSV report', creator })
      const instruction = 'Build the export'
      const message = mail.enqueue({ teamId, originPath: root, fromKind: 'human', fromSession: null, fromGroup: null,
        toKind: 'session', toId: sessionId, body: instruction, taskId: task.id })
      assignments.insert({ teamId, taskId: task.id, requestKey: 'assignment-' + task.id, targetKind: 'session',
        targetId: sessionId, role: 'devs', instruction, creator, messageId: message.id })
      if (!mail.claim(message.id, sessionId) || !mail.markPushed(message.id) || !mail.markDelivered(message.id)) {
        throw new Error('Could not seed the task holder')
      }
      const result = tasks.results.insert({ teamId, taskId: task.id, summary: 'The CSV export is ready',
        commit: null, diff: null, worktree: null, tests: [], limitations: null, taskRevision: task.revision,
        submittedBy: { kind: 'agent', sessionId } })
      tasks.publish(task.id, { direction: 'Export a CSV report with headers', rationale: 'Include the header', notify: false }, creator)
      return { taskId: task.id, resultId: result.id }
    }).immediate())
    db.close()
    console.log(JSON.stringify(result))
  `], { cwd: process.cwd(), input: JSON.stringify({ dbPath, root, sessionId }), encoding: 'utf8' }))
}
