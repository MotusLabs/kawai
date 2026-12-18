// team-pending-feedback oracle W8 and rows W1a–W1c (design.md D6, table W):
// the real `StrategyConnections` over a fresh database — reached through
// `ChatConnections`, which routes strategy frames to it, as in production —
// by one connection that collects its frames in order. The server test reads
// the answers and the decision rows; the client tests feed the same frames
// to the real protocol router, so "one decision row" is counted in the
// database the frames really wrote.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ChatSessionManager } from '../../chat/ChatSessionManager'
import type { SessionDatabase } from '../../db'
import { ChatConnections } from '../../chat/ChatConnections'
import { StrategyService } from '../../strategy/StrategyService'
import { StrategyStore } from '../../strategy/strategyStore'
import { ImpactService } from '../../strategy/ImpactService'
import { ImpactStore } from '../../strategy/impactStore'
import { PlanStore } from '../../plans/planStore'
import { MailboxStore } from '../../team/mailboxStore'
import type { ClientMessage, ServerMessage } from '../../../shared/types'
import { freshTestDatabase } from './testDatabase'

/** The team path the seam answers; its client view uses the same key. */
export const SEAM_TEAM_PATH = '/repo'

export interface StrategyWithdrawSeam {
  /** Every frame the connection received, in order. */
  messages: ServerMessage[]
  /** One client frame to the real handler, which answers it and pushes what it changed. */
  send: (message: ClientMessage) => Promise<void>
  /** Save the human's draft and submit it: a new revision in review. */
  submitRevision: () => Promise<number>
  /** The withdrawal decisions recorded for `revision`, read from the database. */
  withdrawDecisions: (revision: number) => number
  /** The newest frame of `type`. */
  last: <T extends ServerMessage['type']>(type: T) => Extract<ServerMessage, { type: T }> | undefined
  close: () => void
}

export async function openStrategyWithdrawSeam(): Promise<StrategyWithdrawSeam> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-strategy-withdraw-'))
  let db: SessionDatabase
  try {
    db = freshTestDatabase(path.join(dir, 'db.sqlite'))
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  }
  const strategies = new StrategyService(new StrategyStore(db.db), { getSession: () => undefined })
  const messages: ServerMessage[] = []
  const connection = { send: (message: ServerMessage) => { messages.push(message) } }
  const manager = {
    whenRestored: () => Promise.resolve(),
    teamScopes: { resolve: async (teamPath: string) => teamPath === SEAM_TEAM_PATH ? { teamId: 'team', groupsRoot: dir } : undefined },
    strategies,
    impact: new ImpactService(new ImpactStore(db.db), {
      strategies: strategies.store, plans: new PlanStore(db.db), mail: new MailboxStore(db.db), getSession: () => undefined,
    }),
  } as unknown as ChatSessionManager
  const connections = new ChatConnections(manager)
  strategies.store.subscribe(strategy => {
    const teamId = strategy.repoBindings.find(binding => binding.kind === 'team')?.root
    if (teamId) connections.publishStrategies(teamId)
  })
  const send = async (message: ClientMessage) => {
    if (!message.type.startsWith('strategy-')) throw new Error(`Not a strategy frame: ${message.type}`)
    await connections.handle(connection, message)
  }
  const last = <T extends ServerMessage['type']>(type: T) =>
    messages.filter((message): message is Extract<ServerMessage, { type: T }> => message.type === type).at(-1)
  let seeds = 0
  const submitRevision = async () => {
    // No record before the first save: the human's first save captures it.
    const strategyId = strategies.store.forTeam('team')?.id ?? null
    const expectedDraftHash = strategyId === null ? null : strategies.store.getDraft(strategyId, 'human')?.contentHash ?? null
    const saveId = `seed-save-${++seeds}`
    const submitId = `seed-submit-${seeds}`
    await send({ type: 'strategy-save-draft', teamPath: SEAM_TEAM_PATH, requestId: saveId,
      productId: 'kawai', title: 'Kawai', content: { purpose: 'Seam revision' }, expectedDraftHash })
    const saved = last('strategy-result')
    if (saved?.type !== 'strategy-result' || saved.requestId !== saveId || saved.error !== undefined) {
      throw new Error(`The seam's draft save was refused: ${JSON.stringify(saved)}`)
    }
    await send({ type: 'strategy-submit', teamPath: SEAM_TEAM_PATH, requestId: submitId })
    const submitted = last('strategy-result')
    if (submitted?.type !== 'strategy-result' || submitted.requestId !== submitId || submitted.revision === undefined) {
      throw new Error(`The seam's submit was refused: ${JSON.stringify(submitted)}`)
    }
    return submitted.revision.revision
  }
  return {
    messages, send, submitRevision, last,
    withdrawDecisions: revision => (db.db.prepare(
      "SELECT COUNT(*) AS n FROM strategy_decisions WHERE decision = 'withdraw' AND revision = ?").get(revision) as { n: number }).n,
    close: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) },
  }
}
