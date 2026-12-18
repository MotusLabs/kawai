// team-pending-feedback oracle W8 (design.md D6, table W): the server replays
// a Withdraw resent under the command id it already decided with, and a new
// id on a revision already withdrawn is refused. The rows run against the
// real `StrategyConnections` over a fresh database (`strategyWithdrawSeam`),
// and "one decision row" is counted in that database.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { SEAM_TEAM_PATH, openStrategyWithdrawSeam, type StrategyWithdrawSeam } from './helpers/strategyWithdrawSeam'

let seam: StrategyWithdrawSeam
beforeAll(async () => { seam = await openStrategyWithdrawSeam() })
afterAll(() => seam.close())

/** Withdraw `revision` with `commandId`; the connection's answer to exactly that request. */
const withdraw = async (requestId: string, revision: number, commandId: string) => {
  await seam.send({ type: 'strategy-withdraw', teamPath: SEAM_TEAM_PATH, requestId, revision, commandId })
  const answer = seam.messages.filter(message => message.type === 'strategy-result' && message.requestId === requestId).at(-1)
  if (answer?.type !== 'strategy-result') throw new Error(`No strategy-result answered ${requestId}`)
  return answer
}

// @covers: team-command-feedback › Withdraw and reference Add reuse one armed command id › A same-key Withdraw replays at the server
test('W8: strategy-withdraw for N with K, then again with K, answers success both times with one decision row; K′ after that answers "Revision N is already withdrawn"', async () => {
  const n = await seam.submitRevision()
  const rows = [
    { step: 'withdraw N with K', commandId: 'K', error: null, decisions: 1 },
    { step: 'withdraw N again with K', commandId: 'K', error: null, decisions: 1 },
    { step: 'withdraw N with K′', commandId: 'K2', error: `Revision ${n} is already withdrawn`, decisions: 1 },
  ]
  for (const [index, row] of rows.entries()) {
    const answer = await withdraw(`w8-${index}`, n, row.commandId)
    // "Success" is a result without `error`, whether it committed or replayed.
    expect({ step: row.step, requestId: answer.requestId, error: answer.error ?? null }).toEqual({
      step: row.step, requestId: `w8-${index}`, error: row.error,
    })
    expect({ step: row.step, decisions: seam.withdrawDecisions(n) }).toEqual({ step: row.step, decisions: row.decisions })
  }
})
