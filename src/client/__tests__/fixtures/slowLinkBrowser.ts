// Run with Bun from a disposable tree after building dist/client. The real
// app serves on a loopback port and owns a fresh database for this run.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chromium, expect } from '@playwright/test'
import type { ClientMessage, ServerMessage } from '@shared/types'
import { fixtureTmuxSocketEnv } from '../../../server/__tests__/helpers/fixtureTmuxSocket'

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'kawai-slow-link-fixture-')))
const teamPath = path.join(root, 'team')
const listener = Promise.withResolvers<number>()
const child = Bun.spawn([process.execPath, 'src/server/__tests__/helpers/slowLinkApp.ts', root], {
  env: {
    PATH: process.env.PATH, KAWAI_TEST_DB_TEMPLATE: process.env.KAWAI_TEST_DB_TEMPLATE,
    HOME: root, XDG_CONFIG_HOME: root, KAWAI_DB_PATH: path.join(root, 'team.db'),
    CLAUDE_CONFIG_DIR: path.join(root, 'claude'), CODEX_HOME: path.join(root, 'codex'),
    KAWAI_STATIC_DIR: path.resolve('dist/client'), KAWAI_PROJECT_DIR: root, KAWAI_LOG_POLL_MS: '0',
    LOG_FILE: path.join(root, 'server.log'), HOSTNAME: '127.0.0.1', PORT: '4040', TMUX_SESSION: 'slow-link-fixture', NODE_ENV: 'test',
    // The child refuses to start without its private tmux socket directory,
    // and the startup listing must not read the host's tmux either way.
    ...fixtureTmuxSocketEnv(root),
  },
  stdout: 'ignore', stderr: 'inherit',
  ipc(message) {
    if (message && typeof message === 'object' && 'port' in message && typeof message.port === 'number') listener.resolve(message.port)
  },
})
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
try {
  const port = await Promise.race([
    listener.promise,
    child.exited.then(code => { throw new Error(`Team fixture exited ${code}`) }),
    Bun.sleep(10_000).then(() => { throw new Error('Team fixture startup timed out') }),
  ])
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const sent: ClientMessage[] = []
  const received: ServerMessage[] = []
  const requested: string[][] = []
  page.on('websocket', socket => {
    socket.on('framesent', ({ payload }) => { try { sent.push(JSON.parse(String(payload)) as ClientMessage) } catch {} })
    socket.on('framereceived', ({ payload }) => { try { received.push(JSON.parse(String(payload)) as ServerMessage) } catch {} })
  })
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.pathname === '/api/chat/sessions/rows') requested.push((url.searchParams.get('ids') ?? '').split(','))
  })
  const latestOpen = () => sent.filter(message => message.type === 'team-workspace-open').at(-1)
  const snapshotFor = (requestId: string | undefined) => received.find(message =>
    message.type === 'team-workspace-snapshot' && message.requestId === requestId)
  await page.goto(`http://127.0.0.1:${port}/#/team/${encodeURIComponent(teamPath)}/today`)
  await expect(page.getByTestId('today-summary')).toBeVisible()
  await expect(page.getByTestId('mode-team')).toHaveAccessibleName(/1 item needs you/)
  const today = latestOpen()!
  assert(today.requestId && today.closedRows === undefined)
  const snapshot = snapshotFor(today.requestId)
  assert(snapshot?.type === 'team-workspace-snapshot' && snapshot.closedRows === false)
  assert.deepEqual(snapshot.tasks.map(task => task.id).sort(), ['task-baseline', 'task-open'])
  await expect.poll(() => requested).toEqual([['chat-open-accountable']])
  await page.getByTestId('team-area-agents').click()
  await expect(page.getByTestId('agents-header')).toBeVisible()
  assert.deepEqual(requested, [['chat-open-accountable']])

  await page.getByTestId('team-area-tasks').click()
  await expect.poll(() => latestOpen()?.closedRows).toBe(true)
  const tasks = latestOpen()!
  assert(tasks.requestId && tasks.requestId !== today.requestId)
  await expect.poll(() => snapshotFor(tasks.requestId)?.type).toBe('team-workspace-snapshot')
  const back = page.getByRole('button', { name: 'All tasks', exact: true })
  if (await back.isVisible()) await back.click()
  await page.getByTestId('task-layout-board').click()
  await page.getByTestId('task-filter-status').selectOption('done')
  await page.getByTestId('task-filter-group').selectOption('fixture-devs')
  await expect(page.getByTestId('task-card')).toHaveCount(1)
  await expect(page.getByTestId('task-card')).toContainText('Done fixture task')
  await page.getByTestId('task-filter-clear').click()
  await page.getByRole('searchbox').fill('Cancelled fixture task')
  await expect(page.getByTestId('task-card')).toHaveCount(1)
  await expect(page.getByTestId('task-card')).toContainText('Cancelled fixture task')

  await page.getByTestId('team-area-today').click()
  await expect.poll(() => latestOpen()?.requestId).not.toBe(tasks.requestId)
  await expect.poll(() => snapshotFor(latestOpen()?.requestId)?.type).toBe('team-workspace-snapshot')
  const offset = received.length
  await page.getByTestId('mode-sessions').click()
  await expect.poll(() => latestOpen()?.scope).toBe('attention')
  await expect.poll(() => received.slice(offset).some(message => message.type === 'team-workspace-attention')).toBe(true)
  assert(!received.slice(offset).some(message => message.type === 'team-workspace-snapshot'))
  await expect(page.getByTestId('mode-team')).toHaveAccessibleName(/1 item needs you/)
  await page.getByTestId('mode-team').click()
  await expect(page.getByTestId('today-summary')).toBeVisible()
  assert(latestOpen()?.requestId && latestOpen()?.requestId !== today.requestId)
  console.log('Slow Link browser: Sessions attention scope, Today/Agents named rows, Tasks closed filters and search, and correlated return verified')
} finally {
  await browser?.close()
  child.kill('SIGTERM')
  if (!await Promise.race([child.exited.then(() => true), Bun.sleep(2_000).then(() => false)])) child.kill('SIGKILL')
  await child.exited
  rmSync(root, { recursive: true, force: true })
}
