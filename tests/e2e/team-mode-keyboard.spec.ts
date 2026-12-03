// AX1 keyboard walk against the SDK-free fixture (team-workspace-redesign
// 5.2): with Tab, Enter, Space, and the ⌘. / ⌘K shortcuts only, the M flows —
// Team from Sessions (M1/M2), ⌘. both ways keeping the selected chat, ⌘.
// ignored in a text field (M7), Sessions (M3), browser Back (M8), an agent
// row's chat with Back to Team (M4/M5), and a navigator selection dropping it
// (M6) — then one Today action per D3 kind (TD1–TD10), each control showing a
// visible focus ring when reached. Approvals, decisions, a stopped change,
// a held delivery, a stuck task, and a result awaiting acceptance come from
// the live server (the fixture's approval, and rows seeded with its own
// stores); a question, a plan condition, an outbound violation, and an
// unknown kind cannot be raised by the fixture, so they are appended to the
// server's own workspace frames. The test asserts the command frame each
// action sends (Retry is held back from the server, so no stage re-runs) or
// the area each navigation opens. Written for CI; run locally only on a spare
// E2E_PORT after `bun run build`.
import { expect, test } from '@playwright/test'
import { rmSync } from 'node:fs'
import type { AttentionItem } from '../../src/shared/teamWorkspace'
import { createChat, resultsTeam, say } from './support/taskResults'
import { seedMail } from './support/workspaceSeed'
import { openToday } from './support/teamAreas'
import { expectFocusRing, go, pressOn, recordSent, seedDecision, seedTask, tabTo } from './support/teamMode'

test.skip(process.env.AGENTBOARD_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

const COMMANDS = new Set(['chat-approval', 'chat-answer', 'team-plan-decide', 'team-task-accept-result', 'team-mailbox-retry',
  'team-plan-execution-retry', 'team-workspace-rework-ack'])

const human = { kind: 'human' as const, id: null, label: 'Human' }
const synthetic = (kind: string, sourceId: string, cause: string, link: AttentionItem['link'], detail?: AttentionItem['detail']): AttentionItem => ({
  id: `${kind}:${sourceId}`, kind, cause, owner: human, impact: {}, nextAction: 'Act', link, requiresHuman: true, ...(detail ? { detail } : {}),
})

test('AX1: keyboard only — the M flows, then one Today action per D3 kind, each with a visible focus ring', async ({ page }) => {
  test.setTimeout(300_000)
  const team = resultsTeam()
  const extra = { teamPath: team.root, items: [] as AttentionItem[] }
  const sent = await recordSent(page, COMMANDS, { swallow: new Set(['team-plan-execution-retry']), extra })
  const once = (type: string) => expect.poll(() => sent.filter(entry => entry.message.type === type).map(entry => entry.message), { timeout: 15_000 })
  try {
    await page.goto('/')
    const lead = await createChat(page, team.root, 'TM keys lead', 'leads')
    const dev = await createChat(page, team.root, 'TM keys dev', 'devs')
    const chatName = page.getByTestId('chat-name')

    // M1/M2: Team from Sessions by keyboard opens the dev's team on Today.
    await expect(chatName).toHaveText('TM keys dev')
    await pressOn(page, page.getByTestId('mode-team'))
    await expect(page.getByTestId('team-shell')).toBeVisible()
    await expect(page.getByTestId('team-area-body-today')).toBeVisible()
    // ⌘. to Sessions keeps the selected chat; ⌘. back returns to the same location.
    await page.keyboard.press('Control+Period')
    await expect(page.getByTestId('sessions-shell')).toBeVisible()
    await expect(chatName).toHaveText('TM keys dev')
    await page.keyboard.press('Control+Period')
    await expect(page.getByTestId('team-area-body-today')).toBeVisible()
    // M7: ⌘. in a text field (the palette's search) stays in Team; Esc closes the palette.
    await page.keyboard.press('Control+KeyK')
    await expect(page.getByTestId('command-palette-input')).toBeFocused()
    await page.keyboard.press('Control+Period')
    await expect(page.getByTestId('team-shell')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('command-palette')).toHaveCount(0)
    // M3: Sessions by keyboard leaves the team route; M8: Back returns to it.
    await pressOn(page, page.getByTestId('mode-sessions'))
    await expect(page.getByTestId('sessions-shell')).toBeVisible()
    expect(page.url()).not.toContain('#/team/')
    await page.goBack()
    await expect(page.getByTestId('team-area-body-today')).toBeVisible()
    // M4/M5: an agent row's chat by keyboard offers Back to Team, which returns to Agents.
    await go(page, team.root, 'agents')
    const leadRow = page.locator(`[data-testid="member-session"][data-session-id="${lead}"] button`)
    await pressOn(page, leadRow)
    await expect(chatName).toHaveText('TM keys lead')
    await pressOn(page, page.getByTestId('back-to-team'))
    await expect(page.getByTestId('agents')).toBeVisible()
    // M6: selecting another chat in the navigator by keyboard drops Back to Team.
    await pressOn(page, leadRow)
    await expect(page.getByTestId('back-to-team')).toBeVisible()
    await pressOn(page, page.locator(`[data-testid="session-card"][data-session-id="${dev}"]`), 'Enter', true)
    await expect(chatName).toHaveText('TM keys dev')
    await expect(page.getByTestId('back-to-team')).toHaveCount(0)

    // One item per D3 kind: live ones from the fixture and the server's stores…
    await say(page, lead, 'approval')
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible()
    const plan = seedDecision(team.root, lead, 'TM keys plan', 'TM keys which scope?', true)
    seedMail({ root: team.root, fromSession: lead, fromGroup: 'leads', body: 'TM keys held', toKind: 'session', toId: dev, uncertainFor: dev })
    const stuck = seedTask({ repo: team.root, session: dev, title: 'TM keys stuck', rounds: 3 })
    seedTask({ repo: team.root, session: dev, title: 'TM keys accept', acceptance: true })
    // …and the kinds the fixture cannot raise, appended to the server's workspace frames.
    extra.items = [
      synthetic('question', 'tm-keys-question', 'TM keys question', { kind: 'chat', id: lead },
        { kind: 'question', sessionId: lead, requestId: 'tm-keys-question', questions: [{ question: 'TM keys pick a side?', header: 'Side', multiSelect: false, options: [{ label: 'Left' }, { label: 'Right' }] }] }),
      synthetic('plan-condition', 'tm-keys-condition', 'TM keys condition', { kind: 'plan', id: plan.planId, planId: plan.planId }),
      synthetic('outbound-violation', 'tm-keys-outbound', 'TM keys outbound', { kind: 'audit', id: '' }),
      synthetic('tm-keys-unknown', 'tm-keys-unknown', 'TM keys unknown', { kind: 'task', id: stuck }),
    ]
    // A turn in the team is the wake-up for the seeded rows.
    await say(page, dev, 'hello')
    await expect(page.getByTestId('chat-transcript')).toContainText('Fixture response')
    await openToday(page, team.root)

    const itemOf = (kind: string) => page.getByTestId('attention-human').locator(`[data-testid="attention-item"][data-kind="${kind}"]`)
    // A resolved item hands focus and the expanded slot to the item now in its
    // place (TY2), so the walk waits for it to leave before moving on, and an
    // item that inherited the expanded slot is not toggled shut.
    const expand = async (kind: string) => {
      await expect(itemOf(kind)).toHaveCount(1, { timeout: 30_000 })
      const toggle = itemOf(kind).getByTestId('attention-expand')
      if (await toggle.getAttribute('aria-expanded') !== 'true') await pressOn(page, toggle)
      return itemOf(kind).getByTestId('attention-control')
    }
    const resolved = (kind: string) => expect(itemOf(kind)).toHaveCount(0, { timeout: 30_000 })

    // TD1: Approve once.
    await pressOn(page, (await expand('approval')).getByTestId('today-approve'))
    await once('chat-approval').toEqual([expect.objectContaining({ decision: 'allow' })])
    await resolved('approval')
    // TD2: the question form — Space picks an option, Enter submits.
    const question = await expand('question')
    await pressOn(page, question.getByRole('radio', { name: 'Left' }), 'Space')
    await pressOn(page, question.getByRole('button', { name: 'Submit answers' }))
    await once('chat-answer').toEqual([expect.objectContaining({ sessionId: lead, requestId: 'tm-keys-question' })])
    // TD3: the decision card — Answer, an option, a rationale, Confirm.
    const decision = await expand('decision-question')
    await pressOn(page, decision.getByTestId('plan-decision-answer'))
    const dialog = decision.getByTestId('plan-decision-answer-dialog')
    await pressOn(page, dialog.getByLabel('Option 1: Narrow'), 'Space')
    await tabTo(page, dialog.getByLabel('answer rationale'))
    await expectFocusRing(dialog.getByLabel('answer rationale'))
    await page.keyboard.type('Decided by keyboard')
    await pressOn(page, decision.getByTestId('plan-decision-answer-confirm'))
    await once('team-plan-decide').toEqual([expect.objectContaining({ planId: plan.planId, cardId: plan.cardId, optionIndex: 1 })])
    await resolved('decision-question')
    // TD4: Accept result, then its confirmation.
    const acceptance = await expand('pending-acceptance')
    await pressOn(page, acceptance.getByTestId('task-accept'))
    await pressOn(page, acceptance.getByTestId('task-accept-confirm-button'))
    await once('team-task-accept-result').toHaveLength(1)
    await resolved('pending-acceptance')
    // TD5: Retry the held delivery.
    await pressOn(page, (await expand('uncertain-delivery')).getByTestId('today-retry'))
    await once('team-mailbox-retry').toHaveLength(1)
    // TD6: Retry the stopped change, then confirm (held back from the server).
    const stopped = await expand('plan-stop')
    await pressOn(page, stopped.getByTestId('plan-execution-retry-command'))
    await pressOn(page, stopped.getByTestId('plan-execution-retry-command-confirm'))
    await once('team-plan-execution-retry').toEqual([expect.objectContaining({ change: 'phone-api' })])
    // TD8: Let it continue.
    await pressOn(page, (await expand('rework-stuck')).getByTestId('today-rework-continue'))
    await once('team-workspace-rework-ack').toEqual([expect.objectContaining({ taskId: stuck, rounds: 3 })])
    await resolved('rework-stuck')
    // TD7, TD9, TD10: Open plan, Open audit, and Open navigate to the area that holds the action.
    for (const [kind, area] of [['plan-condition', 'plans'], ['outbound-violation', 'audit'], ['tm-keys-unknown', 'tasks']] as const) {
      await pressOn(page, (await expand(kind)).getByTestId('today-open-button'))
      await expect(page.getByTestId(`team-area-body-${area}`)).toBeVisible()
      await openToday(page, team.root)
    }
  } finally { rmSync(team.root, { recursive: true, force: true }) }
})
