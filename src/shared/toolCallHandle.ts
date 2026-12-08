// The raw one-line handle of a tool call (quiet-tool-rows D2), shared by the
// server, which delivers it beside a withheld input, and the browser, which
// makes path handles relative to the project. Never relativizes. A tool is
// looked up as an own property only, so inherited names (`constructor`,
// `toString`, `__proto__`) are unknown tools and return null.
type ToolHandleFieldRule = {
  fields: string[]
  /** Fields that hold a path (a subset of `fields`). */
  pathFields?: string[]
}

type ToolHandleSpec =
  | ToolHandleFieldRule
  | { format: (input: Record<string, unknown>) => string | null }

export type ToolCallHandle = { text: string; path: boolean }

const TOOL_HANDLES: Record<string, ToolHandleSpec> = {
  Read: { fields: ['file_path'], pathFields: ['file_path'] },
  Write: { fields: ['file_path'], pathFields: ['file_path'] },
  Edit: { fields: ['file_path'], pathFields: ['file_path'] },
  NotebookEdit: { fields: ['notebook_path'], pathFields: ['notebook_path'] },
  Bash: { fields: ['description', 'command'] },
  Glob: { fields: ['pattern'] },
  Grep: { fields: ['pattern'] },
  WebFetch: { fields: ['url'] },
  WebSearch: { fields: ['query'] },
  ToolSearch: { fields: ['query'] },
  Agent: { fields: ['description'] },
  Task: { fields: ['description'] },
  Monitor: { fields: ['description'] },
  Skill: { fields: ['skill'] },
  TaskCreate: { fields: ['subject'] },
  TaskStop: { fields: ['task_id'] },
  TaskOutput: { fields: ['task_id'] },
  // `path` is a path, `name` never is; `path` wins when both are usable.
  EnterWorktree: { fields: ['path', 'name'], pathFields: ['path'] },
  // Never `plan`, which is a whole markdown document.
  ExitPlanMode: { fields: ['planFilePath'], pathFields: ['planFilePath'] },
  TaskUpdate: { format: formatTaskUpdate },
  AskUserQuestion: { format: formatAskUserQuestion },
}

/** First usable handle on one line, and whether it came from a path field; null for none. */
export function toolCallHandle(tool: string, input: unknown): ToolCallHandle | null {
  if (!Object.hasOwn(TOOL_HANDLES, tool)) return null
  const spec = TOOL_HANDLES[tool]
  const fields = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
  if ('format' in spec) {
    const text = spec.format(fields)
    return text === null ? null : { text, path: false }
  }
  for (const field of spec.fields) {
    const text = usableText(fields[field])
    if (text !== null) return { text, path: spec.pathFields?.includes(field) ?? false }
  }
  return null
}

/** `Task <taskId> → <status>`, dropping the half that is missing. */
function formatTaskUpdate(input: Record<string, unknown>): string | null {
  const taskId = usableText(input.taskId)
  const status = usableText(input.status)
  if (taskId === null && status === null) return null
  if (taskId === null) return `→ ${status}`
  if (status === null) return `Task ${taskId}`
  return `Task ${taskId} → ${status}`
}

/** The first question's `header`, with a question count past one question. */
function formatAskUserQuestion(input: Record<string, unknown>): string | null {
  if (!Array.isArray(input.questions)) return null
  const first = input.questions[0]
  const header = typeof first === 'object' && first !== null ? usableText((first as Record<string, unknown>).header) : null
  if (header === null) return null
  return input.questions.length > 1 ? `${header} · ${input.questions.length} questions` : header
}

const usableText = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const text = value.replace(/\r\n|\r|\n/g, ' ').trim()
  return text || null
}
