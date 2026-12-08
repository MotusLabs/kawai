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

interface FixtureBoundary {
  /** Base configured directory (`HOME`/`USERPROFILE` when `CLAUDE_CONFIG_DIR` is unset, else `CLAUDE_CONFIG_DIR`). */
  anchorDir: string
  /** Directory segments from `anchorDir` down to `<configDir>/projects`. */
  rootSegments: string[]
  /** `<configDir>/projects`. */
  projectsRoot: string
}

/**
 * Resolve `<getClaudeConfigDir()>/projects` strictly from the server's
 * `process.env` (CLAUDE_CONFIG_DIR when non-empty, else HOME/.claude — never a
 * session's `options.env` or `os.homedir()`). Returns null when `process.env`
 * supplies no rooted config directory.
 */
function fixtureBoundary(): FixtureBoundary | null {
  const configured = (process.env.CLAUDE_CONFIG_DIR ?? '').trim()
  const home = (process.env.HOME || process.env.USERPROFILE || '').trim()
  if (!configured && !home) return null
  const configDir = getClaudeConfigDir()
  if (!configDir || !path.isAbsolute(configDir)) return null
  const resolvedConfig = path.resolve(configDir)
  const projectsRoot = path.resolve(resolvedConfig, 'projects')
  if (!configured) {
    if (!path.isAbsolute(home)) return null
    const resolvedHome = path.resolve(home)
    if (path.resolve(resolvedHome, '.claude') !== resolvedConfig) return null
    return {
      anchorDir: resolvedHome,
      rootSegments: ['.claude', 'projects'],
      projectsRoot,
    }
  }
  return {
    anchorDir: resolvedConfig,
    rootSegments: ['projects'],
    projectsRoot,
  }
}

/** Split `dir` relative to `projectsRoot` into safe path segments (empty when `dir === projectsRoot`). */
function relativeDirSegments(projectsRoot: string, dir: string): string[] | null {
  const rel = path.relative(path.resolve(projectsRoot), path.resolve(dir))
  if (!rel || rel === '.') return []
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
  const segments = rel.split(path.sep)
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || hasPathSeparatorOrNul(seg)) return null
  }
  return segments
}

/**
 * Walk every directory segment from the configured anchor through `projects`
 * and `relDirSegments`, rejecting symlinks or redirected directories before
 * creating anything. When `create` is true, missing segments are created one
 * segment at a time (never recursive `mkdirSync` across an unverified root).
 */
function validateDirectoryChain(
  boundary: FixtureBoundary,
  relDirSegments: string[],
  create: boolean,
): { ok: true; realDir: string | null } | { ok: false } {
  const allSegments = [...boundary.rootSegments, ...relDirSegments]

  let currentLogical = boundary.anchorDir
  const missingAnchorSegments: string[] = []
  let anchorStat: fs.Stats | null = null
  while (true) {
    try {
      anchorStat = fs.lstatSync(currentLogical)
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false }
      const parent = path.dirname(currentLogical)
      if (parent === currentLogical) return { ok: false }
      missingAnchorSegments.unshift(path.basename(currentLogical))
      currentLogical = parent
    }
  }

  if (!anchorStat || anchorStat.isSymbolicLink() || !anchorStat.isDirectory()) return { ok: false }

  let currentReal: string
  try {
    currentReal = fs.realpathSync(currentLogical)
  } catch {
    return { ok: false }
  }

  for (const seg of [...missingAnchorSegments, ...allSegments]) {
    const nextLogical = path.join(currentLogical, seg)
    const expectedReal = path.join(currentReal, seg)
    let stat: fs.Stats | null = null
    try {
      stat = fs.lstatSync(nextLogical)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { ok: false }
    }

    if (stat === null) {
      if (!create) return { ok: true, realDir: null }
      try {
        fs.mkdirSync(nextLogical)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return { ok: false }
      }
      try {
        stat = fs.lstatSync(nextLogical)
      } catch {
        return { ok: false }
      }
    }

    if (stat.isSymbolicLink() || !stat.isDirectory()) return { ok: false }
    let nextReal: string
    try {
      nextReal = fs.realpathSync(nextLogical)
    } catch {
      return { ok: false }
    }
    if (nextReal !== expectedReal) return { ok: false }
    currentLogical = nextLogical
    currentReal = nextReal
  }

  return { ok: true, realDir: currentReal }
}

/**
 * True when `filePath` does not exist yet, or exists as a regular non-symlink
 * file with exactly one link (`nlink === 1`) directly inside `expectedRealDir`.
 */
function isSafeExistingFile(filePath: string, expectedRealDir: string | null): boolean {
  let stat: fs.BigIntStats
  try {
    stat = fs.lstatSync(filePath, { bigint: true })
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1n) return false
  if (!expectedRealDir) return false
  try {
    return fs.realpathSync(filePath) === path.join(expectedRealDir, path.basename(filePath))
  } catch {
    return false
  }
}

/**
 * Resolve the transcript JSONL path for a fixture session inside the server's
 * `<getClaudeConfigDir()>/projects/`.
 * - Unsafe or traversal `sessionId` returns null without touching the filesystem.
 * - Redirected config/projects/project directories or unsafe/multiply-linked
 *   target files return null without creating anything.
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
  const boundary = fixtureBoundary()
  if (!boundary) return null

  const rootCheck = validateDirectoryChain(boundary, [], false)
  if (!rootCheck.ok) return null

  if (resuming) {
    const existing = findTranscriptPath(sessionId)
    if (existing) {
      if (!isStrictlyInside(boundary.projectsRoot, existing)) return null
      const relSegs = relativeDirSegments(boundary.projectsRoot, path.dirname(existing))
      if (!relSegs) return null
      const dirCheck = validateDirectoryChain(boundary, relSegs, false)
      if (!dirCheck.ok) return null
      if (!isSafeExistingFile(existing, dirCheck.realDir)) return null
      return existing
    }
  }

  const encoded = cwd ? encodeProjectPath(cwd) : ''
  const projectDir =
    encoded && encoded !== '.' && encoded !== '..' && !hasPathSeparatorOrNul(encoded) && path.basename(encoded) === encoded
      ? encoded
      : 'fixture'
  const candidate = path.resolve(boundary.projectsRoot, projectDir, `${sessionId}.jsonl`)
  if (!isStrictlyInside(boundary.projectsRoot, candidate)) return null
  const dirCheck = validateDirectoryChain(boundary, [projectDir], false)
  if (!dirCheck.ok) return null
  if (!isSafeExistingFile(candidate, dirCheck.realDir)) return null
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
    const boundary = fixtureBoundary()
    if (!boundary || !isStrictlyInside(boundary.projectsRoot, filePath)) return false
    const dir = path.dirname(filePath)
    const relSegs = relativeDirSegments(boundary.projectsRoot, dir)
    if (!relSegs) return false
    const dirCheck = validateDirectoryChain(boundary, relSegs, true)
    if (!dirCheck.ok || !dirCheck.realDir) return false
    if (!isSafeExistingFile(filePath, dirCheck.realDir)) return false
    try {
      const flags =
        fs.constants.O_RDWR |
        fs.constants.O_APPEND |
        fs.constants.O_CREAT |
        (fs.constants.O_NOFOLLOW ?? 0) |
        (fs.constants.O_NONBLOCK ?? 0)
      const fd = fs.openSync(filePath, flags, 0o600)
      try {
        const fdStat = fs.fstatSync(fd, { bigint: true })
        if (!fdStat.isFile() || fdStat.nlink !== 1n) return false
        const recheckedDir = validateDirectoryChain(boundary, relSegs, false)
        if (!recheckedDir.ok || recheckedDir.realDir !== dirCheck.realDir) return false
        const pathStat = fs.lstatSync(filePath, { bigint: true })
        if (
          pathStat.isSymbolicLink() ||
          !pathStat.isFile() ||
          pathStat.nlink !== 1n ||
          pathStat.dev !== fdStat.dev ||
          pathStat.ino !== fdStat.ino
        ) {
          return false
        }
        let prefix = ''
        const size = Number(fdStat.size)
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
