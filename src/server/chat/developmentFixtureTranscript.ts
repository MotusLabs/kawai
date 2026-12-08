// Transcript writer for the development chat fixture.
// Real Claude CLI sessions persist JSONL lines under `<getClaudeConfigDir()>/projects/`
// that `receiptTranscript` (mailbox delivery receipts) and `transcriptReplay`
// (attach-replay after restart) read. This module mirrors that file location and
// line format for development-fixture sessions only, strictly bounded to the
// server process environment's `<getClaudeConfigDir()>/projects/`.
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import fs from 'node:fs'
import path from 'node:path'
import { encodeProjectPath, getClaudeConfigDir } from '../logDiscovery'
import { findTranscriptPath } from './transcriptReplay'

function hasPathSeparatorOrNul(value: string): boolean {
  return value.includes('/') || value.includes('\\') || value.includes('\0')
}

/**
 * Whether a fixture session id / resume target is a safe single filename stem:
 * non-empty, no path separators, no `..`, no NUL, and not `.`.
 */
export function isSafeFixtureSessionId(sessionId: string): boolean {
  if (!sessionId || !sessionId.trim()) return false
  if (sessionId === '.' || sessionId === '..') return false
  if (sessionId.includes('..') || hasPathSeparatorOrNul(sessionId)) return false
  return path.basename(sessionId) === sessionId
}

/** Strict lexical containment: `candidate` must be a proper descendant of `root`. */
function isStrictlyInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate))
  return Boolean(rel && rel !== '.' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/**
 * Resolve `<getClaudeConfigDir()>/projects` strictly from the server's
 * `process.env` (CLAUDE_CONFIG_DIR when non-empty, else HOME/.claude — never a
 * session's `options.env` or `os.homedir()`). Returns null when `process.env`
 * supplies no rooted config directory.
 */
function fixtureProjectsRoot(): string | null {
  const configured = (process.env.CLAUDE_CONFIG_DIR ?? '').trim()
  const home = (process.env.HOME || process.env.USERPROFILE || '').trim()
  if (!configured && !home) return null
  const configDir = getClaudeConfigDir()
  if (!configDir || !path.isAbsolute(configDir)) return null
  return path.resolve(configDir, 'projects')
}

/** Verify an existing path resolves strictly inside `projectsRoot` after symlinks. */
function isRealPathContained(projectsRoot: string, targetPath: string): boolean {
  try {
    return isStrictlyInside(fs.realpathSync(projectsRoot), fs.realpathSync(targetPath))
  } catch {
    return false
  }
}

/** True when `target` does not exist yet, or exists as a non-symlink inside `projectsRoot`. */
function isSafeExistingTarget(projectsRoot: string, target: string, kind: 'file' | 'dir'): boolean {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(target)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
  if (stat.isSymbolicLink()) return false
  if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) return false
  return isRealPathContained(projectsRoot, target)
}

/**
 * Resolve the transcript JSONL path for a fixture session inside the server's
 * `<getClaudeConfigDir()>/projects/`.
 * - Unsafe or traversal `sessionId` returns null without touching the filesystem.
 * - When resuming, an existing safe transcript for `sessionId` inside
 *   `projectsRoot` is reused.
 * - Otherwise `<projectsRoot>/<encodedCwd || 'fixture'>/<sessionId>.jsonl`.
 */
export function resolveFixtureTranscriptPath(
  sessionId: string,
  cwd?: string,
  resuming = false,
): string | null {
  if (!isSafeFixtureSessionId(sessionId)) return null
  const projectsRoot = fixtureProjectsRoot()
  if (!projectsRoot) return null

  if (resuming) {
    const existing = findTranscriptPath(sessionId)
    if (existing) {
      if (!isStrictlyInside(projectsRoot, existing)) return null
      if (!isSafeExistingTarget(projectsRoot, existing, 'file')) return null
      return existing
    }
  }

  const encoded = cwd ? encodeProjectPath(cwd) : ''
  const projectDir =
    encoded && encoded !== '.' && encoded !== '..' && !hasPathSeparatorOrNul(encoded) && path.basename(encoded) === encoded
      ? encoded
      : 'fixture'
  const candidate = path.resolve(projectsRoot, projectDir, `${sessionId}.jsonl`)
  if (!isStrictlyInside(projectsRoot, candidate)) return null
  if (!isSafeExistingTarget(projectsRoot, path.dirname(candidate), 'dir')) return null
  if (!isSafeExistingTarget(projectsRoot, candidate, 'file')) return null
  return candidate
}

/** Per-query writer that mirrors Claude CLI JSONL rows for fixture sessions. */
export interface FixtureTranscriptWriter {
  recordUserPrompt(message: SDKUserMessage): boolean
  recordSdkMessage(sdkMessage: SDKMessage): boolean
}

export function createFixtureTranscriptWriter(
  sessionId: string,
  rawCwd?: string,
  resuming = false,
): FixtureTranscriptWriter {
  const cwd = typeof rawCwd === 'string' && rawCwd.trim() !== '' ? rawCwd : undefined
  let resolvedPath: string | null | undefined

  const resolveOnce = (): string | null => {
    if (resolvedPath === undefined) {
      resolvedPath = resolveFixtureTranscriptPath(sessionId, cwd, resuming)
    }
    return resolvedPath
  }

  const append = (record: Record<string, unknown>): boolean => {
    const filePath = resolveOnce()
    if (!filePath) return false
    const projectsRoot = fixtureProjectsRoot()
    if (!projectsRoot || !isStrictlyInside(projectsRoot, filePath)) return false
    const dir = path.dirname(filePath)
    if (!isStrictlyInside(projectsRoot, dir)) return false
    if (!isSafeExistingTarget(projectsRoot, dir, 'dir')) return false
    if (!isSafeExistingTarget(projectsRoot, filePath, 'file')) return false
    try {
      fs.mkdirSync(dir, { recursive: true })
      if (!isRealPathContained(projectsRoot, dir)) return false
      const flags =
        fs.constants.O_RDWR |
        fs.constants.O_APPEND |
        fs.constants.O_CREAT |
        (fs.constants.O_NOFOLLOW ?? 0)
      const fd = fs.openSync(filePath, flags, 0o600)
      try {
        let prefix = ''
        const size = fs.fstatSync(fd).size
        if (size > 0) {
          const tail = Buffer.alloc(1)
          if (fs.readSync(fd, tail, 0, 1, size - 1) === 1 && tail[0] !== 0x0a) prefix = '\n'
        }
        fs.writeSync(fd, `${prefix}${JSON.stringify(record)}\n`, undefined, 'utf8')
      } finally {
        fs.closeSync(fd)
      }
      return true
    } catch {
      return false
    }
  }

  return {
    recordUserPrompt(message: SDKUserMessage): boolean {
      return append({
        type: 'user',
        uuid: typeof message.uuid === 'string' && message.uuid ? message.uuid : crypto.randomUUID(),
        sessionId,
        timestamp: new Date().toISOString(),
        ...(cwd ? { cwd } : {}),
        isSidechain: false,
        parent_tool_use_id: null,
        message: { role: 'user', content: message.message.content },
      })
    },

    recordSdkMessage(sdkMessage: SDKMessage): boolean {
      const raw = sdkMessage as Record<string, unknown>
      const uuid = typeof raw.uuid === 'string' && raw.uuid ? raw.uuid : crypto.randomUUID()
      const timestamp = new Date().toISOString()
      const cwdField = cwd ? { cwd } : {}
      const parentToolUseId = typeof raw.parent_tool_use_id === 'string' ? raw.parent_tool_use_id : null

      if (raw.type === 'assistant') {
        const hasError = typeof raw.error === 'string' && raw.error !== ''
        return append({
          type: 'assistant',
          uuid,
          sessionId,
          timestamp,
          ...cwdField,
          isSidechain: parentToolUseId !== null,
          parent_tool_use_id: parentToolUseId,
          ...(hasError ? { isApiErrorMessage: true } : {}),
          message: raw.message,
        })
      }
      if (raw.type === 'user') {
        return append({
          type: 'user',
          uuid,
          sessionId,
          timestamp,
          ...cwdField,
          isSidechain: parentToolUseId !== null,
          parent_tool_use_id: parentToolUseId,
          message: raw.message,
        })
      }
      if (raw.type === 'system' && raw.subtype === 'compact_boundary') {
        return append({
          type: 'system',
          subtype: 'compact_boundary',
          uuid,
          sessionId,
          timestamp,
          ...cwdField,
          ...(raw.compact_metadata !== undefined ? { compactMetadata: raw.compact_metadata } : {}),
        })
      }
      return false
    },
  }
}
