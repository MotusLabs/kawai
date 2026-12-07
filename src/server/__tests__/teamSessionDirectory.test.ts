// The last-known-identity directory (team-message-threads D3): a session's
// name and group are upserted per team, repeated upserts overwrite rather than
// duplicate, and the rows survive closing and reopening the database — which
// is the point of the table, since it answers for sessions chat_sessions no
// longer holds.
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { schemaDb } from './schemaDb'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SessionDirectory } from '../team/sessionDirectory'

const TEAM = '/repo/.git'
const OTHER = '/other/.git'

function open(): Database {
  return schemaDb(':memory:')
}

describe('SessionDirectory', () => {
  test('create upserts a session with its name and group', () => {
    const directory = new SessionDirectory(open())
    directory.upsert(TEAM, { sessionId: 'chat-1', name: 'Export button', group: 'devs' })
    expect(directory.get(TEAM, 'chat-1')).toEqual({
      sessionId: 'chat-1', name: 'Export button', group: 'devs',
    })
  })

  test('a session with no group records a null group', () => {
    const directory = new SessionDirectory(open())
    directory.upsert(TEAM, { sessionId: 'chat-1', name: 'Solo', group: null })
    expect(directory.get(TEAM, 'chat-1')).toEqual({ sessionId: 'chat-1', name: 'Solo', group: null })
  })

  test('repeated upserts overwrite the recorded name and group', () => {
    const directory = new SessionDirectory(open())
    const entry = { sessionId: 'chat-1', name: 'First', group: 'devs' }
    directory.upsert(TEAM, entry)
    directory.upsert(TEAM, { sessionId: 'chat-1', name: 'Second', group: 'qa' })
    directory.upsert(TEAM, { sessionId: 'chat-1', name: 'Third', group: null })
    expect(directory.get(TEAM, 'chat-1')).toEqual({ sessionId: 'chat-1', name: 'Third', group: null })
    expect(directory.list(TEAM)).toHaveLength(1)
  })

  test('entries are team scoped and listed oldest first', () => {
    const directory = new SessionDirectory(open())
    directory.upsert(TEAM, { sessionId: 'a', name: 'A', group: null }, '2026-01-01T00:00:00.000Z')
    directory.upsert(TEAM, { sessionId: 'b', name: 'B', group: 'devs' }, '2026-01-02T00:00:00.000Z')
    directory.upsert(OTHER, { sessionId: 'c', name: 'C', group: null }, '2026-01-03T00:00:00.000Z')
    expect(directory.list(TEAM).map(row => row.sessionId)).toEqual(['a', 'b'])
    expect(directory.list(OTHER).map(row => row.sessionId)).toEqual(['c'])
    expect(directory.get(TEAM, 'c')).toBeNull()
  })

  test('an unknown session reads as null', () => {
    const directory = new SessionDirectory(open())
    expect(directory.get(TEAM, 'never-seen')).toBeNull()
    expect(directory.list(TEAM)).toEqual([])
  })

  test('entries survive closing and reopening the database', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-directory-'))
    const file = path.join(dir, 'mail.db')
    try {
      const db = schemaDb(file)
      new SessionDirectory(db).upsert(TEAM, { sessionId: 'chat-1', name: 'Kept', group: 'devs' })
      db.close()

      const reopened = new SessionDirectory(schemaDb(file))
      expect(reopened.get(TEAM, 'chat-1')).toEqual({ sessionId: 'chat-1', name: 'Kept', group: 'devs' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('recordedTeams: every team recorded for a session, newest first, path teams included, none for an unknown session', () => {
    const directory = new SessionDirectory(open())
    expect(directory.recordedTeams('chat-1')).toEqual([])
    directory.upsert('/gone/worktree', { sessionId: 'chat-1', name: 'Fix', group: null }, '2026-12-07T10:00:00.000Z')
    directory.upsert(TEAM, { sessionId: 'chat-1', name: 'Fix', group: 'devs' }, '2026-12-01T00:00:00.000Z')
    directory.upsert(OTHER, { sessionId: 'chat-1', name: 'Fix', group: 'devs' }, '2026-12-02T00:00:00.000Z')
    directory.upsert(TEAM, { sessionId: 'chat-2', name: 'Other', group: null }, '2026-12-09T00:00:00.000Z')
    expect(directory.recordedTeams('chat-1')).toEqual(['/gone/worktree', OTHER, TEAM])
    expect(directory.recordedTeams('chat-2')).toEqual([TEAM])
    expect(directory.recordedTeams('chat-3')).toEqual([])
  })

  test('recordedTeams reads the table once; later upserts keep its answers equal to a fresh read', () => {
    const db = open()
    const prepared: string[] = []
    const tap = new Proxy(db, {
      get(object, property, receiver) {
        const value = Reflect.get(object, property, receiver)
        if (typeof value !== 'function') return value
        return (...args: unknown[]) => {
          if (property === 'prepare' || property === 'query') prepared.push(String(args[0]))
          return value.apply(object, args)
        }
      },
    })
    const directory = new SessionDirectory(tap)
    for (let index = 0; index < 200; index++) {
      directory.upsert(`/repo-${index % 7}/.git`, { sessionId: `chat-${index % 40}`, name: 'n', group: null }, `2026-12-0${1 + (index % 9)}T00:00:00.000Z`)
    }
    const scans = () => prepared.filter(sql => /FROM team_session_directory/.test(sql) && !/WHERE/.test(sql)).length
    for (let index = 0; index < 40; index++) directory.recordedTeams(`chat-${index}`)
    expect(scans()).toBe(1)
    // Writes after the scan: an older row moving to the front, a new row, and an equal timestamp (row order breaks the tie).
    directory.upsert('/repo-1/.git', { sessionId: 'chat-3', name: 'n', group: null }, '2026-12-20T00:00:00.000Z')
    directory.upsert('/new/.git', { sessionId: 'chat-3', name: 'n', group: null }, '2026-12-20T00:00:00.000Z')
    directory.upsert('/fresh/.git', { sessionId: 'chat-99', name: 'n', group: null }, '2026-12-05T00:00:00.000Z')
    directory.upsert('/repo-2/.git', { sessionId: 'chat-5', name: 'n', group: null }, '2026-11-01T00:00:00.000Z')
    const fresh = new SessionDirectory(db)
    for (const session of ['chat-3', 'chat-5', 'chat-99', ...Array.from({ length: 40 }, (_, index) => `chat-${index}`)]) {
      expect(directory.recordedTeams(session), session).toEqual(fresh.recordedTeams(session))
    }
    expect(directory.recordedTeams('chat-3').slice(0, 2)).toEqual(['/new/.git', '/repo-1/.git'])
    expect(scans()).toBe(1) // still the one scan: the fresh instance reads the untapped database
  })
})
