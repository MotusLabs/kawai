// A rekey and D1's per-rendering release (team-pending-feedback D1, invariant
// I1; review finding F7 and its plan challenge): when a team's views move
// from an unresolved worktree key to the canonical key, each rendering keeps
// either its own moved data or the canonical view its store already had, and
// its observations follow that same choice. A release a rendering earned is
// never reversed by the move (a rekey is local and brings no server data), a
// hold stays until that rendering's own next observation, a refusal it
// cleared stays cleared, and every request in flight under either key keeps
// the control locked until it settles or the connection drops. Frames go
// through the real protocol router.
import { afterEach, beforeEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage, ServerMessage } from '@shared/types'
import { useTeamMailboxStore } from '../stores/teamMailboxStore'
import { useTeamMessageStore } from '../stores/teamMessageStore'
import { useTeamWorkspaceDataStore } from '../stores/teamWorkspaceDataStore'
import { rekeyTeamViewsForTests } from '../stores/teamViewMigration'
import { clearTeamKeyAliases } from '../utils/teamKeyAliases'
import {
  TEAM, click, createRouterHarness, deliveryFrame, deliveryItem, listFrame, listPush, mailboxSends, message, mountRenderings,
  okResult, openRenderings, refusedResult, renderingAlert, renderingButtons, resetCommandStores, threadFrame, todayFrame,
  type ButtonState, type Rendering,
} from './support/teamCommandHarness'

const WT = 'wt'
let h: ReturnType<typeof createRouterHarness>
let renderer: TestRenderer.ReactTestRenderer | null

const reset = () => { resetCommandStores(); clearTeamKeyAliases(); h = createRouterHarness() }
beforeEach(() => { reset(); renderer = null })
afterEach(() => { if (renderer) act(() => renderer!.unmount()) })

const RENDERINGS: Rendering[] = ['delivery', 'threads-list', 'threads-detail', 'today']
const RETRY: ButtonState = { label: 'Retry', disabled: false, busy: false }
const RETRIED: ButtonState = { label: 'Retried', disabled: true, busy: false }
const RETRYING: ButtonState = { label: 'Retrying…', disabled: true, busy: true }

/** A full replacement of one rendering's data under `teamPath`, listing uncertain M or not. */
function frameFor(rendering: Rendering, teamPath: string, listsM = true, others: string[] = []): ServerMessage {
  const rows = [...(listsM ? [message('m', 'uncertain')] : []), ...others.map(id => message(id, 'uncertain'))]
  switch (rendering) {
    case 'delivery': return deliveryFrame(rows, teamPath)
    case 'threads-list': return listFrame(rows, teamPath)
    case 'threads-detail': return threadFrame(rows, 't-1', teamPath)
    case 'today': return todayFrame(rows.map(row => deliveryItem(row.id)), teamPath)
  }
}
/** The store that holds `rendering`'s view under `teamPath` closes; Threads list and detail share one. */
function closeStore(rendering: Rendering, teamPath: string): void {
  act(() => {
    if (rendering === 'delivery') useTeamMailboxStore.getState().close(teamPath)
    else if (rendering === 'today') useTeamWorkspaceDataStore.setState(state => {
      const views = { ...state.views }; delete views[teamPath]; return { views }
    })
    else useTeamMessageStore.getState().close(teamPath)
  })
}
const storeOf = (rendering: Rendering) => rendering === 'threads-detail' ? 'threads-list' : rendering
/** Mount `teamPath`'s renderings, run `body` with a send list, unmount. */
function under(teamPath: string, body: (root: TestRenderer.ReactTestInstance, sent: ClientMessage[]) => void): ClientMessage[] {
  const sent: ClientMessage[] = []
  const mounted = mountRenderings('m', sent, teamPath)
  body(mounted.root, sent)
  act(() => mounted.unmount())
  return sent
}

type Row = { rendering: Rendering; destination: 'open' | 'closed'; collision: boolean; before: 'released' | 'held'; destinationFresh?: boolean }
const ROWS: Row[] = RENDERINGS.flatMap(rendering => (['closed', 'open'] as const).flatMap(destination => [true, false].flatMap(collision => [
  ...(['released', 'held'] as const).map(before => ({ rendering, destination, collision, before })),
  ...(destination === 'open' ? [{ rendering, destination, collision, before: 'held' as const, destinationFresh: true }] : []),
])))
/** After the move: an earned release stays; a hold stays unless the data the rendering kept was replaced after the result. */
const expected = (row: Row): ButtonState => row.before === 'released' || row.destinationFresh ? RETRY : RETRIED

test('F7: on a rekey each rendering keeps its release or hold with the data it keeps, never reversing an earned release; a held one releases only on its own next observation', () => {
  // Every row runs; the table compares all of them at once so a failure names each failing row.
  const mismatches: unknown[] = []
  const check = (name: string, step: string, actual: unknown, wanted: unknown) => {
    if (!Bun.deepEquals(actual, wanted)) mismatches.push({ row: name, step, actual, wanted })
  }
  for (const row of ROWS) {
    const name = JSON.stringify(row)
    reset()
    // The canonical key: Delivery shows M (with a refused Retry on a collision) or another message only.
    openRenderings('t-1', TEAM)
    h.push(frameFor('delivery', TEAM, row.collision, ['z']))
    if (row.collision) under(TEAM, (root, sent) => {
      click(root, 'delivery', 'mailbox-retry')
      h.push(refusedResult(mailboxSends(sent)[0]!.requestId!, 'stale'))
    })
    if (row.destination === 'open' && !row.destinationFresh) h.push(frameFor(row.rendering, TEAM))
    for (const each of RENDERINGS) {
      const keep = row.destination === 'open' && storeOf(each) === storeOf(row.rendering)
      if (!keep) closeStore(each, TEAM)
    }
    // The worktree key: the rendering shows M, Retry succeeds, and (released) a later frame shows M again.
    openRenderings('t-1', WT)
    h.push(frameFor(row.rendering, WT))
    under(WT, (root, sent) => {
      click(root, row.rendering, 'mailbox-retry')
      h.push(okResult(mailboxSends(sent)[0]!.requestId!))
      if (row.before === 'released') h.push(frameFor(row.rendering, WT))
      check(name, 'worktree', renderingButtons(root, row.rendering)['mailbox-retry'], row.before === 'released' ? RETRY : RETRIED)
    })
    // The canonical view was replaced after the result (its own subscription) while the worktree view is still held.
    if (row.destinationFresh) h.push(frameFor(row.rendering, TEAM))
    act(() => { rekeyTeamViewsForTests(WT, TEAM) })
    renderer = mountRenderings('m', [], TEAM)
    check(name, 'moved', renderingButtons(renderer.root, row.rendering)['mailbox-retry'], expected(row))
    check(name, 'alert', renderingAlert(renderer.root, row.rendering), null)
    // Another message's change observes nothing of M; the rendering's own next frame releases a hold.
    h.push(listPush([message('z', 'queued')]))
    check(name, 'unrelated frame', renderingButtons(renderer.root, row.rendering)['mailbox-retry'], expected(row))
    h.push(frameFor(row.rendering, TEAM))
    check(name, 'own frame', renderingButtons(renderer.root, row.rendering)['mailbox-retry'], RETRY)
    act(() => renderer!.unmount()); renderer = null
  }
  expect(mismatches).toEqual([])
})

test('F7: a mixed rekey: the moved Delivery keeps its released Retry, the retained Threads list keeps its hold, and neither changes without its own observation', () => {
  openRenderings('t-1', TEAM)
  h.push(frameFor('threads-list', TEAM))
  closeStore('delivery', TEAM); closeStore('today', TEAM)
  openRenderings('t-1', WT)
  h.push(frameFor('delivery', WT), frameFor('threads-list', WT))
  under(WT, (root, sent) => {
    click(root, 'delivery', 'mailbox-retry')
    h.push(okResult(mailboxSends(sent)[0]!.requestId!))
    h.push(frameFor('delivery', WT))
    expect(renderingButtons(root, 'delivery')['mailbox-retry']).toEqual(RETRY)
    expect(renderingButtons(root, 'threads-list')['mailbox-retry']).toEqual(RETRIED)
  })
  act(() => { rekeyTeamViewsForTests(WT, TEAM) })
  renderer = mountRenderings('m', [], TEAM)
  const both = () => [renderingButtons(renderer!.root, 'delivery')['mailbox-retry'], renderingButtons(renderer!.root, 'threads-list')['mailbox-retry']]
  expect(both()).toEqual([RETRY, RETRIED])
  h.push(listPush([message('z', 'queued')]))
  expect(both()).toEqual([RETRY, RETRIED])
  h.push(frameFor('threads-list', TEAM))
  expect(both()).toEqual([RETRY, RETRY])
})

test('F7: Retry in flight under both keys before the rekey: the control stays locked until every request settles or the connection drops', () => {
  type Case = { first: 'canonical' | 'worktree'; end: 'ok' | 'refused' | 'reconnect' }
  const cases: Case[] = (['canonical', 'worktree'] as const).flatMap(first => (['ok', 'refused', 'reconnect'] as const).map(end => ({ first, end })))
  const mismatches: unknown[] = []
  const check = (name: string, step: string, actual: unknown, wanted: unknown) => {
    if (!Bun.deepEquals(actual, wanted)) mismatches.push({ row: name, step, actual, wanted })
  }
  for (const row of cases) {
    const name = JSON.stringify(row)
    reset()
    const keys = row.first === 'canonical' ? [TEAM, WT] : [WT, TEAM]
    const ids: string[] = []
    for (const key of keys) {
      openRenderings('t-1', key)
      h.push(frameFor('delivery', key))
      under(key, (root, sent) => { click(root, 'delivery', 'mailbox-retry'); ids.push(mailboxSends(sent)[0]!.requestId!) })
    }
    closeStore('delivery', TEAM)
    act(() => { rekeyTeamViewsForTests(WT, TEAM) })
    renderer = mountRenderings('m', [], TEAM)
    // Only the first request is refused: the second still holds the control.
    h.push(refusedResult(ids[0]!, 'first refused'))
    check(name, 'first refused', renderingButtons(renderer.root, 'delivery')['mailbox-retry'], RETRYING)
    check(name, 'first refusal hidden', renderingAlert(renderer.root, 'delivery'), null)
    if (row.end === 'ok') h.push(okResult(ids[1]!))
    if (row.end === 'refused') h.push(refusedResult(ids[1]!, 'second refused'))
    if (row.end === 'reconnect') h.reconnect()
    check(name, 'second settled', renderingButtons(renderer.root, 'delivery')['mailbox-retry'], row.end === 'ok' ? RETRIED : RETRY)
    check(name, 'second refusal shown', renderingAlert(renderer.root, 'delivery')?.includes('second refused') ?? false, row.end === 'refused')
    act(() => renderer!.unmount()); renderer = null
  }
  expect(mismatches).toEqual([])
})

test('F7: a refusal a rendering cleared stays cleared when the rekey keeps the canonical view\'s older data; a new refusal shows', () => {
  openRenderings('t-1', TEAM)
  h.push(frameFor('delivery', TEAM))
  openRenderings('t-1', WT)
  h.push(frameFor('delivery', WT))
  under(WT, (root, sent) => {
    click(root, 'delivery', 'mailbox-retry')
    h.push(refusedResult(mailboxSends(sent)[0]!.requestId!, 'first refusal'))
    expect(renderingAlert(root, 'delivery')).toContain('first refusal')
  })
  // The worktree Delivery observes M gone, which clears the refusal there.
  h.push(frameFor('delivery', WT, false))
  act(() => { rekeyTeamViewsForTests(WT, TEAM) })
  const sent: ClientMessage[] = []
  renderer = mountRenderings('m', sent, TEAM)
  expect(renderingButtons(renderer.root, 'delivery')['mailbox-retry']).toEqual(RETRY)
  expect(renderingAlert(renderer.root, 'delivery')).toBeNull()
  h.push(listPush([message('z', 'queued')]))
  expect(renderingAlert(renderer.root, 'delivery')).toBeNull()
  click(renderer.root, 'delivery', 'mailbox-retry')
  h.push(refusedResult(mailboxSends(sent)[0]!.requestId!, 'second refusal'))
  expect(renderingAlert(renderer.root, 'delivery')).toContain('second refusal')
})

// Review finding F2 (findings-21447c3e): every request in flight owns its observations. Both keys send Retry on
// dead M, the rekey merges them, Delivery shows M queued while both are in flight, then the worktree request
// succeeds and the canonical one is refused, in either order: at the last result Cancel is enabled with no further
// frame (C12, C20), and the newest click's refusal shows only when the refused request is the newest click.
// Reproduction of F2 (findings-21447c3e): fails on 55fc7a4e, where only the lead request observed.
test('F2: after a rekey every in-flight request records each observation; queued M before both results enables Cancel at the last result, in both orders', () => {
  type Case = { first: 'canonical' | 'worktree'; order: 'success first' | 'refusal first'; kept: 'moved' | 'canonical' }
  const cases: Case[] = (['canonical', 'worktree'] as const).flatMap(first => (['success first', 'refusal first'] as const)
    .flatMap(order => (['moved', 'canonical'] as const).map(kept => ({ first, order, kept }))))
  const mismatches: unknown[] = []
  const check = (name: string, step: string, actual: unknown, wanted: unknown) => {
    if (!Bun.deepEquals(actual, wanted)) mismatches.push({ row: name, step, actual, wanted })
  }
  for (const row of cases) {
    const name = JSON.stringify(row)
    reset()
    const ids: Record<string, string> = {}
    for (const key of row.first === 'canonical' ? [TEAM, WT] : [WT, TEAM]) {
      openRenderings('t-1', key)
      h.push(deliveryFrame([message('m', 'dead')], key))
      under(key, (root, sent) => { click(root, 'delivery', 'mailbox-retry'); ids[key] = mailboxSends(sent)[0]!.requestId! })
    }
    if (row.kept === 'moved') closeStore('delivery', TEAM)
    act(() => { rekeyTeamViewsForTests(WT, TEAM) })
    renderer = mountRenderings('m', [], TEAM)
    h.push(deliveryFrame([message('m', 'queued')]))
    check(name, 'both in flight', renderingButtons(renderer.root, 'delivery')['mailbox-cancel'], { label: 'Cancel', disabled: true, busy: false })
    const success = okResult(ids[WT]!), refusal = refusedResult(ids[TEAM]!, 'canonical refused')
    h.push(...(row.order === 'success first' ? [success] : [refusal]))
    check(name, 'one in flight', renderingButtons(renderer.root, 'delivery')['mailbox-cancel']?.disabled, true)
    h.push(...(row.order === 'success first' ? [refusal] : [success]))
    check(name, 'both settled', renderingButtons(renderer.root, 'delivery')['mailbox-cancel'], { label: 'Cancel', disabled: false, busy: false })
    check(name, 'refusal shown', renderingAlert(renderer.root, 'delivery')?.includes('canonical refused') ?? false, row.first === 'worktree')
    act(() => renderer!.unmount()); renderer = null
  }
  expect(mismatches).toEqual([])
})

// The F2 plan challenge (note-d29e2a1a) and the Lead's resolution (note-3699a159): Retry on dead M under each key
// (canonical first, so the worktree request is the newest click), then the rekey. Each row's sequence ends where
// D1 puts the newest click's refusal: cleared by a queued frame after it, shown beside an enabled Cancel when the
// queued frame came before it, and untouched by frames that leave M's data alone.
function bothRetried(): Record<string, string> {
  const ids: Record<string, string> = {}
  for (const key of [TEAM, WT]) {
    openRenderings('t-1', key)
    h.push(deliveryFrame([message('m', 'dead')], key))
    under(key, (root, sent) => { click(root, 'delivery', 'mailbox-retry'); ids[key] = mailboxSends(sent)[0]!.requestId! })
  }
  act(() => { rekeyTeamViewsForTests(WT, TEAM) })
  renderer = mountRenderings('m', [], TEAM)
  return ids
}
const CANCEL: ButtonState = { label: 'Cancel', disabled: false, busy: false }

test('F2 challenge: queued M after the newest click\'s refusal and before the other result clears the refusal; Cancel enables at the last result', () => {
  const ids = bothRetried()
  h.push(refusedResult(ids[WT]!, 'newest refused'))
  h.push(deliveryFrame([message('m', 'queued')]))
  expect([renderingButtons(renderer!.root, 'delivery')['mailbox-cancel'], renderingAlert(renderer!.root, 'delivery')])
    .toEqual([{ label: 'Cancel', disabled: true, busy: false }, null])
  h.push(okResult(ids[TEAM]!))
  expect([renderingButtons(renderer!.root, 'delivery')['mailbox-cancel'], renderingAlert(renderer!.root, 'delivery')]).toEqual([CANCEL, null])
})

test('F2 challenge: queued M before the newest click\'s refusal leaves that refusal beside an enabled Cancel, and frames without M\'s data change nothing', () => {
  const ids = bothRetried()
  h.push(okResult(ids[TEAM]!))
  h.push(deliveryFrame([message('m', 'queued')]))
  h.push(refusedResult(ids[WT]!, 'newest refused'))
  const shown = () => RENDERINGS.map(rendering => [rendering, renderingButtons(renderer!.root, rendering), renderingAlert(renderer!.root, rendering)])
  const before = shown()
  expect(before[0]).toEqual(['delivery', { 'mailbox-cancel': CANCEL }, 'Refused: newest refused'])
  // A push of another message, another team's snapshot, and another team's workspace frame.
  h.push(listPush([message('o', 'queued')]), deliveryFrame([message('m', 'cancelled')], 'other'), todayFrame([deliveryItem('m')], 'other'))
  expect(shown()).toEqual(before)
})

test('F2 challenge: tied clicks under both keys with differing actions: the pending label and the shown refusal follow click order, in both click and result orders', () => {
  type Case = { first: 'canonical' | 'worktree'; results: 'newest last' | 'newest first' }
  const cases: Case[] = (['canonical', 'worktree'] as const).flatMap(first => (['newest last', 'newest first'] as const).map(results => ({ first, results })))
  const mismatches: unknown[] = []
  const check = (name: string, step: string, actual: unknown, wanted: unknown) => {
    if (!Bun.deepEquals(actual, wanted)) mismatches.push({ row: name, step, actual, wanted })
  }
  for (const row of cases) {
    const name = JSON.stringify(row)
    reset()
    const keys = row.first === 'canonical' ? [TEAM, WT] : [WT, TEAM]
    for (const key of keys) { openRenderings('t-1', key); h.push(deliveryFrame([message('m', 'dead')], key)) }
    // No frame between the clicks: the older one Retries, the newest Discards.
    const ids = keys.map((key, index) => {
      let id = ''
      under(key, (root, sent) => { click(root, 'delivery', index === 0 ? 'mailbox-retry' : 'mailbox-discard'); id = mailboxSends(sent)[0]!.requestId! })
      return id
    })
    act(() => { rekeyTeamViewsForTests(WT, TEAM) })
    renderer = mountRenderings('m', [], TEAM)
    check(name, 'both pending', renderingButtons(renderer.root, 'delivery'),
      { 'mailbox-retry': { label: 'Retry', disabled: true, busy: false }, 'mailbox-discard': { label: 'Discarding…', disabled: true, busy: true } })
    const older = refusedResult(ids[0]!, 'older refused', 'retry'), newest = refusedResult(ids[1]!, 'newest refused', 'discard')
    h.push(...(row.results === 'newest last' ? [older, newest] : [newest, older]))
    check(name, 'both refused', renderingAlert(renderer.root, 'delivery'), 'Refused: newest refused')
    act(() => renderer!.unmount()); renderer = null
  }
  expect(mismatches).toEqual([])
})

test('F2 challenge: a success held by a rendering without data on the command\'s key survives a newer click and the rekey; canonical Threads releases it only on its own observation', () => {
  openRenderings('t-1', WT)
  closeStore('today', WT)
  h.push(deliveryFrame([message('m', 'dead')], WT), listFrame([message('m', 'dead')], WT), threadFrame([message('m', 'dead')], 't-1', WT))
  // Canonical Threads shows M dead from before the result.
  act(() => { useTeamMessageStore.getState().open(TEAM); useTeamMessageStore.getState().select(TEAM, 't-1') })
  h.push(listFrame([message('m', 'dead')]), threadFrame([message('m', 'dead')]))
  let retry = ''
  under(WT, (root, sent) => { click(root, 'delivery', 'mailbox-retry'); retry = mailboxSends(sent)[0]!.requestId! })
  closeStore('threads-list', WT)
  h.push(okResult(retry))
  h.push(deliveryFrame([message('m', 'queued')], WT))
  let cancel = ''
  under(WT, (root, sent) => { click(root, 'delivery', 'mailbox-cancel'); cancel = mailboxSends(sent)[0]?.requestId ?? '' })
  expect(cancel).not.toBe('')
  act(() => { rekeyTeamViewsForTests(WT, TEAM) })
  renderer = mountRenderings('m', [], TEAM)
  h.push(refusedResult(cancel, 'cancel refused', 'cancel'))
  const threads = () => [renderingButtons(renderer!.root, 'threads-list'), renderingAlert(renderer!.root, 'threads-list')]
  expect(threads()).toEqual([{ 'mailbox-retry': RETRIED, 'mailbox-discard': { label: 'Discard', disabled: true, busy: false } }, null])
  h.push(listFrame([message('m', 'dead')]))
  expect(threads()).toEqual([{ 'mailbox-retry': RETRY, 'mailbox-discard': { label: 'Discard', disabled: false, busy: false } }, null])
})
