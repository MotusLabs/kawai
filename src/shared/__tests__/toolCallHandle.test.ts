// Table H of quiet-tool-rows (design, "H — the handle rules"): the shared raw
// handle and the client's relativizing wrapper built on it.
import { describe, expect, test } from 'bun:test'
import { toolCallHandle } from '../toolCallHandle'
import { toolCallDetail } from '../../client/components/chat/toolCallLabel'

// The mapped cases of `toolCallLabel.test.ts`, with the string each gives
// without a project path and with `/repo`.
const LABEL_CASES: Array<[tool: string, input: unknown, bare: string | null, inRepo: string | null]> = [
  ['Read', { file_path: '/repo/src/index.ts' }, '/repo/src/index.ts', 'src/index.ts'],
  ['Write', { file_path: '/repo/out.ts', content: 'line' }, '/repo/out.ts', 'out.ts'],
  ['Edit', { file_path: '/repo/a.ts', old_string: 'x', new_string: 'y' }, '/repo/a.ts', 'a.ts'],
  ['NotebookEdit', { notebook_path: '/repo/nb.ipynb' }, '/repo/nb.ipynb', 'nb.ipynb'],
  ['Bash', { command: 'ls' }, 'ls', 'ls'],
  ['Bash', { description: 'Run unit tests', command: 'bun test' }, 'Run unit tests', 'Run unit tests'],
  ['Bash', { description: '   ', command: 'bun test' }, 'bun test', 'bun test'],
  ['Bash', {}, null, null],
  ['Glob', { pattern: '*.ts' }, '*.ts', '*.ts'],
  ['Grep', { pattern: 'TODO' }, 'TODO', 'TODO'],
  ['WebFetch', { url: 'https://example.com' }, 'https://example.com', 'https://example.com'],
  ['WebSearch', { query: 'bun test runner' }, 'bun test runner', 'bun test runner'],
  ['ToolSearch', { query: 'browser tools' }, 'browser tools', 'browser tools'],
  ['Agent', { description: 'research npm options' }, 'research npm options', 'research npm options'],
  ['Task', { description: 'fix the flaky test' }, 'fix the flaky test', 'fix the flaky test'],
  ['Monitor', { description: 'watch deploy.log' }, 'watch deploy.log', 'watch deploy.log'],
  ['Skill', { skill: 'dataviz' }, 'dataviz', 'dataviz'],
  ['Skill', undefined, null, null],
  ['TaskCreate', { subject: 'Add auth' }, 'Add auth', 'Add auth'],
  ['TaskStop', { task_id: 'task-123' }, 'task-123', 'task-123'],
  ['TaskOutput', { task_id: 'task-123' }, 'task-123', 'task-123'],
  ['EnterWorktree', { path: '/repo/.worktrees/docs' }, '/repo/.worktrees/docs', '.worktrees/docs'],
  ['EnterWorktree', { name: '/repo/docs' }, '/repo/docs', '/repo/docs'],
  ['EnterWorktree', { path: ' ', name: 'docs' }, 'docs', 'docs'],
  ['ExitPlanMode', { planFilePath: '/repo/.claude/plans/p.md', plan: '# Doc' }, '/repo/.claude/plans/p.md', '.claude/plans/p.md'],
  ['TaskUpdate', { taskId: '1', status: 'in_progress' }, 'Task 1 → in_progress', 'Task 1 → in_progress'],
  ['TaskUpdate', {}, null, null],
  ['AskUserQuestion', { questions: [{ header: 'Spec sync' }, { header: 'Archive' }] }, 'Spec sync · 2 questions', 'Spec sync · 2 questions'],
  ['Read', { file_path: '/etc/hosts' }, '/etc/hosts', '/etc/hosts'],
  ['Read', { file_path: ' ' }, null, null],
  ['mcp__github__create_issue', { title: 'Fix the thing' }, null, null],
]

const INHERITED_NAMES = ['constructor', 'toString', '__proto__', 'hasOwnProperty']

describe('table H: toolCallHandle and toolCallDetail', () => {
  test('H1: toolCallDetail gives the same strings as before, with and without a project path', () => {
    for (const [tool, input, bare, inRepo] of LABEL_CASES) {
      expect([tool, toolCallDetail(tool, input)]).toEqual([tool, bare])
      expect([tool, toolCallDetail(tool, input, '/repo')]).toEqual([tool, inRepo])
    }
  })

  test('H2: the raw handle of a Read path is absolute and marked as a path', () => {
    expect(toolCallHandle('Read', { file_path: '/repo/src/index.ts' })).toEqual({ text: '/repo/src/index.ts', path: true })
  })

  test('H3: EnterWorktree name is not a path, and line breaks become spaces', () => {
    expect(toolCallHandle('EnterWorktree', { name: '/repo/docs' })).toEqual({ text: '/repo/docs', path: false })
    expect(toolCallHandle('Bash', { command: 'a\nb' })).toEqual({ text: 'a b', path: false })
  })

  // @covers: chat-sessions › Collapsed tool entries show a short handle › A tool name that matches a built-in property is unknown
  test('H4: inherited property names are unknown tools and return null without throwing', () => {
    for (const tool of INHERITED_NAMES) {
      const input = { file_path: '/repo/a.ts', description: 'x', command: 'y' }
      expect([tool, toolCallHandle(tool, input)]).toEqual([tool, null])
      expect([tool, toolCallDetail(tool, input)]).toEqual([tool, null])
      expect([tool, toolCallDetail(tool, input, '/repo')]).toEqual([tool, null])
    }
  })
})
