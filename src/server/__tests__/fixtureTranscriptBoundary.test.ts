import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fixtureQueryFactory } from '../chat/developmentFixture'
import { createFixtureTranscriptWriter, resolveFixtureTranscriptPath } from '../chat/developmentFixtureTranscript'
import { findTranscriptPath } from '../chat/transcriptReplay'
import { TurnQueue } from '../chat/TurnQueue'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function userMessage(text: string): SDKUserMessage {
  return { type: 'user', uuid: crypto.randomUUID(), message: { role: 'user', content: text }, parent_tool_use_id: null } as SDKUserMessage
}

async function runDirectTurn(
  promptText: string,
  options: Parameters<typeof fixtureQueryFactory>[0]['options'] = {},
): Promise<{ sessionId: string; messages: SDKMessage[] }> {
  const queue = new TurnQueue()
  const query = fixtureQueryFactory({ prompt: queue, options })
  queue.push(userMessage(promptText))
  const messages: SDKMessage[] = []
  let sessionId = ''
  for await (const message of query) {
    messages.push(message)
    if (message.type === 'system' && message.subtype === 'init') sessionId = message.session_id
    if (message.type === 'result') break
  }
  query.close()
  return { sessionId, messages }
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

describe('fixture transcript I3 containment boundary', () => {
  let root: string
  let priorHome: string | undefined
  let priorUserProfile: string | undefined
  let priorConfigDir: string | undefined
  let priorHoldMs: string | undefined

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-fixture-boundary-')))
    priorHome = process.env.HOME
    priorUserProfile = process.env.USERPROFILE
    priorConfigDir = process.env.CLAUDE_CONFIG_DIR
    priorHoldMs = process.env.KAWAI_CHAT_FIXTURE_HOLD_MS
    const homeDir = path.join(root, 'home')
    const configDir = path.join(root, 'claude-config')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(configDir, { recursive: true })
    process.env.HOME = homeDir
    delete process.env.USERPROFILE
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.KAWAI_CHAT_FIXTURE_HOLD_MS = '1'
  })

  afterEach(() => {
    restoreEnvVar('HOME', priorHome)
    restoreEnvVar('USERPROFILE', priorUserProfile)
    restoreEnvVar('CLAUDE_CONFIG_DIR', priorConfigDir)
    restoreEnvVar('KAWAI_CHAT_FIXTURE_HOLD_MS', priorHoldMs)
    fs.rmSync(root, { recursive: true, force: true })
  })

  test('I3: fixture ignores session options.env and fails closed when server env has no config root', async () => {
    const decoyConfig = path.join(root, 'decoy-config')
    const decoyHome = path.join(root, 'decoy-home')
    fs.mkdirSync(decoyConfig, { recursive: true })
    fs.mkdirSync(decoyHome, { recursive: true })

    // Poisoned options.env must be ignored; transcript lands in server CLAUDE_CONFIG_DIR.
    const poisoned = await runDirectTurn('poisoned env test', {
      cwd: root,
      env: { CLAUDE_CONFIG_DIR: decoyConfig, HOME: decoyHome },
    })
    const serverProjects = path.resolve(process.env.CLAUDE_CONFIG_DIR!, 'projects')
    const writtenPath = findTranscriptPath(poisoned.sessionId)
    expect(writtenPath).not.toBeNull()
    expect(writtenPath!.startsWith(`${serverProjects}${path.sep}`)).toBe(true)
    expect(fs.existsSync(path.join(decoyConfig, 'projects'))).toBe(false)
    expect(fs.existsSync(path.join(decoyHome, '.claude'))).toBe(false)

    // Unset CLAUDE_CONFIG_DIR, HOME, and USERPROFILE: fails closed, never uses os.homedir() or relative .claude.
    delete process.env.CLAUDE_CONFIG_DIR
    delete process.env.HOME
    delete process.env.USERPROFILE
    expect(resolveFixtureTranscriptPath(crypto.randomUUID(), root, false)).toBeNull()
    const envless = await runDirectTurn('no env root')
    expect(envless.sessionId).toMatch(UUID_RE)
  })

  test('I3: boundary table rejects symlinked roots, directories, leaves, and multiply linked transcripts without writing outside', async () => {
    const cases: Array<{ name: string; run: (caseRoot: string, cfg: string, id: string) => Promise<void> | void }> = [
      {
        name: 'symlink at <config>/projects to sibling directory (fresh write)',
        run: async (caseRoot, cfg, id) => {
          const sibling = path.join(caseRoot, 'sibling')
          fs.mkdirSync(sibling, { recursive: true })
          fs.symlinkSync(sibling, path.join(cfg, 'projects'))
          expect(resolveFixtureTranscriptPath(id, undefined, false)).toBeNull()
          expect(createFixtureTranscriptWriter(id, undefined, false).recordUserPrompt(userMessage('projects link'))).toBe(false)
          await runDirectTurn('projects link query')
          expect(fs.readdirSync(sibling)).toEqual([])
        },
      },
      {
        name: 'dangling symlink at <config>/projects',
        run: (caseRoot, cfg, id) => {
          const missing = path.join(caseRoot, 'dangling-target')
          fs.symlinkSync(missing, path.join(cfg, 'projects'))
          expect(resolveFixtureTranscriptPath(id, undefined, false)).toBeNull()
          expect(createFixtureTranscriptWriter(id, undefined, false).recordUserPrompt(userMessage('dangling'))).toBe(false)
          expect(fs.existsSync(missing)).toBe(false)
        },
      },
      {
        name: 'symlink at CLAUDE_CONFIG_DIR itself',
        run: (caseRoot, _cfg, id) => {
          const outside = path.join(caseRoot, 'outside-cfg')
          const linkCfg = path.join(caseRoot, 'link-cfg')
          fs.mkdirSync(outside, { recursive: true })
          fs.symlinkSync(outside, linkCfg)
          process.env.CLAUDE_CONFIG_DIR = linkCfg
          expect(resolveFixtureTranscriptPath(id, undefined, false)).toBeNull()
          expect(createFixtureTranscriptWriter(id, undefined, false).recordUserPrompt(userMessage('cfg link'))).toBe(false)
          expect(fs.readdirSync(outside)).toEqual([])
        },
      },
      {
        name: 'symlink at <HOME>/.claude when CLAUDE_CONFIG_DIR is unset',
        run: (caseRoot, _cfg, id) => {
          const home = path.join(caseRoot, 'home')
          const outside = path.join(caseRoot, 'outside-dot-claude')
          fs.mkdirSync(home, { recursive: true })
          fs.mkdirSync(outside, { recursive: true })
          fs.symlinkSync(outside, path.join(home, '.claude'))
          delete process.env.CLAUDE_CONFIG_DIR
          process.env.HOME = home
          expect(resolveFixtureTranscriptPath(id, undefined, false)).toBeNull()
          expect(createFixtureTranscriptWriter(id, undefined, false).recordUserPrompt(userMessage('dot claude link'))).toBe(false)
          expect(fs.readdirSync(outside)).toEqual([])
        },
      },
      {
        name: 'symlink at project directory inside projects/',
        run: async (caseRoot, cfg, id) => {
          const outsideDir = path.join(caseRoot, 'outside-dir')
          const symlinkedCwd = path.join(caseRoot, 'symlinked-cwd')
          fs.mkdirSync(path.join(cfg, 'projects'), { recursive: true })
          fs.mkdirSync(outsideDir, { recursive: true })
          fs.mkdirSync(symlinkedCwd, { recursive: true })
          fs.symlinkSync(outsideDir, path.join(cfg, 'projects', symlinkedCwd.replace(/\//g, '-')))
          expect(resolveFixtureTranscriptPath(id, symlinkedCwd, false)).toBeNull()
          await runDirectTurn('dir symlink escape', { cwd: symlinkedCwd, resume: id })
          expect(fs.readdirSync(outsideDir)).toEqual([])
        },
      },
      {
        name: 'symlink at leaf transcript file on resume',
        run: async (caseRoot, cfg, id) => {
          const outsideFile = path.join(caseRoot, 'outside-leaf.jsonl')
          fs.mkdirSync(path.join(cfg, 'projects', 'fixture'), { recursive: true })
          fs.writeFileSync(outsideFile, 'leaf-sentinel\n')
          fs.symlinkSync(outsideFile, path.join(cfg, 'projects', 'fixture', `${id}.jsonl`))
          expect(resolveFixtureTranscriptPath(id, undefined, true)).toBeNull()
          await runDirectTurn('leaf symlink escape', { resume: id })
          expect(fs.readFileSync(outsideFile, 'utf8')).toBe('leaf-sentinel\n')
        },
      },
      {
        name: 'hard-linked transcript to outside sentinel on resume',
        run: async (caseRoot, cfg, id) => {
          const sentinel = path.join(caseRoot, 'outside-sentinel.jsonl')
          fs.mkdirSync(path.join(cfg, 'projects', 'fixture'), { recursive: true })
          fs.writeFileSync(sentinel, 'sentinel-original\n')
          fs.linkSync(sentinel, path.join(cfg, 'projects', 'fixture', `${id}.jsonl`))
          expect(resolveFixtureTranscriptPath(id, undefined, true)).toBeNull()
          expect(createFixtureTranscriptWriter(id, undefined, true).recordUserPrompt(userMessage('hardlink resume'))).toBe(false)
          await runDirectTurn('hardlink resume query', { resume: id })
          expect(fs.readFileSync(sentinel, 'utf8')).toBe('sentinel-original\n')
        },
      },
      {
        name: 'hard link added mid-session after initial write (cached path)',
        run: (caseRoot, cfg, id) => {
          const sentinel = path.join(caseRoot, 'mid-session-sentinel.jsonl')
          const writer = createFixtureTranscriptWriter(id, undefined, false)
          expect(writer.recordUserPrompt(userMessage('turn one'))).toBe(true)
          const transcript = path.join(cfg, 'projects', 'fixture', `${id}.jsonl`)
          const afterTurnOne = fs.readFileSync(transcript, 'utf8')
          fs.linkSync(transcript, sentinel)
          expect(writer.recordUserPrompt(userMessage('turn two blocked'))).toBe(false)
          expect(fs.readFileSync(sentinel, 'utf8')).toBe(afterTurnOne)
        },
      },
      {
        name: 'non-regular target (directory at transcript path)',
        run: (_caseRoot, cfg, id) => {
          fs.mkdirSync(path.join(cfg, 'projects', 'fixture', `${id}.jsonl`), { recursive: true })
          expect(resolveFixtureTranscriptPath(id, undefined, true)).toBeNull()
          expect(createFixtureTranscriptWriter(id, undefined, true).recordUserPrompt(userMessage('dir target'))).toBe(false)
        },
      },
    ]

    for (let i = 0; i < cases.length; i++) {
      const entry = cases[i]!
      const caseRoot = path.join(root, `i3-case-${i}`)
      const cfg = path.join(caseRoot, 'cfg')
      fs.mkdirSync(cfg, { recursive: true })
      process.env.CLAUDE_CONFIG_DIR = cfg
      try {
        await entry.run(caseRoot, cfg, crypto.randomUUID())
      } catch (error) {
        throw new Error(`I3 boundary case failed (${entry.name}): ${error instanceof Error ? error.message : String(error)}`, { cause: error })
      }
    }
  })
})
