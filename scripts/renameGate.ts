// renameGate.ts - The A8 and 6.4 grep gate of rename-agentboard-to-kawai
// (tasks 6.1, 6.4, 6.8): `git grep -n -i agentboard` over non-test `src/`
// and the current docs may list only the named legacy-compat sites and the
// upgrade and deprecation notes. Every other hit is a residual old name.
// No main spec Purpose names it either, except the one legacy reference the
// runtime-naming spec keeps (`PURPOSE_COMPAT`).
// Historical documents stay out of scope (`docs/refactor-analysis/`, and the
// archive, `notes/`, and `.pl4n/` are never searched); a dated verification
// record counts as one only when it carries the rename note.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export interface GateHit {
  file: string
  line: number
  text: string
}

/** The two searches the gate runs, as `git grep` pathspecs. */
export const GATE_PATHSPECS: Record<'src' | 'docs', readonly string[]> = {
  src: ['src', ':!**/__tests__/**'],
  docs: ['README.md', 'SECURITY.md', 'AGENTS.md', 'docs', ':!docs/refactor-analysis', 'systemd/README.md', 'launchd/README.md'],
}

/** The change id names the work, not the product: it may appear anywhere. */
const CHANGE_ID = 'rename-agentboard-to-kawai'

/** Files that exist to keep the legacy names working (design table E, K, T, R, U). */
const COMPAT_FILES = new Set([
  'src/server/env.ts',
  'src/server/dataHome.ts',
  'src/client/utils/legacyStorage.ts',
  'src/server/tmuxFormat.ts',
  'src/server/startupPreflight.ts',
  'src/server/tmuxEnv.ts',
  'src/server/updates/installRoot.ts',
  'src/server/updates/updateRestart.ts',
])

/** Single compat or note lines in otherwise renamed files. */
const COMPAT_LINES: Record<string, readonly RegExp[]> = {
  'src/client/stores/sessionStore.ts': [/withLegacyFallback\(/],
  'src/client/stores/settingsStore.ts': [/withLegacyFallback\(/],
  'src/client/stores/themeStore.ts': [/withLegacyFallback\(/],
  'src/client/stores/workspaceStore.ts': [/withLegacyFallback\(/],
  'src/server/SessionManager.ts': [/Defaults to `agentboard` for the production default session/, /AGENTBOARD_STATIC_DIR fingerprint/, /^\s*\* `__agentboard_root__`\)$/],
  'README.md': [
    /^Kawai is built on top of Agentboard,/, /^Kawai extends Agentboard's session board/,
    /still accepts its former `AGENTBOARD_\*` spelling/, /and those an agentboard build left \(`agentboard-ws-\*`\)/,
    /An existing `~\/\.agentboard\/` moves here on the first start/,
    /an agentboard build left an `agentboard` session/,
  ],
  'AGENTS.md': [/~\/\.kawai, ~\/\.agentboard, or ~\/\.claude\)/, /^`AGENTBOARD_CHAT_ENV`, and every$/, /an `agentboard` session left by an older build is renamed/, /moved from `~\/\.agentboard\/` on the first start/],
  'docs/architecture/chat.md': [/its legacy name `AGENTBOARD_CHAT_ENV`/],
  'docs/operations/database-backups.md': [/An install that still runs from `~\/\.agentboard\/`/],
}

/** Markdown sections that are the upgrade notes. */
const UPGRADE_SECTIONS = /^## (Upgrading from agentboard|The rename to Kawai)$/
const RECORD_NOTE = 'Recorded before Kawai was renamed from agentboard'

/** The `## ` heading a 1-based line sits under, or null. */
function sectionOf(text: string, line: number): string | null {
  let heading: string | null = null
  for (const [index, current] of text.split('\n').entries()) {
    if (index + 1 > line) break
    if (current.startsWith('## ')) heading = current
  }
  return heading
}

/** The hits the allowlist does not cover. `read` returns a file's text. */
export function residualHits(hits: readonly GateHit[], read: (file: string) => string): GateHit[] {
  return hits.filter((hit) => {
    if (hit.text.includes(CHANGE_ID) || COMPAT_FILES.has(hit.file)) return false
    if ((COMPAT_LINES[hit.file] ?? []).some((pattern) => pattern.test(hit.text))) return false
    if (!hit.file.endsWith('.md')) return true
    const text = read(hit.file)
    if (UPGRADE_SECTIONS.test(sectionOf(text, hit.line) ?? '')) return false
    return !(hit.file.startsWith('docs/verification/') && text.includes(RECORD_NOTE))
  })
}

/** `git grep -n -i agentboard` over one pathspec set in `root`'s working tree. */
export function grepGate(root: string, pathspecs: readonly string[], env: NodeJS.ProcessEnv): GateHit[] {
  const run = spawnSync('git', ['grep', '-n', '-i', '-I', '--no-color', 'agentboard', '--', ...pathspecs], { cwd: root, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  if (run.status === 1 && run.stdout === '') return []
  if (run.status !== 0) throw new Error(`git grep failed (status ${run.status}): ${run.stderr}`)
  return run.stdout.split('\n').filter(Boolean).map((row) => {
    const match = /^([^:]+):(\d+):(.*)$/.exec(row)
    if (!match) throw new Error(`unparsed git grep row: ${row}`)
    return { file: match[1]!, line: Number(match[2]), text: match[3]! }
  })
}

/** Every residual hit in `root`, both searches. */
export function renameGateResiduals(root: string, env: NodeJS.ProcessEnv): GateHit[] {
  const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8')
  return [...grepGate(root, GATE_PATHSPECS.src, env), ...grepGate(root, GATE_PATHSPECS.docs, env)].flatMap((hit) => residualHits([hit], read))
}

/** The one main-spec Purpose that keeps a legacy reference: the runtime-naming
 * spec says which names still work, and its delta worded that reference before
 * this gate existed. The phrase is matched as whole words, once, in that
 * capability only. */
const PURPOSE_COMPAT: Readonly<{ capability: string; phrase: RegExp }> = {
  capability: 'runtime-naming',
  phrase: /(?<!\w)the legacy `agentboard` names(?!\w)/,
}

/** A main-spec Purpose as the check reads it: without its one compatibility reference. */
function purposeUnderTest(capability: string, purpose: string): string {
  if (capability !== PURPOSE_COMPAT.capability) return purpose
  return purpose.replace(PURPOSE_COMPAT.phrase, '')
}

/** Main specs whose `## Purpose` section still names the old product (A8, task 6.5). */
export function purposeResiduals(root: string): string[] {
  const specs = path.join(root, 'openspec', 'specs')
  return fs.readdirSync(specs).sort().filter((name) => {
    const file = path.join(specs, name, 'spec.md')
    if (!fs.existsSync(file)) return false
    const purpose = /^## Purpose\n([\s\S]*?)(?=^## )/m.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? ''
    return /agentboard/i.test(purposeUnderTest(name, purpose))
  }).map((name) => `openspec/specs/${name}/spec.md`)
}
