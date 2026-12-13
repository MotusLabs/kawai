// A held SessionMailbox can be reopened before its first dispatch pass.
// The fixture controls only the recipient transport and the clock.
import { expect, setSystemTime } from 'bun:test'
import type { Database } from 'bun:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatAgentDriver } from '../../chat/provider/driver'
import type { ChatPeerMessage, ChatUsageReport } from '../../../shared/chat'
import type { LimitEvent } from '../../../shared/routing'
import type { TeamMessage } from '../../../shared/team'
import type { ChatSessionRecord } from '../../db'
import { NULL_OWNERSHIP } from '../../plans/execution/executionOwnership'
import { type Receipt } from '../../team/receipt'
import { LimitOutcomes } from '../../team/routing/limitOutcomes'
import { SessionMailbox } from '../../team/sessionMailbox'
import { SessionTeams } from '../../team/sessionTeams'
import { schemaCopy, schemaDb } from '../schemaDb'

export const EVENT = Date.parse('2026-12-10T09:00:00.000Z')
export const RECEIPT = EVENT + 10 * 60_000
export const RESET = EVENT + 2 * 3_600_000
export const iso = (ms: number) => new Date(ms).toISOString()
export const at = (ms: number) => setSystemTime(new Date(ms))
export function availableUsage(now = RECEIPT, keys = ['seven_day']): ChatUsageReport {
  return { status: 'allowed', receivedAt: iso(now), windows: keys.map(key => ({ key, label: key, percentUsed: 0, resetsAt: null })) }
}

export async function cooldownMailbox(fileBacked = false, group = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-stored-cooldown-'))
  const file = path.join(root, 'sessions.db')
  if (group) {
    fs.mkdirSync(path.join(root, '.kawai/groups'), { recursive: true })
    fs.writeFileSync(path.join(root, '.kawai/groups/devs.md'), '---\nprofiles: [default]\nmax: 1\n---\nDevelop')
  }
  const deliveries: string[] = []
  const errors: unknown[] = []
  const changes: Array<{ message: TeamMessage; inTransaction: boolean }> = []
  const receipts = new Map<string, Receipt>()
  const records = new Map<string, ChatSessionRecord>()
  for (const id of ['holder', 'other']) records.set(id, {
    sessionId: id, name: id, projectPath: root, sdkSessionId: null, status: 'waiting',
    createdAt: iso(EVENT), lastActivityAt: iso(EVENT), claudeProfileId: id === 'holder' ? 'default' : 'glm',
    ...(group && id === 'holder' ? { groupId: 'devs' } : {}),
  })
  const teams = new SessionTeams({ homeDir: root })
  for (const id of records.keys()) await teams.track(id, root)
  const teamId = teams.teamOf('holder')!.teamId
  let blocked = false
  let prepare = async (_id: string) => {}
  let db = fileBacked ? schemaDb(file) : schemaCopy()

  function compose(db: Database) {
    return new SessionMailbox(db, {
      teams, records: () => records.values(), getRecord: id => records.get(id),
      available: record => !blocked && records.has(record.sessionId),
      getDriver: id => ({
        getPendingRequests: () => [],
        deliver(envelope: ChatPeerMessage) {
          const mail = runtime.mailbox.store.get(envelope.messageId)
          expect(mail).toMatchObject({ id: envelope.messageId, claimedBy: id, body: envelope.body })
          expect(mail?.toId).toBe(mail?.toKind === 'group' ? records.get(id)?.groupId : id)
          runtime.turnStarted(id, false)
          deliveries.push(envelope.messageId)
          receipts.set(envelope.messageId, 'found')
          records.get(id)!.status = 'working'
        },
      }) as unknown as ChatAgentDriver,
      prepare: id => prepare(id), restore: () => {}, watchReceipt: () => {}, archive: () => ({ ok: true }),
      hasLiveWorkers: () => false, hasRunningBackgroundTasks: () => false, transcriptFor: () => null,
      receiptFor: (_id, message) => receipts.get(message) ?? 'absent',
      homeDir: root, onError: error => errors.push(error), ownership: NULL_OWNERSHIP, onTaskResultWrite: () => {},
      onChange: (_team, message) => { if (message) changes.push({ message, inTransaction: db.inTransaction }) },
    })
  }

  at(EVENT)
  let runtime = compose(db)
  const store = () => runtime.mailbox.store
  const enqueue = (body: string, fields: Partial<Parameters<ReturnType<typeof store>['enqueue']>[0]> = {}) => store().enqueue({
    teamId, toKind: 'session', toId: 'holder', fromSession: 'other', fromGroup: null, originPath: root, body, ...fields,
  })
  const limit = (fields: Partial<LimitEvent> = {}) => runtime.limits.record({
    profileId: 'default', providerId: 'claude', window: 'seven_day', sessionId: 'holder', groupId: null,
    kind: 'rate_limit', final: true, status: 429, message: 'weekly', resetsAt: iso(RESET), ...fields,
  })
  return {
    teamId, records, errors, deliveries, receipts, changes,
    get db() { return db }, get runtime() { return runtime }, get store() { return store() },
    setBlocked: (isBlocked: boolean) => { blocked = isBlocked },
    setPrepare: (callback: typeof prepare) => { prepare = callback },
    enqueue, limit,
    recover(now = RECEIPT, keys?: string[]) {
      at(now)
      runtime.limits.recoverFromUsage('claude', availableUsage(now, keys), { kind: 'push', allowedBySource: true })
    },
    async workThatHitsLimit(progress: boolean, afterEvent?: (event: LimitEvent) => void) {
      // Drive the turn lifecycle directly for the write-side fault injection.
      // The production runtime on reopen owns reconciliation and dispatch.
      const outcomes = new LimitOutcomes(db, {
        store: store(), limits: runtime.limits, rules: { rule: () => undefined },
        getRecord: id => records.get(id), teamOf: () => teamId, groupOf: () => undefined,
        homeDir: root, taskTitle: () => null, onError: error => errors.push(error),
      })
      const work = enqueue('Existing work')
      store().claim(work.id, 'holder')
      store().markPushed(work.id)
      store().markDelivered(work.id)
      outcomes.delivered('holder', store().get(work.id)!)
      if (progress) outcomes.toolCall('holder', 'Edit', { file_path: 'fixture.ts' })
      const event = limit()
      afterEvent?.(event)
      await outcomes.turnEnded('holder', true)
      return { work: store().get(work.id)!, event }
    },
    async reopen() {
      if (!fileBacked) throw new Error('The fixture needs a file to reopen')
      runtime.close()
      await runtime.dispatcher.settled()
      db.close()
      db = schemaDb(file)
      runtime = compose(db)
    },
    async close() {
      runtime.close()
      await runtime.dispatcher.settled()
      db.close()
      setSystemTime()
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}
