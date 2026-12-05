// The fixture executable seam (fixture-relay r2 I4): fixtureExecutableOptions
// applies only when fixture mode AND KAWAI_CLAUDE_PATH are both set, and its
// check verifies the stand-in the way a real install is verified — both gate
// sides are pinned here, with the failure paths the real check reports.
import fs from 'node:fs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'bun:test'
import { ClaudeExecutableError, resetClaudeExecutableCache } from '../chat/claudeExecutable'
import { fixtureExecutableOptions } from '../chat/developmentFixture'

const homes: string[] = []
afterEach(() => {
  resetClaudeExecutableCache()
  for (const home of homes.splice(0)) {
    try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* best effort */ }
  }
})

/** A stand-in whose `--version` passes the real check. */
function writeStub(home: string, version = '2.1.330'): string {
  const path = join(home, 'claude-stub')
  writeFileSync(path, `#!/bin/sh\necho "${version} (Claude Code)"\n`, { mode: 0o755 })
  return path
}

describe('fixture executable seam', () => {
  test('with fixture mode off the options are empty even when the variable is set', () => {
    expect(fixtureExecutableOptions({ KAWAI_CLAUDE_PATH: '/somewhere/claude' }, false)).toEqual({})
  })

  test('with the variable unset or blank the options are empty', () => {
    expect(fixtureExecutableOptions({}, true)).toEqual({})
    expect(fixtureExecutableOptions({ KAWAI_CLAUDE_PATH: '   ' }, true)).toEqual({})
  })

  test('with both set the check verifies the stand-in and resolves its path', async () => {
    const home = mkdtempSync(join(tmpdir(), 'fr-seam-'))
    homes.push(home)
    const stub = writeStub(home)
    const options = fixtureExecutableOptions({ KAWAI_CLAUDE_PATH: stub }, true)
    expect(typeof options.executableCheck).toBe('function')
    const checked = await options.executableCheck!()
    expect(checked.path).toBe(stub)
    expect(checked.identity).toContain(stub)
    // The version cache keyed the check: a second check reuses it.
    const again = await options.executableCheck!()
    expect(again.identity).toBe(checked.identity)
  })

  test("the real check's failure paths stand in for a broken install", async () => {
    const home = mkdtempSync(join(tmpdir(), 'fr-seam-bad-'))
    homes.push(home)
    const missing = fixtureExecutableOptions({ KAWAI_CLAUDE_PATH: join(home, 'absent') }, true)
    await expect(missing.executableCheck!()).rejects.toMatchObject({ name: 'ClaudeExecutableError', kind: 'missing' })
    const directory = fixtureExecutableOptions({ KAWAI_CLAUDE_PATH: home }, true)
    await expect(directory.executableCheck!()).rejects.toBeInstanceOf(ClaudeExecutableError)
    const plain = join(home, 'plain')
    writeFileSync(plain, 'not executable')
    const unpermitted = fixtureExecutableOptions({ KAWAI_CLAUDE_PATH: plain }, true)
    await expect(unpermitted.executableCheck!()).rejects.toMatchObject({ kind: 'not-executable' })
    const old = writeStub(home, '2.1.100')
    const outdated = fixtureExecutableOptions({ KAWAI_CLAUDE_PATH: old }, true)
    await expect(outdated.executableCheck!()).rejects.toMatchObject({ kind: 'unsupported' })
  })
})
