// Short tool handles for collapsed rows: the shared raw handle
// (`toolCallHandle`) with path handles made relative to the project, or the
// handle the server delivered beside a withheld input. Unknown tools keep
// their bare name.
import type { ChatEvent } from '@shared/chat'
import { toolCallHandle } from '../../../shared/toolCallHandle'

/** First usable handle on one line; null keeps the bare tool name. */
export function toolCallDetail(tool: string, input: unknown, projectPath?: string): string | null {
  const handle = toolCallHandle(tool, input)
  if (handle === null) return null
  return handle.path ? relativeToProject(handle.text, projectPath) : handle.text
}

/**
 * A delivered call's handle: from its input, or, when the server withheld
 * the input (quiet-tool-rows D2), from the handle delivered beside it, made
 * relative when it is a path. A withheld input with no handle reads null.
 */
export function deliveredCallDetail(call: Extract<ChatEvent, { type: 'tool_call' }>, projectPath?: string): string | null {
  if (!call.inputElided) return toolCallDetail(call.tool, call.input, projectPath)
  if (!call.handle) return null
  return call.handle.path ? relativeToProject(call.handle.text, projectPath) : call.handle.text
}

/**
 * `path` shown relative to `projectPath` when inside it: equal paths (after
 * removing trailing slashes) become `.`, a `<project>/` prefix is removed,
 * and anything else — outside, sharing only a name prefix, or relative — is
 * returned unchanged.
 */
export function relativeToProject(path: string, projectPath?: string): string {
  if (!projectPath) return path
  const project = stripTrailingSlashes(projectPath)
  const target = stripTrailingSlashes(path)
  if (target === project) return '.'
  const prefix = project === '/' ? '/' : `${project}/`
  return target.startsWith(prefix) ? target.slice(prefix.length) : path
}

const stripTrailingSlashes = (value: string): string => value.replace(/\/+$/, '') || '/'
