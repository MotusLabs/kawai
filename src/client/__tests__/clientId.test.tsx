// The client id fallback (chat-held-messages F6, extended to every client
// request id): the helper and one production team command frame work without
// a secure context, where crypto.randomUUID is absent on plain HTTP.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import TeamTasksPanel from '../components/team/TeamTasksView'
import { useTeamTaskStore } from '../stores/teamTaskStore'
import { newClientId } from '../utils/clientId'

describe('without crypto.randomUUID (non-secure context)', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  const own = Object.getOwnPropertyDescriptor(crypto, 'randomUUID')
  beforeEach(() => { Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true, writable: true }) })
  afterEach(() => {
    if (own) Object.defineProperty(crypto, 'randomUUID', own)
    else delete (crypto as { randomUUID?: unknown }).randomUUID
    useTeamTaskStore.setState({ views: {} })
  })

  test('newClientId returns distinct, well-formed v4 ids', () => {
    expect(typeof crypto.randomUUID).toBe('undefined')
    const ids = Array.from({ length: 64 }, () => newClientId())
    for (const id of ids) expect(id).toMatch(UUID)
    expect(new Set(ids).size).toBe(64)
  })

  test('the task list still sends its team-task-targets frame on mount', () => {
    useTeamTaskStore.getState().open('dev')
    const view = { ...useTeamTaskStore.getState().views.dev!, loading: false, tasks: [] }
    const sent: ClientMessage[] = []
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <TeamTasksPanel teamPath="dev" projectPath="/repo" view={view} sendMessage={message => sent.push(message)} connected />,
      )
    })
    expect(sent.filter(message => message.type === 'team-task-targets')).toEqual([
      { type: 'team-task-targets', teamPath: 'dev', requestId: expect.stringMatching(UUID) },
    ])
    act(() => renderer.unmount())
  })
})
