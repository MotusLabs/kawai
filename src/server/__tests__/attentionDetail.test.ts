// Table AD of team-workspace-redesign/design.md (D3): the approval and
// question items the workspace read model raises carry what Today's inline
// control needs — the session and request ids, the tool and its redacted
// command, or the question set — through the real attention registry.
import { describe, expect, test } from 'bun:test'
import type { ChatPendingRequest } from '../../shared/chat'
import type { ChatSessionRecord } from '../db'
import { attentionItems, type AttentionInput } from '../team/workspaceRead'
import { requestDetail } from '../team/attentionDetail'

const record: ChatSessionRecord = {
  sessionId: 'chat-1', name: 'Dev one', projectPath: '/repo', sdkSessionId: null, status: 'waiting',
  createdAt: '2026-10-14T00:00:00Z', lastActivityAt: '2026-10-14T01:00:00Z', taskId: 'task-1',
}
const questions = [{ question: 'Which library?', header: 'Library', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }]

const input = (requests: ChatPendingRequest[]): AttentionInput => ({
  sessions: [{ record, requests }], messages: [], waiting: {},
  taskTitle: () => 'Build', nameOf: id => id, pendingAcceptance: [], outboundViolations: [],
})

describe('AD — attention detail', () => {
  // @covers: team-workspace › Today lists what needs the human and acts in place › Approve from Today
  test('AD1: an approval item carries session id, request id, tool name, and the redacted command', () => {
    const [item] = attentionItems(input([{ kind: 'approval', requestId: 'req-1', tool: 'Bash',
      input: { command: 'curl -H "Authorization: Bearer sk-live-abcdef0123456789" https://example.test' }, at: '2026-10-14T06:00:00Z' }]))
    expect(item!.id).toBe('approval:chat-1:req-1')
    expect(item!.detail).toMatchObject({ kind: 'approval', sessionId: 'chat-1', requestId: 'req-1', tool: 'Bash', truncated: false })
    const command = (item!.detail as { command: string }).command
    expect(command).toBe('curl -H "Authorization:‹redacted›" https://example.test')
    expect(command).not.toContain('sk-live-abcdef0123456789')
    expect(command).toContain('‹redacted›')
  })

  test('AD1 variants: a tool without a command shows its input as JSON; a long command is cut and flagged', () => {
    expect(requestDetail('chat-1', { kind: 'approval', requestId: 'r', tool: 'Edit', input: { file_path: '/repo/a.ts' }, at: 'x' }))
      .toEqual({ kind: 'approval', sessionId: 'chat-1', requestId: 'r', tool: 'Edit', command: '{"file_path":"/repo/a.ts"}', truncated: false })
    expect(requestDetail('chat-1', { kind: 'approval', requestId: 'r', tool: 'Edit', input: undefined, at: 'x' }))
      .toMatchObject({ command: '{}', truncated: false })
    const long = requestDetail('chat-1', { kind: 'approval', requestId: 'r', tool: 'Bash', input: { command: 'echo '.repeat(1000) }, at: 'x' })
    expect(long).toMatchObject({ truncated: true })
    expect((long as { command: string }).command.length).toBeLessThanOrEqual(2000)
  })

  test('AD2: a question item carries session id, request id, and the questions', () => {
    const [item] = attentionItems(input([{ kind: 'question', requestId: 'req-2', questions, at: '2026-10-14T06:30:00Z' }]))
    expect(item!.id).toBe('question:chat-1:req-2')
    expect(item!.detail).toEqual({ kind: 'question', sessionId: 'chat-1', requestId: 'req-2', questions })
  })

  test('items of other sources carry no detail', () => {
    const items = attentionItems({ ...input([]), messages: [{
      id: 'unc-1', teamId: 'team', toKind: 'group', toId: 'devs', fromKind: 'agent', fromSession: 'chat-9', fromGroup: 'leads',
      originPath: '/repo', priority: 'normal', tags: [], body: 'x', state: 'uncertain', createdAt: '2026-10-14T00:00:00Z',
    } as never] })
    expect(items.map(item => [item.kind, item.detail])).toEqual([['uncertain-delivery', undefined]])
  })
})
