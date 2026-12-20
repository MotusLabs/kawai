// The architecture reference describes the armed command ids of
// team-pending-feedback (design D1 and D6, and D8's labels; contract A6): one
// bullet per area, naming where the id is armed, when it is reused and what
// retires it. A bullet that stops naming a term fails here. The negative
// control is the base, whose bullets arm nothing.
// @reads: docs/architecture/strategy.md, docs/architecture/plan-workspace.md
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dir, '../../..')

/** The one line of `doc` that starts with `start`, or an empty string. */
const line = (doc: string, start: string) =>
  fs.readFileSync(path.join(root, doc), 'utf8').split('\n').find(text => text.startsWith(start)) ?? ''

/** Fails naming every term the bullet lacks, so a failure reads as a list. */
function names(doc: string, start: string, terms: string[]) {
  const bullet = line(doc, start)
  expect(bullet.startsWith(start)).toBe(true)
  expect(terms.filter(term => !bullet.includes(term))).toEqual([])
}

const STRATEGY = 'docs/architecture/strategy.md'
const WORKSPACE = 'docs/architecture/plan-workspace.md'
const APPROVAL = '- Strategy approval is human-only and a runtime record:'
const UI = '- Strategy UI: the **Strategy** tab of the Team page'
const RECORDS = '- Plan workspace records (plan-workspace PR A'
const CONVERSATION = '- Repository conversation (plan-workspace §6.2'

test('the strategy architecture bullet names the server\'s answer to a Withdraw sent again under the id that withdrew its target', () => {
  names(STRATEGY, APPROVAL, [
    'sent again under the command id that already withdrew its target answers success again (one decision row)',
    'a new command id against a withdrawn revision is refused as already withdrawn',
  ])
})

test('the strategy architecture bullet names the armed command id of a Withdraw and the pending labels of the strategy actions', () => {
  names(STRATEGY, UI, [
    'arms one command id per target in `strategyStore.withdrawCommands`', '`revision:<n>`', '`draft:<id>`',
    'every resend to that target reuses it', 'never refused as a repeat',
    'a `strategy-detail` that shows the target withdrawn or gone, deletes it', 'the click after that mints a new id',
    'never shared across targets', 'a repeat activation of its handler sends nothing', 'The armed ids outlive a reconnect',
    'Save draft, Submit, Withdraw and Withdraw draft render through `PendingButton`',
    'read `Saving…`, `Submitting…` and `Withdrawing…` while their own request is pending',
  ])
})

test('the plan workspace architecture bullet names the armed command id of a reference Add and the per-click ids of Bind and Remove', () => {
  names(WORKSPACE, RECORDS, [
    "mints Bind's and ref-remove's command id per click",
    "arms ref-add's once per opening of the Add form in `teamPlanWorkspaceStore`",
    'the unchanged form reuses it', 'a resend after a refusal or a lost result replays', 'an edit or a reopen mints a new one',
    'its success retires it and closes the form, and a refusal keeps the form open',
    "Add reads `Adding…` and a row's Remove reads `Removing…` through `PendingButton` while their own request is pending",
    "the store's pending value names the command and its target",
  ])
})

test('the plan workspace architecture bullet names the bind: entry that holds a Bind wait', () => {
  names(WORKSPACE, CONVERSATION, [
    'waits on `bind:<teamPath>:<role>` in `teamCommandStore`', 'outside any plan view, so it holds with no plan selected',
    '`team-plan-workspace-result` settles that entry before the workspace store',
    'disabled with a `Binding…` status while pending', 'a success deletes the entry and leaves the bindings push to show the new binding',
    'a refusal stays on the entry under the picker until the next pick', 'a reconnect releases the wait',
    'Bind mints a fresh id per click',
  ])
})
