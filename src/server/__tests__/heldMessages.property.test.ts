// Properties P1 and P2 of chat-held-messages (design "Properties"; A10, I1,
// I2): seeded command sequences over one session, run through the production
// manager and connections, the real sessionMailbox dispatcher over a fresh
// test database, and the Claude runtime on a scripted CLI that records every
// prompt it reads. P1 judges what the agent was handed, and judges urgent
// direct mail at the instant each held entry is handed over (claim state,
// deliverability and handoff in one trace); `prepare` commands hold a
// release's driver preparation open while later commands run. P2 judges the
// one `holdsInput` derivation after every command and inside every release
// step.
import { afterEach, expect, test } from 'bun:test'
import type { MailRecipient } from '../team/dispatcher'
import { mulberry32 } from './helpers/digestHarness'
import { heldHarness, peer, settle, type HeldHarness, type Peer } from './helpers/heldHarness'
import { propertyCases } from './helpers/propertyCases'

const KINDS = ['hold', 'sendNow', 'cancel', 'take', 'stop', 'turnEnd', 'urgentMail', 'normalMail', 'cardOpen', 'cardAnswer', 'archive', 'prepare'] as const
type Command = { kind: (typeof KINDS)[number]; index: number }

/** Up to 40 commands; archive is rare (it ends the sequence). */
function commands(rand: () => number): Command[] {
  const length = 1 + Math.floor(rand() * 40)
  return Array.from({ length }, () => {
    const pick = KINDS[Math.floor(rand() * KINDS.length)]!
    const kind = pick === 'archive' && rand() < 0.7 ? 'turnEnd' : pick
    return { kind, index: Math.floor(rand() * 4) }
  })
}

let h: HeldHarness | undefined
afterEach(async () => { await h?.close(); h = undefined })

interface Outcome { p1: string[]; p2: string[]; trace: string }

/** Wait until the session, its list, the prompts and the mailbox stop changing. */
async function quiesce(harness: HeldHarness) {
  let last = ''
  for (let round = 0; round < 40; round += 1) {
    harness.manager.dispatcher.notify()
    await harness.manager.dispatcher.settled()
    await settle(2)
    const team = harness.manager.teams.teamOf(harness.sessionId)
    const now = JSON.stringify([harness.status(), harness.admitted().length, harness.manager.held.count(harness.sessionId),
      harness.manager.held.releasing(harness.sessionId), harness.events.length,
      team ? harness.manager.mailbox.store.listForTeam(team.teamId).map(row => row.state) : []])
    if (now === last) return
    last = now
  }
}

/** The running case's commands, for a case that throws (a harness wait timing out). */
let trace: string[] = []

async function runCase(seed: number): Promise<Outcome> {
  trace = []
  const rand = mulberry32(seed)
  const script = commands(rand)
  const harness = await heldHarness()
  // Durability is not under test: no fsync per write keeps 200 cases affordable.
  harness.db.db.exec('PRAGMA synchronous = OFF')
  h = harness
  const id = harness.sessionId
  const tab: Peer = peer()
  await harness.attach(tab)
  await harness.openTurn(tab, 'T0')
  const p1: string[] = []
  const p2: string[] = []
  const held = harness.manager.held
  const mailbox = harness.teamMail()
  const recipient = () => (mailbox as unknown as { recipient(id: string): MailRecipient | undefined }).recipient(id)
  const holdsNext = () => (harness.manager as unknown as { holdsNext(id: string): boolean }).holdsNext(id)
  const pending = () => harness.manager.getPendingRequests(id).length > 0
  // P2: every reader of the session's held state agrees with `holdsInput`.
  const agree = (where: string) => {
    const holds = held.holdsInput(id)
    const status = harness.status()
    if ((recipient()?.heldInput ?? false) !== holds) p2.push(`${where}: recipient heldInput ${recipient()?.heldInput} vs ${holds}`)
    const readiness = mailbox.releases.readiness(id)
    if (holds && readiness.ready) p2.push(`${where}: release ready while holding`)
    if (holds && !pending() && !readiness.ready && readiness.reason !== 'it is busy') p2.push(`${where}: release reason ${readiness.reason}`)
    if (holdsNext() !== (status === 'working' || status === 'permission' || holds)) p2.push(`${where}: holdsNext ${holdsNext()} at ${status}, holds ${holds}`)
  }
  let step = 0
  const heldAt = new Map<string, number>()
  const removed = new Set<string>()
  const normal: Array<{ id: string; body: string; claimStep?: number }> = []
  const urgent: Array<{ id: string; body: string }> = []
  const mailState = (mailId: string) => harness.manager.mailbox.store.get(mailId)?.state

  const removeHead = held.removeHead.bind(held)
  held.removeHead = (sessionId, entryId) => {
    const entry = removeHead(sessionId, entryId)
    agree(`release step after ${entry?.text ?? 'nothing'}`)
    return entry
  }

  // The handoff, observed at the driver call itself. Texts ever listed are
  // held texts; `retired` are those a cancel, take, Stop or archive removed
  // while not yet handed over, and `handedOver` those the driver was given.
  const everListed = () => new Set(harness.heldOf(tab).flat().map(entry => entry.text))
  const retired = new Set<string>()
  const handedOver = new Set<string>()
  const retireUnhanded = () => { for (const text of everListed()) if (!handedOver.has(text)) retired.add(text) }
  const drivers = (harness.manager as unknown as { drivers: Map<string, { send(...args: unknown[]): unknown }> }).drivers
  const watched = new WeakSet<object>()
  const watchDriver = () => {
    const driver = drivers.get(id)
    if (!driver || watched.has(driver)) return
    watched.add(driver)
    const send = driver.send.bind(driver)
    driver.send = (...args: unknown[]) => {
      const text = String(args[0])
      if (everListed().has(text)) {
        if (handedOver.has(text)) p1.push(`${text} handed to the driver twice`)
        if (retired.has(text)) p1.push(`${text} handed at step ${step} after it was removed`)
        if (list().some(entry => entry.text === text)) p1.push(`${text} handed at step ${step} while still listed`)
        // Urgent direct mail claimed, or queued while the idle pass (waiting)
        // or the interrupt path (working) would deliver it now, goes first
        // (the order rule, D3), whether or not it is ever admitted later.
        const status = harness.status()
        const card = pending()
        for (const mail of urgent) {
          const state = mailState(mail.id)
          const deliverable = state === 'queued' && (status === 'waiting' || status === 'working') && !card
          if (state === 'claimed' || deliverable) p1.push(`${text} handed at step ${step} (${status}) while ${mail.body} was ${state}`)
        }
        handedOver.add(text)
      }
      return send(...args)
    }
  }
  watchDriver()

  // `prepare` holds the next release's driver preparation open, its entry
  // still listed, for the next `index + 1` commands (interleavings before
  // the handoff).
  const internals = harness.manager as unknown as { prepareHeld(sessionId: string, entry: unknown): Promise<unknown> }
  const prepareHeld = internals.prepareHeld.bind(harness.manager)
  let armed = false
  let gateFor = 0
  let openGate: (() => void) | undefined
  internals.prepareHeld = async (sessionId, entry) => {
    const prepared = await prepareHeld(sessionId, entry)
    if (armed) {
      armed = false
      await new Promise<void>(resolve => (openGate = resolve))
    }
    return prepared
  }
  const releaseGate = () => { armed = false; gateFor = 0; openGate?.(); openGate = undefined }
  // Each interrupt owes the CLI's result for the prompts read before it.
  const interrupts: number[] = []
  harness.clis[0]!.onInterrupt = () => { interrupts.push(harness.clis[0]!.prompts.length) }
  const list = () => held.list(id)
  const enqueue = (body: string, priority: 'normal' | 'urgent') => harness.manager.mailbox.store.enqueue({
    teamId: harness.manager.teams.teamOf(id)!.teamId, toKind: 'session', toId: id, fromSession: null, fromGroup: null,
    originPath: harness.dir, priority, body,
  })
  const settleStep = async () => {
    await quiesce(harness)
    while (interrupts.length > 0) {
      const upTo = interrupts.shift()!
      await harness.settleInterrupted({ upTo, init: interrupts.length === 0 && harness.clis[0]!.prompts.length > upTo })
      await quiesce(harness)
    }
    for (const entry of list()) if (!heldAt.has(entry.text)) heldAt.set(entry.text, step)
    for (const mail of normal) {
      if (mail.claimStep === undefined && harness.manager.mailbox.store.get(mail.id)?.state !== 'queued') mail.claimStep = step
    }
    agree(`after step ${step}`)
  }

  let archived = false
  for (const command of script) {
    step += 1
    watchDriver()
    if (openGate && gateFor <= 0) { releaseGate(); await settleStep() }
    gateFor -= 1
    const status = harness.status()
    trace.push(`${command.kind}${command.index}@${status}${openGate ? '/preparing' : ''}`)
    const entries = list()
    const target = entries.length > 0 ? entries[command.index % entries.length]! : undefined
    switch (command.kind) {
      case 'hold': await harness.send(tab, `H${step}`, { delivery: 'when-idle' }); break
      case 'sendNow': await harness.send(tab, `N${step}`, { delivery: 'now' }); break
      case 'cancel': if (target && harness.manager.cancelHeld(id, target.id).ok) { removed.add(target.text); retired.add(target.text) } break
      case 'take': if (target && harness.manager.takeHeld(id, target.id).ok) { removed.add(target.text); retired.add(target.text) } break
      case 'stop':
        if (status === 'working' || status === 'permission' || entries.length > 0) {
          for (const entry of entries) removed.add(entry.text)
          // Every held text not yet handed over is returned and never sent.
          retireUnhanded()
          await harness.handle(tab, { type: 'chat-interrupt', sessionId: id })
        }
        break
      case 'turnEnd': if (status === 'working' && !pending()) await harness.endTurn(); break
      case 'urgentMail': urgent.push({ id: enqueue(`URG-${step}-`, 'urgent').id, body: `URG-${step}-` }); break
      case 'normalMail': normal.push({ id: enqueue(`NRM-${step}-`, 'normal').id, body: `NRM-${step}-` }); break
      case 'cardOpen': if (status === 'working' && !pending()) await harness.requestPermission(); break
      case 'cardAnswer': {
        const request = harness.manager.getPendingRequests(id)[0]
        if (request) await harness.handle(tab, { type: 'chat-approval', sessionId: id, requestId: request.requestId, decision: 'allow' })
        break
      }
      case 'prepare': if (!openGate) { armed = true; gateFor = command.index + 1 } break
      case 'archive':
        for (const entry of entries) removed.add(entry.text)
        retireUnhanded()
        harness.manager.archive(id)
        archived = true
        break
    }
    if (archived) break
    await settleStep()
  }
  // Drive the session to rest: answer cards, end turns, until nothing is held or running.
  releaseGate()
  // An archived session still lets a held preparation finish: nothing may reach the driver.
  if (archived) await quiesce(harness)
  else await settleStep()
  for (let round = 0; !archived && round < 60; round += 1) {
    step += 1
    const request = harness.manager.getPendingRequests(id)[0]
    if (request) await harness.handle(tab, { type: 'chat-approval', sessionId: id, requestId: request.requestId, decision: 'allow' })
    else if (harness.status() === 'working') await harness.endTurn()
    else if (held.holdsInput(id)) p1.push(`holds ${JSON.stringify(list().map(entry => entry.text))} at rest (${harness.status()})`)
    else break
    await settleStep()
  }

  // P1 over the admitted texts.
  const admitted = harness.admitted()
  // Mail bodies are delimited tokens (`URG-3-` never inside `URG-31-`).
  const at = (body: string) => admitted.flatMap((prompt, index) => (prompt.includes(body) ? [index] : []))
  const heldOrder = [...heldAt.entries()].sort((a, b) => a[1] - b[1]).map(([text]) => text)
  for (const text of heldOrder) {
    const seen = admitted.filter(prompt => prompt === text).length
    if (seen > 1) p1.push(`${text} admitted ${seen} times`)
    if (removed.has(text) && seen > 0) p1.push(`${text} admitted after it was removed`)
  }
  const admittedHeld = admitted.filter(prompt => heldAt.has(prompt))
  const expected = heldOrder.filter(text => !removed.has(text))
  if (archived) {
    let cursor = 0
    for (const text of admittedHeld) { cursor = expected.indexOf(text, cursor); if (cursor < 0) { p1.push(`${text} out of hold order`); break } }
  } else if (JSON.stringify(admittedHeld) !== JSON.stringify(expected)) {
    p1.push(`held admitted ${JSON.stringify(admittedHeld)}, expected ${JSON.stringify(expected)}`)
  }
  for (const text of admittedHeld) {
    const index = admitted.indexOf(text)
    for (const mail of normal) {
      const mailIndex = at(mail.body)[0]
      if (mail.claimStep !== undefined && mailIndex !== undefined && heldAt.get(text)! <= mail.claimStep && mailIndex < index) {
        p1.push(`${mail.body} (claimed at step ${mail.claimStep}) before ${text} (held at step ${heldAt.get(text)})`)
      }
    }
  }
  return { p1, p2, trace: trace.join(' ') }
}

const P1_SEED = 0x48454C44
const P2_SEED = 0x484F4C44
const CASES = 200

test('P1: held texts are admitted at most once, in hold order, never after removal, before later normal mail and after earlier urgent mail (200 seeded cases)', async () => {
  for (let index = 0; index < propertyCases(CASES); index += 1) {
    const outcome = await runCase(P1_SEED + index).catch((error: unknown) => { throw new Error(`seed ${P1_SEED + index}: ${String(error)}; ${trace.join(' ')}`) })
    expect({ seed: P1_SEED + index, violations: outcome.p1, trace: outcome.p1.length > 0 ? outcome.trace : '' }).toEqual({ seed: P1_SEED + index, violations: [], trace: '' })
    await h?.close(); h = undefined
  }
}, 600_000)

test('P2: the recipient view, member release readiness and the hold decision agree with holdsInput after every command and release step (200 seeded cases)', async () => {
  for (let index = 0; index < propertyCases(CASES); index += 1) {
    const outcome = await runCase(P2_SEED + index).catch((error: unknown) => { throw new Error(`seed ${P2_SEED + index}: ${String(error)}; ${trace.join(' ')}`) })
    expect({ seed: P2_SEED + index, violations: outcome.p2, trace: outcome.p2.length > 0 ? outcome.trace : '' }).toEqual({ seed: P2_SEED + index, violations: [], trace: '' })
    await h?.close(); h = undefined
  }
}, 600_000)
