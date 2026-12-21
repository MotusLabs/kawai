// Task-detail-pending-feedback W4 against the fixture server. Hold both the
// correlated result and the detail pushes that would remove its control.
import { expect, test, type Locator } from '@playwright/test'
import { rmSync } from 'node:fs'
import { teamHashOf } from '../../src/client/utils/teamLocation'
import { createChat, pagingTeam, tapLive } from './support/pendingFeedback'
import { seedPendingTask } from './support/taskDetailPendingSeed'

test.skip(process.env.KAWAI_CHAT_FIXTURE !== '1', 'Requires development chat fixture')

async function expectWorking(button: Locator) {
  await expect(button).toHaveText('Working…')
  await expect(button).toBeDisabled()
  await expect(button).toHaveAttribute('aria-busy', 'true')
}

async function collapseAndExpand(toggle: Locator, control: Locator) {
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(control).toBeHidden()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expectWorking(control)
}

// @covers: team-command-feedback › Task detail sections show their own request in flight › Accept result shows its pending label
// @covers: team-command-feedback › Task detail sections show their own request in flight › A collapsed section shows the label again
// @covers: team-command-feedback › Task detail sections show their own request in flight › A confirmation keeps its reason across a collapse
test('W4: Save draft, Notify and Accept show their own pending state through the real task view', async ({ page }) => {
  const root = await pagingTeam('kawai-task-detail-pending-')
  try {
    const tap = await tapLive(page)
    await page.goto('/')
    const dev = await createChat(page, root, 'Pending feedback developer', 'devs')
    const { taskId, resultId } = seedPendingTask(root, dev)
    const taskPath = teamHashOf({ teamKey: root, tab: 'tasks', id: taskId })
    await page.evaluate(hash => { window.location.hash = hash }, taskPath)
    const detail = page.getByTestId('task-detail')
    await expect(detail).toHaveAttribute('data-task-id', taskId)
    await expect(detail.getByTestId('task-direction')).toHaveText('Export a CSV report with headers')

    function hold(type: 'team-task-draft' | 'team-task-notify' | 'team-task-accept-result') {
      tap.holdWhile(frame => (frame.type === 'team-task-detail' && frame.detail.task.id === taskId) ||
        (frame.type === 'team-task-result' && frame.requestId === tap.frames(type)[0]?.requestId))
      return async () => {
        const response = () => tap.held().find(frame => frame.type === 'team-task-result')
        await expect.poll(response).toMatchObject({ requestId: tap.frames(type)[0]!.requestId })
        expect(response()).not.toHaveProperty('error')
        tap.holdWhile(() => false)
        while (tap.held().length) tap.releaseOne()
      }
    }

    await test.step('C13 holds Save draft and disables both Publish controls', async () => {
      const editor = detail.getByTestId('task-direction-editor')
      await editor.getByLabel('Draft direction').fill('Export a CSV report with a totals row')
      await editor.getByLabel('Rationale').fill('Show the report total')
      const save = editor.getByTestId('task-save-draft')
      const publish = editor.getByTestId('task-publish')
      const publishNotify = editor.getByTestId('task-publish-notify')
      await expect(publish).toBeEnabled()
      await expect(publishNotify).toBeEnabled()
      const release = hold('team-task-draft')
      await save.click()
      await expectWorking(save)
      await expect(publish).toHaveText('Publish revision 3')
      await expect(publishNotify).toHaveText('Publish and notify')
      for (const other of [publish, publishNotify]) {
        await expect(other).toBeDisabled()
        await expect(other).not.toHaveAttribute('aria-busy', /.*/)
      }
      expect(tap.frames('team-task-draft')).toMatchObject([{ taskId, action: 'save', direction: 'Export a CSV report with a totals row' }])
      await release()
      await expect(save).toHaveText('Save draft')
      await expect(editor.getByTestId('task-draft-status')).toContainText('based on revision 2')
    })

    await test.step('C7 holds Notify through a Publications collapse', async () => {
      const publication = detail.locator('[data-testid="task-publication"][data-revision="2"]')
      const notify = publication.getByTestId('task-notify')
      const release = hold('team-task-notify')
      await notify.click()
      await expectWorking(notify)
      await collapseAndExpand(detail.getByTestId('task-section-toggle-Publications'), notify)
      expect(tap.frames('team-task-notify')).toMatchObject([{ taskId, revision: 2, requestKey: expect.any(String) }])
      await release()
      await expect(notify).toHaveCount(0)
      await expect(publication.getByTestId('recipient-notice')).not.toHaveText('Not notified')
    })

    await test.step('C1 retains the sent reason and pending label when Results remounts', async () => {
      await detail.getByTestId('task-accept').click()
      const confirmation = detail.getByTestId('task-accept-confirm')
      const reason = confirmation.getByRole('textbox', { name: 'Acceptance reason' })
      const accept = confirmation.getByTestId('task-accept-confirm-button')
      const recheck = detail.getByTestId('task-recheck')
      await reason.fill('Headers were verified separately')
      const release = hold('team-task-accept-result')
      await accept.click()
      await expectWorking(accept)
      await expect(reason).toBeDisabled()
      await expect(recheck).toHaveText('Recheck')
      await expect(recheck).toBeDisabled()
      await expect(recheck).not.toHaveAttribute('aria-busy', /.*/)
      await collapseAndExpand(detail.getByTestId('task-section-toggle-Results'), accept)
      await expect(reason).toHaveValue('Headers were verified separately')
      expect(tap.frames('team-task-accept-result')).toMatchObject([{ taskId, resultId, reason: 'Headers were verified separately' }])
      await release()
      await expect(confirmation).toHaveCount(0)
      await expect(detail.getByTestId('task-detail-status')).toHaveText('done')
      await expect(recheck).toBeEnabled()
    })
  } finally {
    rmSync(root, { force: true, recursive: true })
  }
})
