import { expect, spyOn, test } from 'bun:test'
import { propertyCases } from './helpers/propertyCases'
import { at, cooldownMailbox, iso, RECEIPT, RESET } from './helpers/providerCooldownMailbox'

const W_ROWS = [
  ['W1', 'unproved', '*', '*', false],
  ['W2', 'proved', 'other', '*', false],
  ['W3', 'proved', 'outstanding', 'later', true],
  ['W4', 'proved', 'outstanding', 'at or before', false],
  ['W5', 'proved', 'outstanding', 'unreadable', false],
] as const

type Fixture = Awaited<ReturnType<typeof cooldownMailbox>>
const system = { kind: 'system' } as const
const anchor = (f: Fixture, work: string) => f.db.query<{ cooldown_event_id: string | null }, [string]>(
  'SELECT cooldown_event_id FROM team_messages WHERE id = ?',
).get(work)?.cooldown_event_id

test('only the current outstanding linked wait advances (W1–W5, all 12 tuples)', async () => {
  const counts: Record<string, number> = {}
  for (const link of ['unproved', 'proved']) for (const state of ['outstanding', 'other']) for (const timing of ['later', 'at or before', 'unreadable']) {
    const rows = W_ROWS.filter(([, a, s, d]) => [a, s, d].every((value, i) => value === '*' || value === [link, state, timing][i]))
    expect(rows).toHaveLength(1)
    const [id, , , , advances] = rows[0]!
    counts[id] = (counts[id] ?? 0) + 1
    for (const parked of [false, true]) {
      const f = await cooldownMailbox()
      try {
        const { work, event } = await f.workThatHitsLimit(parked)
        const waitingId = work.resumeMessageId ?? work.id
        expect(anchor(f, work.id)).toBe(event.id)
        if (link === 'unproved') f.db.run('UPDATE team_messages SET cooldown_event_id = NULL WHERE id = ?', [work.id])
        if (state === 'other') expect(f.store.claim(waitingId, 'holder')).toBe(true)
        const due = timing === 'later' ? iso(RESET) : timing === 'at or before' ? iso(RECEIPT) : 'unreadable'
        f.db.run('UPDATE team_messages SET deliver_at = ? WHERE id = ?', [due, waitingId])
        if (parked) f.db.run('UPDATE team_messages SET parked_until = ? WHERE id = ?', [due, work.id])
        const old = f.store.get(work.id)!
        const wait = f.store.get(waitingId)!
        const history = f.store.events.forMessage(work.id)
        const mailIds = f.store.listForTeam(f.teamId).map(mail => mail.id).sort()
        f.recover()
        f.store.reconcileCooldownWaits(RECEIPT)
        f.store.reconcileCooldownWaits(RECEIPT)
        expect(f.store.get(waitingId), id).toEqual({ ...wait, deliverAt: advances ? iso(RECEIPT) : due })
        expect(f.store.get(work.id), id).toEqual({ ...old,
          ...(advances ? (parked ? { parkedUntil: iso(RECEIPT) } : { deliverAt: iso(RECEIPT) }) : {}),
        })
        expect(f.store.events.forMessage(work.id)).toEqual(history)
        expect(f.store.listForTeam(f.teamId).map(mail => mail.id).sort()).toEqual(mailIds)
      } finally { await f.close() }
    }
  }
  expect(counts).toEqual({ W1: 6, W2: 3, W3: 1, W4: 1, W5: 1 })
})

// @covers: profile-limit-handling › Limit failures on claimed messages are resolved › Released direct work retries early on the same target
test('a group-less quota requeue advances on its existing direct target', async () => {
  const f = await cooldownMailbox()
  try {
    const { work, event } = await f.workThatHitsLimit(false)
    const other = f.enqueue('Independent schedule', { deliverAt: iso(RESET) })
    expect(work).toMatchObject({ state: 'queued', toKind: 'session', toId: 'holder', claimedBy: null, deliverAt: iso(RESET) })
    expect(anchor(f, work.id)).toBe(event.id)
    f.runtime.start()
    await f.runtime.dispatcher.settled()
    expect(f.deliveries).toEqual([])
    f.recover()
    await f.runtime.dispatcher.settled()
    expect(f.deliveries).toEqual([work.id])
    expect(f.store.get(work.id)).toMatchObject({ deliverAt: iso(RECEIPT), pushedAt: iso(RECEIPT), claimedBy: 'holder', priority: work.priority })
    expect(f.store.get(other.id)).toMatchObject({ deliverAt: iso(RESET), pushedAt: null })
    expect(f.errors).toEqual([])
  } finally { await f.close() }
})

// @covers: profile-limit-handling › Parked work resumes on the same agent › Resume goes before other direct mail
// @covers: profile-limit-handling › Parked work resumes on the same agent › Parked agent skipped
// @covers: profile-limit-handling › Parked work resumes on the same agent › Recovery advances the existing parked resume
test('same-holder resumes win normal direct priority at reset or earlier recovery', async () => {
  for (const early of [false, true]) {
    const f = await cooldownMailbox()
    try {
      const normal = f.enqueue('Older normal work')
      const { work } = await f.workThatHitsLimit(true)
      const resumeId = work.resumeMessageId!
      expect(work).toMatchObject({ claimedBy: 'holder', parkCount: 1, state: 'parked', parkedUntil: iso(RESET) })
      const history = f.store.events.forMessage(work.id)
      f.runtime.start()
      await f.runtime.dispatcher.settled()
      expect(f.deliveries).toEqual([])
      if (early) f.recover()
      else { at(RESET); f.runtime.dispatcher.notify() }
      await f.runtime.dispatcher.settled()
      const due = iso(early ? RECEIPT : RESET)
      expect(f.deliveries).toEqual([resumeId])
      expect(f.store.get(resumeId)).toMatchObject({ claimedBy: 'holder', deliverAt: due, pushedAt: due })
      expect(f.store.get(normal.id)).toMatchObject({ state: 'queued', pushedAt: null })
      expect(f.store.get(work.id)).toEqual({ ...work, parkedUntil: due })
      expect(f.store.events.forMessage(work.id)).toEqual(history)
      const retimed = f.changes.filter(({ message }) => message.id === work.id || (message.id === resumeId && message.state === 'queued'))
      expect(retimed.map(change => [change.message.id, change.inTransaction])).toEqual(early ? [[resumeId, false], [work.id, false]] : [])
      expect(f.errors).toEqual([])
    } finally { await f.close() }
  }
})

// @covers: profile-limit-handling › Parked work resumes on the same agent › Recovery cannot revive replaced or in-flight work
test('recovery respects the winning link, ownership and in-flight resume', async () => {
  for (const winner of ['cancelled', 'forwarded', 'claimed', 'pushed', 'replaced', 'wrong holder']) {
    const f = await cooldownMailbox()
    try {
      const { work } = await f.workThatHitsLimit(true)
      const resume = work.resumeMessageId!
      if (winner === 'cancelled') expect(f.store.cancel(work.id, system)).toBe(true)
      if (winner === 'forwarded') f.runtime.handOff(work.id, { kind: 'session', id: 'other' })
      if (winner === 'claimed' || winner === 'pushed') expect(f.store.claim(resume, 'holder')).toBe(true)
      if (winner === 'pushed') expect(f.store.markPushed(resume)).toBe(true)
      if (winner === 'replaced') {
        const next = f.limit({ window: 'five_hour' })
        f.store.replaceResume(work.id)
        const replacement = f.enqueue('Replacement resume', { tags: ['resume'], deliverAt: iso(RESET) })
        expect(f.store.park(work.id, iso(RESET), replacement.id, true, next.id)).toBe(true)
      }
      if (winner === 'wrong holder') f.db.run('UPDATE team_messages SET to_id = ? WHERE id = ?', ['other', resume])
      const rows = f.store.listForTeam(f.teamId)
      f.recover()
      f.store.reconcileCooldownWaits(RECEIPT)
      expect(f.store.listForTeam(f.teamId), winner).toEqual(rows)
      expect(f.deliveries).toEqual([])
    } finally { await f.close() }
  }

  const f = await cooldownMailbox()
  try {
    const { work } = await f.workThatHitsLimit(true, () => f.recover())
    expect(work.parkedUntil).toBe(iso(RESET))
    f.runtime.start()
    await f.runtime.dispatcher.settled()
    expect(f.store.get(work.id)).toMatchObject({ claimedBy: 'holder', parkedUntil: iso(RECEIPT), parkCount: 1 })
    expect(f.deliveries).toEqual([work.resumeMessageId!])
  } finally { await f.close() }
})

test('S9 a renewed final during recipient preparation prevents a stale push', async () => {
  const f = await cooldownMailbox()
  try {
    const { work } = await f.workThatHitsLimit(false)
    const nextReset = iso(RESET + 10_000)
    let prepareCalls = 0
    f.setPrepare(async id => {
      expect(id).toBe('holder')
      if (prepareCalls++ === 0) {
        await Promise.resolve()
        at(RECEIPT + 1)
        f.limit({ resetsAt: nextReset })
      }
    })
    f.runtime.start()
    await f.runtime.dispatcher.settled()
    f.recover()
    await f.runtime.dispatcher.settled()
    expect(prepareCalls).toBe(1)
    expect(f.deliveries).toEqual([])
    expect(f.store.get(work.id)).toMatchObject({ state: 'queued', claimedBy: null, pushedAt: null })
    expect(f.runtime.waitingFor(f.teamId)[work.id]?.blocker).toMatchObject({ kind: 'profile-cooling', retryAt: nextReset })
    f.recover(RECEIPT + 2)
    await f.runtime.dispatcher.settled()
    expect(f.deliveries).toEqual([work.id])
    expect(f.errors).toEqual([])
  } finally { await f.close() }
})

test('S9 a built-in group pick checks renewed cooling at claim and again before push', async () => {
  for (const boundary of ['prepare', 'claim']) {
    const f = await cooldownMailbox(false, true)
    try {
      const mail = f.enqueue('Selected group work', { toKind: 'group', toId: 'devs', workerChoice: 'claude/default' })
      f.limit()
      f.runtime.start()
      await f.runtime.dispatcher.settled()
      expect(f.runtime.waitingFor(f.teamId)[mail.id]?.blocker).toMatchObject({ kind: 'worker-choice', retryAt: iso(RESET) })
      const renewed = () => {
        at(RECEIPT + 1)
        f.limit({ resetsAt: iso(RESET + 1) })
      }
      const claim = f.store.claimWhen.bind(f.store)
      let won = false
      const probe = spyOn(f.store, 'claimWhen').mockImplementation((id, session, eligible, reserved, byRule) => {
        expect(id).toBe(mail.id)
        expect(session).toBe('holder')
        const claimed = claim(id, session, eligible, reserved, byRule)
        if (claimed && !won) {
          won = true
          if (boundary === 'claim') renewed()
        }
        return claimed
      })
      if (boundary === 'prepare') f.setPrepare(async id => {
        expect(id).toBe('holder')
        await Promise.resolve()
        if (Date.now() === RECEIPT) renewed()
      })
      try {
        f.recover()
        await f.runtime.dispatcher.settled()
        expect(won, boundary).toBe(boundary === 'claim')
        expect(f.store.get(mail.id), boundary).toMatchObject({ state: 'queued', claimedBy: null, pushedAt: null })
        expect(f.deliveries).toEqual([])
        f.recover(RECEIPT + 2)
        await f.runtime.dispatcher.settled()
        expect(f.deliveries).toEqual([mail.id])
        expect(f.errors).toEqual([])
      } finally { probe.mockRestore() }
    } finally { await f.close() }
  }
})

test('P3 reconciliation advances current waits while recipient constraints still decide (seed 0xC00103, 200 cases)', async () => {
  let seed = 0xc00103
  for (let i = 0; i < propertyCases(200); i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const parked = Boolean(seed & 0x10000)
    const linked = Boolean(seed & 0x20000)
    const blocked = Boolean(seed & 0x40000)
    const f = await cooldownMailbox()
    try {
      const { work } = await f.workThatHitsLimit(parked)
      const recipient = work.resumeMessageId ?? work.id
      if (!linked) f.db.run('UPDATE team_messages SET cooldown_event_id = NULL WHERE id = ?', [work.id])
      f.setBlocked(blocked)
      const receipt = RECEIPT + (seed % 10_000)
      f.recover(receipt)
      f.runtime.start()
      await f.runtime.dispatcher.settled()
      const due = linked ? receipt : RESET
      expect(f.store.get(recipient)?.deliverAt, `case ${i}`).toBe(iso(due))
      expect(f.deliveries).toEqual(linked && !blocked ? [recipient] : [])
      expect(f.store.get(work.id)).toMatchObject({ parkCount: work.parkCount, resumeMessageId: work.resumeMessageId })
      expect(f.errors).toEqual([])
    } finally { await f.close() }
  }
}, 60_000)
