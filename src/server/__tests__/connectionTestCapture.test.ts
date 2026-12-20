// @reads: src/server/__tests__/fixtures/fakeRelayCli.ts
// The connection test's output release across the capture lifecycle (F1 of
// relay-setup-flow round 6, I2), through the test module and the runtime
// package's real owned spawn with a scripted fake CLI and synthetic values.
// Each case asserts the complete public output and the diagnostic class:
// two values sharing characters in one read and across reads, a UTF-8
// character split between reads on stdout and on stderr, a short value
// evicted by later benign output on either pipe, a timeout and a result frame
// that stop capture mid-value (or inside a value's multibyte character), an
// undecodable byte beside a non-ASCII value, a helper holding stderr open past the leader's
// exit, and a clean end of file that keeps its safe trailing text.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ConnectionTestResult } from '../../shared/providerSetup'
import { ConnectionTester } from '../chat/connectionTest'
import { WITHHELD } from '../chat/connectionRedactor'
import type { ClaudeSpawnInput } from '../chat/provider/claudeRuntimeLaunch'
import { REDACTED } from '../outbound/redact'

// Synthetic values: the token's last three characters begin the header value,
// and the token is the longest value (longer than the composed header line),
// so a read ending at its end emits through its match at once: the
// reviewer's shape, where only a raw lookbehind still finds the header value.
const TOKEN = 'QTOKzqxj-vkpw-ZRQX-mfgh-ybtq-KWJD-xzqvZZ9'
const VK = 'ZZ9vkSynthTail'
let home: string
let project: string
let cli: string
let store: Record<string, string>
const originalHome = process.env.HOME
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-ct-capture-'))
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-ct-capture-project-'))
  process.env.HOME = home
  fs.mkdirSync(path.join(home, '.kawai'))
  writeCli()
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify({
    relay: { label: 'Relay', authTokenEnv: 'RELAY_TOKEN', headers: { 'x-bf-vk': 'RELAY_VK' }, env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' }, models: { 'relay-a': { model: 'relay-model-1' } } },
  }))
  store = { RELAY_TOKEN: TOKEN, RELAY_VK: VK }
})
afterEach(() => {
  delete process.env.FAKE_CLI_SCRIPT
  if (originalHome !== undefined) process.env.HOME = originalHome
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(project, { recursive: true, force: true })
})

/** The fake CLI: an `sh` wrapper that execs the fixture. With `first` the
 * wrapper writes those raw bytes to its stdout before the exec, so they are
 * on the pipe as soon as the process starts. The fixture's own writes wait
 * for a Bun start, which a host load burst can hold past the 1,500 ms budgets
 * below: the product times a budget from the run's start, before the spawn,
 * so the partial line those rows capture is written here instead, where load
 * cannot move it past the deadline the row is about. */
function writeCli(first?: Buffer): void {
  // A single-quoted `sh` literal holds any byte but the quote itself; a NUL cannot be written.
  if (first && (first.includes(0) || first.includes(0x27))) throw new Error('the first write cannot hold a NUL or a quote')
  cli = path.join(home, 'claude')
  const exec = `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.resolve(import.meta.dir, 'fixtures/fakeRelayCli.ts'))} "$@"\n`
  // The first write goes in as bytes, around it the script as text.
  const script = first ? Buffer.concat([Buffer.from("#!/bin/sh\nprintf '%s' '"), first, Buffer.from(`'\n${exec}`)]) : `#!/bin/sh\n${exec}`
  fs.writeFileSync(cli, script, { mode: 0o755 })
}

type Step = { out: string } | { err: string } | { sleep: number } | { helperHoldsStderr: true } | { hang: true }
const hex = (text: string | Buffer) => Buffer.from(text).toString('hex')
const out = (text: string | Buffer): Step => ({ out: hex(text) })
const err = (text: string | Buffer): Step => ({ err: hex(text) })
const pause: Step = { sleep: 150 }
const RESULT = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK' })

async function run(steps: Step[], budgetMs = 20_000, first?: Buffer): Promise<{ output: string | undefined; class: string | undefined; text: string }> {
  process.env.FAKE_CLI_SCRIPT = JSON.stringify(steps)
  writeCli(first)
  const spawnInput = async (profileId: string, projectPath: string): Promise<ClaudeSpawnInput> => ({
    claudeProfileId: profileId,
    projectPath,
    profileCatalogHome: home,
    claudeExecutablePath: cli,
    injected: false,
    getProviderEnvSnapshot: () => ({ env: { ...store }, storeSourced: new Set(Object.keys(store)) }),
  })
  const result: ConnectionTestResult = await new ConnectionTester({ spawnInput, budgetMs }).test('relay-a', project)
  const card = result as { output?: string; diagnostic?: { class?: string } }
  return { output: card.output, class: card.diagnostic?.class, text: JSON.stringify(result) }
}

/** Every run of `min` characters of a value that survives anywhere on the card. */
function leaks(text: string, values: string[], min = 4): string[] {
  const found: string[] = []
  for (const value of values) for (let i = 0; i + min <= value.length; i++) if (text.includes(value.slice(i, i + min))) found.push(value.slice(i, i + min))
  return found
}

describe('F1 the connection test releases output only where capture shows it safe', () => {
  // The reviewer's split-read shape on the real pipe: the header value begins
  // inside the token's match, and its remainder arrives in a later read.
  test('two values sharing characters: one read and a split read give the same card, nothing of either value', async () => {
    const chained = `${TOKEN}${VK.slice(3)}`
    const oneRead = await run([out(`noise ${chained} warn\n${RESULT}\n`)])
    const splitRead = await run([out(`noise ${TOKEN}`), pause, out(`${VK.slice(3)} warn\n`), pause, out(`${RESULT}\n`)])
    expect(oneRead).toMatchObject({ class: 'success', output: `noise ${REDACTED} warn\n${RESULT}\n` })
    expect(splitRead.output).toBe(oneRead.output)
    expect(splitRead.class).toBe('success')
    expect(leaks(splitRead.text, [TOKEN, VK])).toEqual([])
  })

  test('a UTF-8 character split between stdout reads still matches the value whole', async () => {
    store.RELAY_TOKEN = 'QTOKключSynth'
    const bytes = Buffer.from(`pre ${store.RELAY_TOKEN} post\n`)
    const at = bytes.indexOf(Buffer.from('л')) + 1
    const result = await run([out(bytes.subarray(0, at)), pause, out(bytes.subarray(at)), pause, out(`${RESULT}\n`)])
    expect(result).toMatchObject({ class: 'success', output: `pre ${REDACTED} post\n${RESULT}\n` })
    expect(leaks(result.text, [store.RELAY_TOKEN, VK])).toEqual([])
  })

  test('a UTF-8 character split between stderr reads withholds the whole output, stdout included', async () => {
    store.RELAY_TOKEN = 'QTOKключSynth'
    const bytes = Buffer.from(`warn ${store.RELAY_TOKEN} end\n`)
    const at = bytes.indexOf(Buffer.from('л')) + 1
    const result = await run([out('benign stdout\n'), err(bytes.subarray(0, at)), pause, err(bytes.subarray(at)), pause, out(`${RESULT}\n`)])
    expect(result).toMatchObject({ class: 'success', output: WITHHELD })
  })

  test('a short value evicted by later benign output withholds the whole output, on either pipe', async () => {
    store.RELAY_VK = 'Q7z'
    const benign = 'b'.repeat(9_000)
    const onStdout = await run([out(`early benign\nQ7z\n`), pause, out(`${benign}\n`), pause, out(`${RESULT}\n`)])
    expect(onStdout).toMatchObject({ class: 'success', output: WITHHELD })
    // The owned stderr tail keeps 8 KiB: the value is gone from it when it is read.
    const onStderr = await run([out(`early benign stdout\n`), err('Q7z\n'), pause, err(benign), pause, out(`${RESULT}\n`)])
    expect(onStderr).toMatchObject({ class: 'success', output: WITHHELD })
    expect(onStderr.text).not.toContain('Q7z')
  })

  // Each timeout row: the partial line is the wrapper's first write and the
  // CLI hangs after it, so the budget (the behavior under test, at its own
  // value) always ends between the two.
  test('a timeout that stops capture mid-value withholds the value prefix; class timeout', async () => {
    const result = await run([{ hang: true }], 1_500, Buffer.from(`partial ${TOKEN.slice(0, 6)}`))
    expect(result).toMatchObject({ class: 'timeout', output: `partial ${REDACTED}` })
    expect(leaks(result.text, [TOKEN])).toEqual([])
  })

  // The reviewer's shape: an ASCII prefix then one multibyte character, the
  // capture ending before that character or partway through its bytes.
  test('a timeout that stops capture inside a multibyte character of a value withholds the prefix before it, as a cut before it does', async () => {
    store.RELAY_TOKEN = 'QTOKzqxjлSynthTail'
    const bytes = Buffer.from(`partial ${store.RELAY_TOKEN}`)
    const at = bytes.indexOf(Buffer.from('л'))
    const before = await run([{ hang: true }], 1_500, bytes.subarray(0, at))
    const inside = await run([{ hang: true }], 1_500, bytes.subarray(0, at + 1))
    expect(before).toMatchObject({ class: 'timeout', output: `partial ${REDACTED}` })
    expect(inside).toMatchObject({ class: 'timeout', output: `partial ${REDACTED}` })
    expect(leaks(inside.text, [store.RELAY_TOKEN])).toEqual([])
  })

  // The rows above hand the wrapper a cut byte: the cut must reach the pipe.
  test('a first write lands in the wrapper as the given bytes; a quote or a NUL in it is refused', () => {
    const first = Buffer.concat([Buffer.from('partial '), Buffer.from([0xd0]), Buffer.from('\n')])
    writeCli(first)
    const script = fs.readFileSync(cli)
    const head = Buffer.from("#!/bin/sh\nprintf '%s' '")
    const close = script.indexOf(Buffer.from("'\nexec "))
    expect(script.subarray(0, head.length).equals(head)).toBe(true)
    expect(script.subarray(head.length, close).equals(first)).toBe(true)
    // Still a script the product can run, whatever the umask leaves of the rest.
    expect(fs.statSync(cli).mode & 0o100).toBe(0o100)
    expect(() => writeCli(Buffer.from("a'b"))).toThrow('cannot hold a NUL or a quote')
    expect(() => writeCli(Buffer.from([0]))).toThrow('cannot hold a NUL or a quote')
  })

  test('a clean end of file inside a multibyte character leaves the end undecided: the value prefix is withheld', async () => {
    store.RELAY_TOKEN = 'QTOKzqxjлSynthTail'
    const bytes = Buffer.from(`done ${store.RELAY_TOKEN}`)
    const result = await run([out(bytes.subarray(0, bytes.indexOf(Buffer.from('л')) + 1))])
    expect(result).toMatchObject({ class: 'relay-error', output: `done ${REDACTED}` })
    expect(leaks(result.text, [store.RELAY_TOKEN])).toEqual([])
  })

  test('an undecodable byte on stdout while a value is not ASCII withholds the whole output', async () => {
    store.RELAY_TOKEN = 'QTOKzqxjлSynthTail'
    const result = await run([out('benign '), pause, out(Buffer.from([0xff, 0x41])), pause, out(` more\n${RESULT}\n`)])
    expect(result).toMatchObject({ class: 'success', output: WITHHELD })
  })

  test('a result frame read before the end leaves the trailing value prefix undecided: withheld', async () => {
    const result = await run([out(`${RESULT}\ntrailing ${VK.slice(0, 5)}`), { hang: true }], 5_000)
    expect(result).toMatchObject({ class: 'success', output: `${RESULT}\ntrailing ${REDACTED}` })
    expect(leaks(result.text, [VK])).toEqual([])
  })

  test('a helper holding stderr open past the leader exit and stdout EOF: the stderr value prefix is withheld', async () => {
    const result = await run([{ helperHoldsStderr: true }, out('no frames\n'), err(`err ${TOKEN.slice(0, 7)}`)])
    expect(result).toMatchObject({ class: 'relay-error', output: `no frames\n\nerr ${REDACTED}` })
    expect(leaks(result.text, [TOKEN])).toEqual([])
  })

  test('the safe-output control: a clean end of file keeps trailing text that merely begins a value', async () => {
    const result = await run([out(`done ${TOKEN.slice(0, 4)}`)])
    expect(result).toMatchObject({ class: 'relay-error', output: `done ${TOKEN.slice(0, 4)}` })
  })

  // F7: the card's tail cap may cut a line right after an escape's backslash,
  // so the displayed text no longer shows that the quote after it spelled a
  // value character; stdout lines are read before the cap.
  test('a tail cap cutting just after an escape that spells a value character still withholds the output', async () => {
    store.RELAY_VK = 'vk"SYNTHvalue'
    const after = `"SYNTHvalue y`
    const close = `"}\n${RESULT}\n`
    const pad = ' '.repeat(4096 - after.length - close.length)
    const result = await run([out(`{"type":"assistant","text":"x vk\\${after}${pad}${close}`)])
    expect(result.output).toBe(WITHHELD)
    expect(result.class).toBe('success')
    expect(result.text).not.toContain('SYNTH')
  })
})
