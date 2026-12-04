// PR1 at byte level (relay-setup-flow F1, the Lead's oracle note on round 7):
// one seeded reference model of the connection test's output release,
// compared against the composed card of the real ConnectionTester. Only the
// owned spawn is a double, so byte chunks, read boundaries, and how capture
// ends are under the test's control. Values mix ASCII and multibyte
// characters (two, three, and four UTF-8 bytes), chain by shared characters,
// nest, and include short ones. Stdout is split at random byte offsets
// (mid-character included) and stopped at every byte offset by an interrupted
// end, and at random offsets by a clean end, a signal, a close without end of
// file, or a timeout. Stderr is decoded per chunk into a bounded tail as the
// owned process does (its STDERR_TAIL_BYTES expression), short or front-cut.
// The model shows a character only when no credential occurrence covers it;
// the end of an undecided capture (anything but a clean end of file after an
// unsignalled exit, with no incomplete character) is never shown as text,
// and a text that cannot be shown safe is withheld whole.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { OwnedProcess, OwnedSpawnRequest } from '../../../packages/agent-runtime/src/process/ownedProcess'
import { ConnectionTester } from '../chat/connectionTest'
import { MIN_SPAN_LENGTH, WITHHELD } from '../chat/connectionRedactor'
import type { ClaudeSpawnInput } from '../chat/provider/claudeRuntimeLaunch'
import { REDACTED } from '../outbound/redact'
import { propertyCases } from './helpers/propertyCases'

/** Credential characters: every character of every value comes from here, and none of the filler does. */
const CRED = ['Q', 'W', 'X', 'Z', 'K', 'Ж', 'Ψ', '€', '😀']
/** Filler: lowercase letters, spaces, and multibyte characters that match no shape pattern. */
const FILL = ['a', 'b', 'k', 'q', 'z', ' ', 'ж', 'ё', '✓']
const CRED_UNITS = new Set(CRED.join('').split(''))
const STDERR_TAIL = 8 * 1024
const OUTPUT_TAIL = 4096
const SIGNAL_EXIT = { kind: 'exited' as const, code: null, signal: 'SIGTERM' as NodeJS.Signals }
const CLEAN_EXIT = { kind: 'exited' as const, code: 0, signal: null }

function rng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const pick = <T,>(next: () => number, from: readonly T[]): T => from[Math.floor(next() * from.length)]!
const draw = (next: () => number, min: number, max: number, from: readonly string[]) => {
  const length = min + Math.floor(next() * (max - min + 1))
  let out = ''
  for (let i = 0; i < length; i++) out += pick(next, from)
  return out
}

interface Values { long: string[]; short: string[] }

/** Values: long ones (some chained by shared characters, one nested), and sometimes a short one. */
function drawValues(next: () => number): Values {
  // Some cases keep every value ASCII, so a replacement character from split filler is not a lost value.
  const from = next() < 0.4 ? CRED.filter(c => c.length === 1 && c < '\x80') : CRED
  const long = [draw(next, 4, 10, from)]
  if (next() < 0.6) long.push([...long[0]!].slice(-1 - Math.floor(next() * 2)).join('') + draw(next, 3, 6, from))
  if (next() < 0.3) long.push([...long[0]!].slice(1, 5).join(''))
  if (next() < 0.4) long.push(draw(next, 4, 8, from))
  // Short is the redactor's measure, UTF-16 code units: a 4-byte character counts twice.
  const drawn = next() < 0.25 ? [draw(next, 1, 3, from)] : []
  const short = drawn.filter(v => v.length < MIN_SPAN_LENGTH)
  return { long: [...new Set([...long, ...drawn.filter(v => v.length >= MIN_SPAN_LENGTH)].filter(v => v.length >= MIN_SPAN_LENGTH))], short }
}

/** A raw text where every value is placed whole: filler, single values, and chains of two sharing characters. */
function drawText(next: () => number, values: Values, withShort: boolean): string {
  let text = draw(next, 1, 4, FILL.filter(c => c !== ' ')) // never starts with a credential character
  const parts = 2 + Math.floor(next() * 4)
  for (let i = 0; i < parts; i++) {
    const value = pick(next, values.long)
    if (next() < 0.3 && values.long.length > 1) {
      // A chain: the second value written straight after the first, sharing
      // the characters it was drawn to share (or touching when it shares none).
      const [first, second] = [[...values.long[0]!], [...values.long[1]!]]
      let shared = 0
      for (let k = Math.min(2, first.length, second.length); k > 0 && shared === 0; k--) if (first.slice(-k).join('') === second.slice(0, k).join('')) shared = k
      text += first.join('') + second.slice(shared).join('')
    } else text += value
    text += draw(next, 1, 5, FILL)
  }
  if (withShort && values.short.length > 0) text += values.short[0]! + draw(next, 1, 3, FILL)
  return text
}

/** Random byte cut points of a buffer, mid-character ones included. */
function chunksOf(next: () => number, bytes: Buffer): Buffer[] {
  const out: Buffer[] = []
  let at = 0
  while (at < bytes.length) {
    const size = 1 + Math.floor(next() * 7)
    out.push(bytes.subarray(at, Math.min(bytes.length, at + size)))
    at += size
  }
  return out
}

/** The decoded characters wholly inside the first `end` bytes (an incomplete last character decodes to nothing). */
function wholeCharacters(text: string, end: number): string {
  let out = ''
  let used = 0
  for (const char of text) {
    const size = Buffer.byteLength(char)
    if (used + size > end) break
    out += char
    used += size
  }
  return out
}

/** Every maximal run of credential code units replaced by one marker. */
const markRuns = (text: string) => text.replace(new RegExp(`(?:${CRED.map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}|[\\uDC00-\\uDFFF])+`, 'gu'), REDACTED)
/** Every credential code unit left on the card outside markers (a lone surrogate of a cut character included). */
const credentialUnits = (text: string) => text.split(REDACTED).join('').split('').filter(unit => CRED_UNITS.has(unit))
// eslint-disable-next-line no-control-regex
const nonAscii = (values: Values) => [...values.long, ...values.short].some(v => /[^\x00-\x7f]/.test(v))

type End = 'clean' | 'signal' | 'close' | 'timeout'
interface Capture { stdout: Buffer[]; stdoutEnd: End; stderr: Buffer[] }

/** An owned-process double: writes the scripted chunks as separate reads and ends capture as asked. */
function fakeSpawn(capture: Capture): (request: OwnedSpawnRequest) => OwnedProcess {
  return () => {
    const stdout = new PassThrough()
    const stdin = new PassThrough()
    let tail = ''
    let exited: OwnedProcess['exited'] = null
    let settle!: (exit: NonNullable<OwnedProcess['exited']>) => void
    const leaderExit = new Promise<NonNullable<OwnedProcess['exited']>>((resolve) => { settle = resolve })
    const exit = (value: NonNullable<OwnedProcess['exited']>) => { exited = value; settle(value) }
    const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
    void (async () => {
      for (const chunk of capture.stderr) {
        // The owned process's own tail expression: per-chunk decode, last 8 KiB of code units.
        tail = (tail + chunk.toString('utf8')).slice(-STDERR_TAIL)
      }
      for (const chunk of capture.stdout) {
        stdout.write(chunk)
        await tick()
      }
      await tick()
      if (capture.stdoutEnd === 'clean' || capture.stdoutEnd === 'signal') {
        stdout.end()
        await tick()
        exit(capture.stdoutEnd === 'clean' ? CLEAN_EXIT : SIGNAL_EXIT)
      } else if (capture.stdoutEnd === 'close') {
        stdout.destroy()
        exit(SIGNAL_EXIT)
      }
      // 'timeout': nothing ends until the budget runs out and terminate is called.
    })()
    const owned = {
      generation: 1,
      pid: 424242,
      stdin,
      stdout,
      leaderExit,
      get exited() { return exited },
      evidence: null,
      observerFailures: [],
      markTermination: () => {},
      stderrTail: () => tail,
      signal: () => true,
      terminate: async () => {
        if (!exited) exit(SIGNAL_EXIT)
        stdout.destroy()
        return { kind: 'exited' } as never
      },
    }
    return owned as unknown as OwnedProcess
  }
}

/** The model's card output: what the release condition shows for this capture. */
function modelOutput(values: Values, stdoutText: string, stdoutBytes: number, stderrWindow: string): string {
  const shown = wholeCharacters(stdoutText, stdoutBytes)
  const short = (text: string) => values.short.some(v => text.includes(v))
  const maxLength = Math.max(...[...values.long, ...values.short].map(v => v.length))
  if (short(shown)) return WITHHELD
  const frontCut = stderrWindow.length >= STDERR_TAIL
  // A cut front shows whole lines only: no newline withholds the whole output.
  if (frontCut && !stderrWindow.includes('\n')) return WITHHELD
  if (frontCut) stderrWindow = stderrWindow.slice(stderrWindow.indexOf('\n') + 1)
  if (stderrWindow && (short(stderrWindow) || (frontCut && (values.short.length > 0 || maxLength >= stderrWindow.length)) || (stderrWindow.includes('�') && nonAscii(values)))) return WITHHELD
  // Every credential character of the shown text is inside one marked run:
  // whole occurrences, and an undecided end's trailing value prefix. (A clean
  // end before the text's end is never drawn: there the CLI printed only a
  // prefix, which the safe-output control in connectionTestCapture covers.)
  const out = markRuns(shown)
  const err = stderrWindow ? markRuns(stderrWindow) : ''
  const full = `${out}${err ? `\n${err}` : ''}`
  return full.length <= OUTPUT_TAIL ? full : full.slice(full.length - OUTPUT_TAIL)
}

let home: string
let project: string
let cli: string
const originalHome = process.env.HOME
beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-ct-bytes-'))
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-ct-bytes-project-'))
  process.env.HOME = home
  fs.mkdirSync(path.join(home, '.kawai'))
  cli = path.join(home, 'claude')
  fs.writeFileSync(cli, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  fs.writeFileSync(path.join(home, '.kawai', 'providers.json'), JSON.stringify({
    relay: { label: 'Relay', authTokenEnv: 'RELAY_TOKEN', env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1' }, models: { 'relay-a': { model: 'relay-model-1' } } },
  }))
})
afterAll(() => {
  if (originalHome !== undefined) process.env.HOME = originalHome
  fs.rmSync(home, { recursive: true, force: true })
  fs.rmSync(project, { recursive: true, force: true })
})

async function card(values: Values, capture: Capture): Promise<{ output: string; class: string | undefined }> {
  // The values reach the redactor as snapshot entries, exactly as store values do.
  const env: Record<string, string> = { RELAY_TOKEN: values.long[0]! }
  ;[...values.long, ...values.short].forEach((value, i) => { env[`RELAY_SECRET_${i}`] = value })
  const spawnInput = async (profileId: string, projectPath: string): Promise<ClaudeSpawnInput> => ({
    claudeProfileId: profileId, projectPath, profileCatalogHome: home, claudeExecutablePath: cli, injected: false,
    getProviderEnvSnapshot: () => ({ env, storeSourced: new Set(Object.keys(env)) }),
  })
  const tester = new ConnectionTester({ spawnInput, spawn: fakeSpawn(capture), budgetMs: capture.stdoutEnd === 'timeout' ? 120 : 10_000 })
  const result = await tester.test('relay-a', project) as { output?: string; diagnostic?: { class?: string } }
  return { output: result.output ?? '', class: result.diagnostic?.class }
}

describe('PR1 byte level — the composed card against one reference model', () => {
  const CASES = 200
  // @covers: provider-setup › Diagnostic output is redacted before any sink › Echoed secret is redacted
  test('seeded multibyte, chained, nested, and short values at every byte split and end never reach the card (200 cases)', async () => {
    const next = rng(0xb17e)
    for (let i = 0; i < propertyCases(CASES); i++) {
      const values = drawValues(next)
      const text = drawText(next, values, next() < 0.5)
      const bytes = Buffer.from(text)
      // Stderr: none, short (whole on the card), or long enough that its tail's front is cut.
      const mode = pick(next, ['none', 'short', 'long'] as const)
      let errText = ''
      if (mode === 'short') errText = drawText(next, values, next() < 0.3)
      if (mode === 'long') {
        const region = drawText(next, values, false)
        errText = region + 'a'.repeat(STDERR_TAIL - region.length + Math.floor(next() * region.length))
        // Most long tails hold a later line, which the cut front leaves whole.
        if (next() < 0.7) errText += `\n${drawText(next, values, false)}`
      }
      // Stderr capture stops at any byte, as an undecided end may: mid-value and mid-character included.
      const errBytes = Buffer.from(errText)
      const stderr = errText ? chunksOf(next, mode === 'short' ? errBytes.subarray(0, 1 + Math.floor(next() * errBytes.length)) : errBytes) : []
      const window = stderr.reduce((tail, chunk) => (tail + chunk.toString('utf8')).slice(-STDERR_TAIL), '')
      // Every byte offset with an interrupted end; then one random offset under each other end.
      const runs: Array<{ end: End; at: number }> = []
      for (let at = 0; at <= bytes.length; at++) runs.push({ end: 'signal', at })
      runs.push({ end: 'clean', at: bytes.length })
      // A clean end inside a multibyte character: the incomplete character leaves the end undecided.
      const midCharacter = [...Array(bytes.length).keys()].filter(at => at > 0 && (bytes[at]! & 0xc0) === 0x80)
      if (midCharacter.length > 0) runs.push({ end: 'clean', at: pick(next, midCharacter) })
      runs.push({ end: 'close', at: Math.floor(next() * (bytes.length + 1)) })
      if (i % 8 === 0) runs.push({ end: 'timeout', at: Math.floor(next() * (bytes.length + 1)) })
      for (const run of runs) {
        const got = await card(values, { stdout: chunksOf(next, bytes.subarray(0, run.at)), stdoutEnd: run.end, stderr })
        const want = modelOutput(values, text, run.at, window)
        const where = { i, end: run.end, at: run.at, of: bytes.length, mode }
        expect({ ...where, leaked: credentialUnits(got.output) }).toEqual({ ...where, leaked: [] })
        expect({ ...where, output: got.output }).toEqual({ ...where, output: want })
        if (run.end === 'timeout') expect(got.class).toBe('timeout')
      }
    }
  }, 600_000)
})
