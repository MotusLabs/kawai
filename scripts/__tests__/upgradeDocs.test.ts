// @reads: README.md, systemd/README.md, launchd/README.md
// upgradeDocs.test.ts - The "Upgrading from agentboard" documentation
// (rename-agentboard-to-kawai tasks 6.1 and 6.3, design Migration Plan steps 4
// and 5): the README section the release note links to exists under the
// anchor `upgradeNotesUrl` names and carries the first-start, repair, and
// rollback steps; the systemd and launchd READMEs link to it, and every
// legacy name in them sits inside their own upgrade section, so each command
// they show uses the new names.
import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { upgradeNotesUrl } from '../releaseUpgradeNote'

const REPO_ROOT = path.resolve(import.meta.dir, '..', '..')
const read = (file: string) => fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to dashes. */
function anchorOf(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-')
}

/** The `## ` section headed `title`: from its heading to the next `## ` heading. */
function section(markdown: string, title: string): string | null {
  const lines = markdown.split('\n')
  const start = lines.indexOf(`## ${title}`)
  if (start < 0) return null
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '))
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}

describe('the README upgrade notes', () => {
  test('the section the release note links to exists under that anchor and carries the first-start, repair, and rollback steps', () => {
    const fragment = new URL(upgradeNotesUrl('v1.0.0-1')).hash.slice(1)
    const readme = read('README.md')
    const headings = readme.split('\n').filter((line) => line.startsWith('## ')).map((line) => line.slice(3))
    const heading = headings.find((title) => anchorOf(title) === fragment)
    expect(heading).toBe('Upgrading from agentboard')
    const body = section(readme, heading!)!
    for (const needle of [
      '### What the first start does', 'pre-rename', '~/.kawai/.data-home-migration.json',
      '### If the server refuses to start', 'Remove `~/.kawai/.data-home-migration.json` and start again',
      '### Rollback', 'tmux rename-session -t kawai agentboard',
      "UPDATE agent_sessions SET current_window = 'agentboard:' || substr(current_window, 7) WHERE substr(current_window, 1, 6) = 'kawai:';",
      '`AGENTBOARD_*` | `KAWAI_*`',
    ]) {
      expect({ needle, found: body.includes(needle) }).toEqual({ needle, found: true })
    }
  })

  test("the rollback SQL undoes the server's stored-target rewrite: kawai:@N becomes agentboard:@N, other rows stay", () => {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE agent_sessions (session_id TEXT, current_window TEXT)')
    db.exec("INSERT INTO agent_sessions VALUES ('a', 'kawai:@3'), ('b', 'kawaix:@1'), ('c', 'work:@2'), ('d', NULL)")
    const sql = /"(UPDATE agent_sessions[^"]+)"/.exec(section(read('README.md'), 'Upgrading from agentboard')!)![1]!
    db.exec(sql)
    expect(db.prepare('SELECT session_id, current_window FROM agent_sessions ORDER BY session_id').all()).toEqual([
      { session_id: 'a', current_window: 'agentboard:@3' },
      { session_id: 'b', current_window: 'kawaix:@1' },
      { session_id: 'c', current_window: 'work:@2' },
      { session_id: 'd', current_window: null },
    ])
    db.close()
  })
})

function expectLegacyNamesOnlyInUpgradeSection(file: string): void {
  const text = read(file)
  const upgrade = section(text, 'Upgrading from agentboard')
  expect({ file, hasSection: upgrade !== null }).toEqual({ file, hasSection: true })
  expect(upgrade!).toContain('(../README.md#upgrading-from-agentboard)')
  const legacyLines = text.replace(upgrade!, '').split('\n').filter((line) => /agentboard/i.test(line))
  expect({ file, legacyLines }).toEqual({ file, legacyLines: [] })
}

describe('the service READMEs', () => {
  test('systemd/README.md: every legacy name sits in its upgrade section, which links to the README notes', () => {
    expectLegacyNamesOnlyInUpgradeSection('systemd/README.md')
  })

  test('launchd/README.md: every legacy name sits in its upgrade section, which links to the README notes', () => {
    expectLegacyNamesOnlyInUpgradeSection('launchd/README.md')
  })
})
