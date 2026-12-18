// The architecture reference names the correlated result frames of
// team-pending-feedback (design D2, D3, D4 and D10; contract A6): one bullet
// per area, naming the frames, the id that keys the command and what a sender
// without the id is answered. A bullet that stops naming a frame fails here.
// The negative control is the base, whose docs carry none of the three
// bullets: every term is missing there.
// @reads: docs/architecture/mailbox.md, docs/architecture/chat.md, docs/architecture/metrics.md
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dir, '../../..')

/** The one line of `doc` that starts with `start`, or an empty string. */
const line = (doc: string, start: string) =>
  fs.readFileSync(path.join(root, doc), 'utf8').split('\n').find(text => text.startsWith(start)) ?? ''

/** What each bullet says of a sender that omits the id (contract I1). */
const LEGACY = 'A sender without the id (absent, empty, or not a string) is answered as before'

/** Fails naming every term the bullet lacks, so a failure reads as a list. */
function names(doc: string, start: string, terms: string[]) {
  const bullet = line(doc, start)
  expect(bullet.startsWith(start)).toBe(true)
  expect(terms.filter(term => !bullet.includes(term))).toEqual([])
}

test('the mailbox architecture bullet names the result frames of a keyed mailbox command and hand-off', () => {
  names('docs/architecture/mailbox.md', '- Correlated command results', [
    'team-mailbox-cancel', 'team-mailbox-retry', 'team-mailbox-discard', 'team-mailbox-hand-off',
    'team-mailbox-result', 'team-mailbox-hand-off-result', '`requestId`', '`messageId`', '`action`',
    'to its sender only', 'never the untagged `error`', LEGACY,
  ])
})

test('the chat architecture bullet names the result frame of a keyed chat request command', () => {
  names('docs/architecture/chat.md', '- Correlated chat request results', [
    'chat-approval', 'chat-answer', 'chat-question-hold', 'clientRequestId',
    'chat-request-result', '`sessionId`', '`requestId`', '`action`',
    'to its sender only', 'never the untagged `error`', LEGACY,
  ])
})

test('the metrics architecture bullet names the result frame of a keyed Metrics Refresh', () => {
  names('docs/architecture/metrics.md', '- Metrics Refresh result', [
    'process-metrics-refresh', 'process-metrics-refresh-result', '`requestId`', '`superseded: true`',
    'to its sender only', 'never the untagged `error`', LEGACY,
  ])
})
