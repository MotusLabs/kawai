// @reads: scripts/release.ts
// releaseUpgradeNote.test.ts - The release body's "Upgrading from agentboard"
// section (rename-agentboard-to-kawai Open Question 6, card-a74fbd70): it
// names every renamed default, links the tagged README upgrade and rollback
// notes, refuses a non-tag, and `scripts/release.ts upgrade-note <tag>`
// prints it offline (no git, gh, tag, or publish). release.yml's wiring is
// checked in src/server/__tests__/releasePackaging.test.ts.
import { describe, expect, test } from 'bun:test'
import path from 'node:path'
import { upgradeNoteMarkdown, upgradeNotesUrl } from '../releaseUpgradeNote'

const RELEASE_TS = path.join(import.meta.dir, '..', 'release.ts')

describe('upgradeNoteMarkdown', () => {
  test('names each renamed default before and after, and links the tagged README notes', () => {
    const note = upgradeNoteMarkdown('v1.0.0-3900')
    expect(note.startsWith('## Upgrading from agentboard\n')).toBe(true)
    for (const [before, after] of [
      ['`~/.agentboard/`', '`~/.kawai/`'],
      ['`agentboard.db`, `agentboard.log`', '`kawai.db`, `kawai.log`'],
      ['`agentboard.service`', '`kawai.service`'],
      ['`com.agentboard`, `com.agentboard.logrotate`', '`com.kawai`, `com.kawai.logrotate`'],
      ['| tmux session | `agentboard`', '`kawai`'],
      ['`agentboard-<platform>.tar.gz`', '`kawai-<platform>.tar.gz`'],
      ['`AGENTBOARD_*`', '`KAWAI_*`'],
    ]) {
      const row = note.split('\n').find((line) => line.includes(before!))
      expect({ before, row: row?.includes(after!) }).toEqual({ before, row: true })
    }
    expect(note).toContain(`(${upgradeNotesUrl('v1.0.0-3900')})`)
    expect(upgradeNotesUrl('v1.0.0-3900')).toBe(
      'https://github.com/MotusLabs/kawai/blob/v1.0.0-3900/README.md#upgrading-from-agentboard',
    )
  })

  test('refuses anything that is not a release tag', () => {
    for (const tag of ['', '1.0.0', 'v1.0.0 extra', 'v1/../../x']) {
      expect(() => upgradeNoteMarkdown(tag)).toThrow('not a release tag')
    }
  })

  test('release.ts upgrade-note prints the section offline and exits 0, and refuses a missing tag', () => {
    const ok = Bun.spawnSync([process.execPath, RELEASE_TS, 'upgrade-note', 'v2.0.0-1'], {
      env: { PATH: path.dirname(process.execPath), HOME: '/nonexistent' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(ok.exitCode).toBe(0)
    expect(ok.stdout.toString()).toBe(upgradeNoteMarkdown('v2.0.0-1'))
    const missing = Bun.spawnSync([process.execPath, RELEASE_TS, 'upgrade-note'], {
      env: { PATH: path.dirname(process.execPath), HOME: '/nonexistent' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    expect(missing.exitCode).toBe(1)
    expect(missing.stdout.toString()).not.toContain('## Upgrading')
  })
})
