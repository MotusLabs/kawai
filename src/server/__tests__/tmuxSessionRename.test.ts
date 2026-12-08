// tmuxSessionRename.test.ts - Table T (T1–T6) and property PT for the
// managed tmux session rename (rename-agentboard-to-kawai Decision 3), over
// an in-memory tmux model driven through `SessionManager.ensureSession` and
// the real `rewriteWindowSessionPrefix` on an in-memory database, composed as
// bootstrap.ts composes them. T7/T8 run in startupPreflight.test.ts and
// sessionRefreshWorker.test.ts; the real-tmux T3/T5 checkpoint runs in
// tmuxSessionRename.integration.test.ts.
import { describe, expect, test } from 'bun:test'
import { SessionManager } from '../SessionManager'
import { config } from '../config'
import { initDatabase, type SessionDatabase } from '../db'
import { LEGACY_TMUX_SESSION } from '../tmuxFormat'
import { propertyCases } from './helpers/propertyCases'

/** A tmux server: session name → window ids. Records every mutating call. */
class TmuxModel {
  readonly sessions = new Map<string, string[]>()
  readonly mutations: string[][] = []
  failRename = false

  run = (rawArgs: string[]): string => {
    const args = rawArgs[0] === '-u' ? rawArgs.slice(1) : rawArgs
    const [command] = args
    const target = (flag: string) => args[args.indexOf(flag) + 1]?.replace(/^=/, '') ?? ''
    switch (command) {
      case 'has-session':
        if (!this.sessions.has(target('-t'))) throw new Error(`can't find session: ${target('-t')}`)
        return ''
      case 'rename-session': {
        this.mutations.push(args)
        const from = target('-t')
        const to = args[args.length - 1]!
        if (this.failRename || !this.sessions.has(from) || this.sessions.has(to)) {
          throw new Error(`can't find session: ${from}`)
        }
        this.sessions.set(to, this.sessions.get(from)!)
        this.sessions.delete(from)
        return ''
      }
      case 'new-session':
        this.mutations.push(args)
        this.sessions.set(target('-s'), ['@bootstrap'])
        return ''
      case 'kill-session':
        this.mutations.push(args)
        this.sessions.delete(target('-t'))
        return ''
      case 'list-sessions':
        return ''
      case 'display-message':
        return '4242'
      default:
        return ''
    }
  }
}

function makeRow(sessionId: string, currentWindow: string | null) {
  return {
    sessionId,
    logFilePath: `/tmp/${sessionId}.jsonl`,
    projectPath: '/tmp/p',
    slug: null,
    agentType: 'claude' as const,
    displayName: sessionId,
    createdAt: '2026-12-01T00:00:00.000Z',
    lastActivityAt: '2026-12-01T00:00:00.000Z',
    lastUserMessage: null,
    currentWindow,
    isPinned: false,
    lastResumeError: null,
    lastKnownLogSize: null,
    isCodexExec: false,
    launchCommand: null,
  }
}

/** bootstrap.ts's startup composition: ensure, then rewrite before the first refresh. */
function startup(model: TmuxModel, db: SessionDatabase, managed: string, legacy: string | null) {
  const manager = new SessionManager(managed, { runTmux: model.run, legacySessionName: legacy })
  const result = manager.ensureSession()
  if (result.rewriteLegacyTargets) {
    db.rewriteWindowSessionPrefix(LEGACY_TMUX_SESSION, managed, { clearTarget: result.renamedLegacySession })
  }
  return result
}

function windowsOf(db: SessionDatabase): Record<string, string | null> {
  const rows = db.db.prepare('SELECT session_id, current_window FROM agent_sessions ORDER BY session_id').all() as
    { session_id: string; current_window: string | null }[]
  return Object.fromEntries(rows.map((row) => [row.session_id, row.current_window]))
}

interface TRow {
  id: string
  managed: string
  legacyName: string | null
  agentboard: string[] | null
  kawai: string[] | null
  failRename?: boolean
  rows: Record<string, string | null>
  sessionsAfter: Record<string, string[]>
  rowsAfter: Record<string, string | null>
  renamed: boolean
}

// design.md "Acceptance oracles" › T, verbatim for T1–T6. `legacyName` null
// is the TMUX_SESSION override (T1: the constructor gets no legacy name).
const TABLE_T: TRow[] = [
  {
    id: 'T1', managed: 'work', legacyName: null, agentboard: ['@1'], kawai: null,
    rows: { a: 'agentboard:@1' },
    sessionsAfter: { agentboard: ['@1'], work: ['@bootstrap'] }, rowsAfter: { a: 'agentboard:@1' }, renamed: false,
  },
  {
    id: 'T2', managed: 'kawai', legacyName: 'agentboard', agentboard: ['@1'], kawai: ['@2'],
    rows: { a: 'agentboard:@1', b: 'kawai:@2' },
    sessionsAfter: { agentboard: ['@1'], kawai: ['@2'] }, rowsAfter: { a: 'agentboard:@1', b: 'kawai:@2' }, renamed: false,
  },
  {
    id: 'T3', managed: 'kawai', legacyName: 'agentboard', agentboard: ['@1', '@2', '@3'], kawai: null,
    // `stale` is a dead `kawai:` row on a window id the rename brings back.
    rows: { a: 'agentboard:@1', b: 'agentboard:@3', stale: 'kawai:@1' },
    sessionsAfter: { kawai: ['@1', '@2', '@3'] }, rowsAfter: { a: 'kawai:@1', b: 'kawai:@3', stale: null }, renamed: true,
  },
  {
    id: 'T4', managed: 'kawai', legacyName: 'agentboard', agentboard: null, kawai: null,
    rows: {},
    sessionsAfter: { kawai: ['@bootstrap'] }, rowsAfter: {}, renamed: false,
  },
  {
    id: 'T5', managed: 'kawai', legacyName: 'agentboard', agentboard: ['@1'], kawai: null, failRename: true,
    rows: { a: 'agentboard:@1' },
    sessionsAfter: { agentboard: ['@1'], kawai: ['@bootstrap'] }, rowsAfter: { a: 'agentboard:@1' }, renamed: false,
  },
  {
    id: 'T6', managed: 'kawai', legacyName: 'agentboard', agentboard: null, kawai: ['@1', '@2'],
    rows: { a: 'agentboard:@1', b: 'kawai:@2', dup: 'agentboard:@2' },
    sessionsAfter: { kawai: ['@1', '@2'] }, rowsAfter: { a: 'kawai:@1', b: 'kawai:@2', dup: null }, renamed: false,
  },
]

describe('tmux session rename — table T', () => {
  // @covers: runtime-naming › The managed tmux session is named kawai › Running windows carry over
  // @covers: runtime-naming › The managed tmux session is named kawai › Tracked sessions keep their windows
  // @covers: runtime-naming › The managed tmux session is named kawai › Override is respected
  // @covers: runtime-naming › The managed tmux session is named kawai › Stored targets are rewritten after an interrupted rename
  test('table T rows T1-T6 hold verbatim', () => {
    for (const row of TABLE_T) {
      const model = new TmuxModel()
      if (row.agentboard) model.sessions.set('agentboard', [...row.agentboard])
      if (row.kawai) model.sessions.set('kawai', [...row.kawai])
      model.failRename = row.failRename ?? false
      const db = initDatabase({ path: ':memory:' })
      for (const [id, window] of Object.entries(row.rows)) db.insertSession(makeRow(id, window))

      const result = startup(model, db, row.managed, row.legacyName)

      expect({ row: row.id, sessions: Object.fromEntries(model.sessions) }).toEqual({ row: row.id, sessions: row.sessionsAfter })
      expect({ row: row.id, windows: windowsOf(db) }).toEqual({ row: row.id, windows: row.rowsAfter })
      expect({ row: row.id, renamed: result.renamedLegacySession }).toEqual({ row: row.id, renamed: row.renamed })
      // I3: no startup path kills a session.
      expect({ row: row.id, kills: model.mutations.filter((m) => m[0] === 'kill-session') }).toEqual({ row: row.id, kills: [] })
      db.db.close()
    }
  })

  // @covers: runtime-naming › The managed tmux session is named kawai › Override is respected
  test('T1: a TMUX_SESSION override leaves the production manager no legacy session to rename', () => {
    const saved = config.tmuxSessionOverridden
    try {
      config.tmuxSessionOverridden = true
      expect(Reflect.get(new SessionManager('work'), 'legacySessionName')).toBeNull()
      config.tmuxSessionOverridden = false
      expect(Reflect.get(new SessionManager('kawai'), 'legacySessionName')).toBe('agentboard')
      expect(Reflect.get(new SessionManager('kawai', { runTmux: () => '' }), 'legacySessionName')).toBeNull()
    } finally {
      config.tmuxSessionOverridden = saved
    }
  })

  test('a tracked session stays active on its renamed window', () => {
    const model = new TmuxModel()
    model.sessions.set('agentboard', ['@42'])
    const db = initDatabase({ path: ':memory:' })
    db.insertSession({ ...makeRow('tracked', 'agentboard:@42'), isPinned: true, displayName: 'kept-name' })
    startup(model, db, 'kawai', 'agentboard')
    const tracked = db.getSessionById('tracked')
    expect(tracked?.currentWindow).toBe('kawai:@42')
    expect(tracked?.displayName).toBe('kept-name')
    expect(tracked?.isPinned).toBe(true)
    expect(db.getActiveSessions().map((s) => s.sessionId)).toEqual(['tracked'])
    db.db.close()
  })

  test('the rewrite is idempotent and leaves other sessions\' rows alone', () => {
    const db = initDatabase({ path: ':memory:' })
    db.insertSession(makeRow('a', 'agentboard:@1'))
    db.insertSession(makeRow('other', 'agentboard-dev:@5'))
    db.insertSession(makeRow('free', null))
    expect(db.rewriteWindowSessionPrefix('agentboard', 'kawai')).toBe(1)
    expect(db.rewriteWindowSessionPrefix('agentboard', 'kawai')).toBe(0)
    expect(windowsOf(db)).toEqual({ a: 'kawai:@1', free: null, other: 'agentboard-dev:@5' })
    db.db.close()
  })
})

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('tmux session rename — property PT', () => {
  const SEED = 0x4b415734
  const CASES = 100
  test('PT: the unique index holds, rows follow live managed windows, no session with windows is killed', () => {
    const rand = mulberry32(SEED)
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!
    for (let c = 0; c < propertyCases(CASES); c++) {
      const model = new TmuxModel()
      const windowIds = ['@1', '@2', '@3', '@4', '@5', '@6']
      const shuffled = [...windowIds].sort(() => rand() - 0.5)
      const split = Math.floor(rand() * 7)
      const hasLegacy = rand() < 0.7
      const hasKawai = rand() < 0.5
      if (hasLegacy) model.sessions.set('agentboard', shuffled.slice(0, Math.max(split, 1)))
      if (hasKawai) model.sessions.set('kawai', shuffled.slice(Math.max(split, 1)).concat(hasLegacy ? [] : ['@7']))
      model.failRename = rand() < 0.2
      const before = new Map([...model.sessions].map(([name, windows]) => [name, [...windows]]))

      const db = initDatabase({ path: ':memory:' })
      const used = new Set<string>()
      for (let r = 0; r < 1 + Math.floor(rand() * 6); r++) {
        const window = `${pick(['agentboard', 'kawai', 'other'])}:${pick(windowIds)}`
        if (used.has(window)) continue
        used.add(window)
        db.insertSession(makeRow(`s${r}`, window))
      }

      startup(model, db, 'kawai', 'agentboard')

      const windows = Object.values(windowsOf(db)).filter((w): w is string => w !== null)
      expect({ c, unique: new Set(windows).size }).toEqual({ c, unique: windows.length })
      for (const [name, list] of before) {
        if (list.length > 0 && !model.sessions.has(name)) {
          // Gone only by the rename, never by a kill, and the windows moved with it.
          expect({ c, name, renamedInto: model.sessions.get('kawai') }).toEqual({ c, name, renamedInto: list })
        }
      }
      expect({ c, kills: model.mutations.filter((m) => m[0] === 'kill-session').length }).toEqual({ c, kills: 0 })
      const managed = new Set(model.sessions.get('kawai') ?? [])
      if (!model.sessions.has('agentboard')) {
        for (const window of [...used].filter((w) => w.startsWith('agentboard:'))) {
          const id = window.slice('agentboard:'.length)
          if (managed.has(id) && !used.has(`kawai:${id}`)) {
            expect({ c, window, now: windows.includes(`kawai:${id}`) }).toEqual({ c, window, now: true })
          }
        }
      }
      db.db.close()
    }
  })
})
