// Short tool handles for collapsed rows: the shared raw handle
// (`toolCallHandle`) with path handles made relative to the project.
// Unknown tools keep their bare name.
import { toolCallHandle } from '../../../shared/toolCallHandle'

/** First usable handle on one line; null keeps the bare tool name. */
export function toolCallDetail(tool: string, input: unknown, projectPath?: string): string | null {
  const handle = toolCallHandle(tool, input)
  if (handle === null) return null
  return handle.path ? relativeToProject(handle.text, projectPath) : handle.text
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
