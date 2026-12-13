import { expect, test } from 'bun:test'
import { propertyCases } from './helpers/propertyCases'
import { at, cooldownMailbox, EVENT, iso, RECEIPT, RESET } from './helpers/providerCooldownMailbox'

type Fixture = Awaited<ReturnType<typeof cooldownMailbox>>
const HOUR = 3_600_000
const saved = (f: Fixture, id: string) => f.db.query<{ recovered_at_ms: number | null }, [string]>(
  'SELECT recovered_at_ms FROM profile_limit_events WHERE id = ?',
).get(id)?.recovered_at_ms

// @covers: profile-limit-handling › Parked work resumes on the same agent › A durable recovery repairs a missed resume wake
test('a committed quota recovery advances the same waiting resume once after restart', async () => {
  const f = await cooldownMailbox(true)
  try {
    const { work, event } = await f.workThatHitsLimit(true)
    const resume = f.store.get(work.resumeMessageId!)!
    const history = f.store.events.forMessage(work.id)
    f.recover()
    expect(saved(f, event.id)).toBe(RECEIPT)
    expect(f.store.get(resume.id)?.deliverAt).toBe(iso(RESET))
    await f.reopen()
    expect(f.runtime.limits.cooldownAt('default', 'claude', RECEIPT - 1)).toBe(iso(RESET))
    expect(f.runtime.limits.cooldownAt('default', 'claude', RECEIPT)).toBeNull()
    f.runtime.start()
    // This is the held startup boundary after claims are reconciled. The
    // dispatcher has not reached its first asynchronous pass yet.
    expect(f.store.get(work.id), 'startup advances the persisted park before release').toEqual({ ...work, parkedUntil: iso(RECEIPT) })
    expect(f.store.get(resume.id)).toEqual({ ...resume, deliverAt: iso(RECEIPT) })
    expect(f.store.events.forMessage(work.id)).toEqual(history)
    expect(f.deliveries).toEqual([])
    await f.runtime.dispatcher.settled()
    expect(f.deliveries).toEqual([resume.id])
    expect(f.store.get(resume.id)).toMatchObject({ claimedBy: 'holder', pushedAt: iso(RECEIPT) })
    await f.reopen()
    f.runtime.start()
    await f.runtime.dispatcher.settled()
    expect(f.store.get(resume.id)?.state).toBe('delivered')
    expect(f.store.get(work.id)?.resumeMessageId).toBe(resume.id)
    expect(f.store.events.forMessage(work.id)).toEqual(history)
    expect(f.deliveries).toEqual([resume.id])
    expect(f.errors).toEqual([])
  } finally { await f.close() }
})

// @covers: profile-limit-handling › Recovered time windows keep their receipt cutoff › Recovery evidence survives restart
// @covers: profile-limit-handling › Recovered time windows keep their receipt cutoff › An event recorded before restart can recover
test('an upgraded or reopened limit can recover and its cutoff survives a second reopen', async () => {
  const f = await cooldownMailbox(true)
  try {
    const { work, event } = await f.workThatHitsLimit(true)
    // A legacy park still has the schedule but lacks evidence of its cause.
    f.db.run('UPDATE team_messages SET cooldown_event_id = NULL WHERE id = ?', [work.id])
    const independent = f.enqueue('Independent reminder', { deliverAt: iso(RESET) })
    await f.reopen()
    expect(saved(f, event.id)).toBeNull()
    expect(f.runtime.limits.cooldownFor('default', 'claude').until).toBe(iso(RESET))
    f.recover()
    await f.reopen()
    f.runtime.start()
    await f.runtime.dispatcher.settled()
    expect(saved(f, event.id)).toBe(RECEIPT)
    expect(f.runtime.limits.cooldownAt('default', 'claude', RECEIPT - 1)).toBe(iso(RESET))
    expect(f.runtime.limits.cooldownAt('default', 'claude', RECEIPT)).toBeNull()
    expect(f.store.get(work.id)).toEqual(work)
    for (const id of [work.resumeMessageId!, independent.id]) expect(f.store.get(id)?.deliverAt).toBe(iso(RESET))
    expect(f.deliveries).toEqual([])
  } finally { await f.close() }
})

test('C1 an aborted park write leaves the final event without a detached resume or anchor', async () => {
  const f = await cooldownMailbox(true)
  try {
    f.db.exec(`CREATE TRIGGER abort_park BEFORE UPDATE OF parked_until ON team_messages
      WHEN NEW.state = 'parked' BEGIN SELECT RAISE(ABORT, 'C1 park write'); END`)
    await expect(f.workThatHitsLimit(true)).rejects.toThrow('C1 park write')
    await f.reopen()
    expect(f.runtime.limits.forProfile('default')).toHaveLength(1)
    const rows = f.db.query<{ id: string }, []>('SELECT id FROM team_messages').all()
    expect(rows).toHaveLength(1)
    expect(f.store.get(rows[0]!.id)).toMatchObject({ state: 'delivered', resumeMessageId: null, parkCount: 0 })
    const n = f.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM team_messages WHERE cooldown_event_id IS NOT NULL')
    expect(n.get()?.n).toBe(0)
    f.db.exec('DROP TRIGGER abort_park')
    const { work, event } = await f.workThatHitsLimit(true)
    await f.reopen()
    expect(f.runtime.limits.forProfile('default').map(row => row.id)).toContain(event.id)
    expect(f.store.get(work.id)).toEqual(work)
  } finally { await f.close() }
})

test('C2 a two-window receipt rollback publishes no recovery; a later receipt can recover both', async () => {
  const f = await cooldownMailbox(true)
  try {
    const { work, event } = await f.workThatHitsLimit(true)
    const second = f.limit({ window: 'five_hour' })
    const notices: boolean[] = []
    f.runtime.limits.subscribeRecovery(() => notices.push(f.db.inTransaction))
    f.db.exec(`CREATE TRIGGER abort_receipt BEFORE UPDATE OF recovered_at_ms ON profile_limit_events
      WHEN EXISTS (SELECT 1 FROM profile_limit_events WHERE recovered_at_ms IS NOT NULL)
      BEGIN SELECT RAISE(ABORT, 'C2 second receipt write'); END`)
    expect(() => f.recover(RECEIPT, ['seven_day', 'five_hour'])).toThrow('C2 second receipt write')
    expect(notices).toEqual([])
    await f.reopen()
    expect([saved(f, event.id), saved(f, second.id)]).toEqual([null, null])
    expect(f.runtime.limits.cooldownFor('default', 'claude').until).toBe(iso(RESET))
    expect(f.store.get(work.id)).toEqual(work)
    f.db.exec('DROP TRIGGER abort_receipt')
    f.runtime.limits.subscribeRecovery(() => notices.push(f.db.inTransaction))
    f.recover(RECEIPT + 1, ['seven_day', 'five_hour'])
    expect([saved(f, event.id), saved(f, second.id)]).toEqual([RECEIPT + 1, RECEIPT + 1])
    expect(notices).toEqual([false])
  } finally { await f.close() }
})

test('C4 schedule rollback leaves both dates owed and C5 reopens the committed advance', async () => {
  const f = await cooldownMailbox(true)
  try {
    const { work, event } = await f.workThatHitsLimit(true)
    f.recover()
    f.db.exec(`CREATE TRIGGER abort_resume BEFORE UPDATE OF deliver_at ON team_messages
      WHEN OLD.tags LIKE '%"resume"%' BEGIN SELECT RAISE(ABORT, 'C4 resume write'); END`)
    const changed: string[] = []
    f.store.subscribe((_team, mail) => { if (mail) changed.push(mail.id) })
    expect(() => f.store.reconcileCooldownWaits(RECEIPT)).toThrow('C4 resume write')
    expect(changed).toEqual([])
    await f.reopen()
    expect(saved(f, event.id)).toBe(RECEIPT)
    expect(f.store.get(work.id)).toEqual(work)
    expect(f.store.get(work.resumeMessageId!)?.deliverAt).toBe(iso(RESET))
    f.db.exec('DROP TRIGGER abort_resume')
    f.store.reconcileCooldownWaits(RECEIPT)
    await f.reopen()
    expect(f.store.get(work.id)?.parkedUntil).toBe(iso(RECEIPT))
    expect(f.store.get(work.resumeMessageId!)?.deliverAt).toBe(iso(RECEIPT))
    f.runtime.start()
    await f.runtime.dispatcher.settled()
    expect(f.deliveries).toEqual([work.resumeMessageId!])
    expect(f.store.events.forMessage(work.id).filter(entry => entry.kind === 'parked')).toHaveLength(1)
    expect(f.store.listForTeam(f.teamId)).toHaveLength(2)
  } finally { await f.close() }
})

test('C6 startup preserves an uncertain push and requeues only a claim without a push', async () => {
  for (const pushed of [false, true]) {
    const f = await cooldownMailbox(true)
    try {
      const { work } = await f.workThatHitsLimit(true)
      const resume = work.resumeMessageId!
      f.recover()
      expect(f.store.claim(resume, 'holder')).toBe(true)
      if (pushed) {
        expect(f.store.markPushed(resume)).toBe(true)
        f.receipts.set(resume, 'uncertain')
      }
      await f.reopen()
      f.runtime.start()
      await f.runtime.dispatcher.settled()
      expect(f.store.get(resume)).toMatchObject({
        state: pushed ? 'uncertain' : 'claimed', deliverAt: iso(pushed ? RESET : RECEIPT), claimedBy: 'holder',
      })
      expect(f.deliveries).toEqual(pushed ? [] : [resume])
      expect(f.store.get(work.id)?.resumeMessageId).toBe(resume)
      expect(f.store.listForTeam(f.teamId)).toHaveLength(2)
      expect(f.errors).toEqual([])
    } finally { await f.close() }
  }
})

test('C7 a receipt survives the routing horizon and is pruned with its event', async () => {
  const f = await cooldownMailbox(true)
  try {
    const event = f.limit({ resetsAt: iso(EVENT + 48 * HOUR) })
    f.recover()
    at(EVENT + 24 * HOUR + 1)
    await f.reopen()
    expect(f.runtime.limits.forProfile('default')).toEqual([])
    expect(saved(f, event.id)).toBe(RECEIPT)
    expect(f.runtime.limits.cooldownAt('default', 'claude', RECEIPT - 1)).toBe(iso(EVENT + 48 * HOUR))
    expect(f.runtime.limits.cooldownAt('default', 'claude', RECEIPT)).toBeNull()
    at(EVENT + 15 * 24 * HOUR + 1)
    await f.reopen()
    expect(saved(f, event.id)).toBeUndefined()
  } finally { await f.close() }
})

test('P4 aborted and repeated receipts leave at most one committed timestamp (seed 0xC00104, 200 cases)', async () => {
  let seed = 0xc00104
  const f = await cooldownMailbox()
  try {
    const notices: boolean[] = []
    f.runtime.limits.subscribeRecovery(() => notices.push(f.db.inTransaction))
    for (let i = 0; i < propertyCases(200); i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      f.db.run('DELETE FROM profile_limit_events')
      at(EVENT)
      const ids = [f.limit().id, f.limit({ window: 'five_hour' }).id]
      const keys = ['seven_day', 'five_hour']
      const receipt = RECEIPT + (seed % 10000)
      const before = notices.length
      const abort = (seed & 0x10000) !== 0
      if (abort) {
        f.db.exec(`CREATE TRIGGER abort_p4 BEFORE UPDATE OF recovered_at_ms ON profile_limit_events
          WHEN EXISTS (SELECT 1 FROM profile_limit_events WHERE recovered_at_ms IS NOT NULL)
          BEGIN SELECT RAISE(ABORT, 'P4 fault'); END`)
        expect(() => f.recover(receipt - 1, keys)).toThrow('P4 fault')
        expect(ids.map(id => saved(f, id))).toEqual([null, null])
        expect(notices).toHaveLength(before)
        f.db.exec('DROP TRIGGER abort_p4')
      }
      f.recover(receipt, keys)
      f.recover(receipt + 1, keys)
      expect(ids.map(id => saved(f, id)), `case ${i}`).toEqual([receipt, receipt])
      expect(notices.slice(before)).toEqual([false])
    }
    expect(f.deliveries).toEqual([])
  } finally { await f.close() }
})
