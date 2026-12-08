// renameGate.test.ts - The rename's grep gate (rename-agentboard-to-kawai
// A8, tasks 6.1, 6.4, 6.5, 6.8; scripts/renameGate.ts) on the working tree:
// non-test `src/` and the current docs name the old product only at the
// legacy-compat sites and in the upgrade and deprecation notes, and no main
// spec's Purpose names it, apart from the one legacy reference the
// runtime-naming Purpose keeps. The negative controls inject a residual name
// into a scratch repository, into scratch spec Purposes and into synthetic
// hits, and the gate must report it.
// @reads: src/**, README.md, SECURITY.md, AGENTS.md, docs/**, systemd/README.md, launchd/README.md, openspec/specs/**
import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanGitEnv } from '../../src/server/git/gitCommand'
import { grepGate, GATE_PATHSPECS, purposeResiduals, renameGateResiduals, residualHits } from '../renameGate'

const ROOT = path.join(import.meta.dir, '..', '..')
const scratch: string[] = []

/** The one reference a Purpose may keep, as the runtime-naming delta words it. */
const LEGACY_REFERENCE = 'the legacy `agentboard` names'
/** The runtime-naming Purpose of the landed delta. */
const RUNTIME_NAMING_PURPOSE =
  'Names every runtime identifier an operator, script, or browser depends on after the product, Kawai. ' +
  `It also defines how installs, configurations, and browsers that still use ${LEGACY_REFERENCE} keep working or are migrated.`

/** A scratch specs tree holding one main spec per capability, with that `## Purpose`. */
function scratchSpecs(purposes: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-rename-purpose-'))
  scratch.push(root)
  for (const [capability, purpose] of Object.entries(purposes)) {
    const file = path.join(root, 'openspec', 'specs', capability, 'spec.md')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `# ${capability} Specification\n\n## Purpose\n${purpose}\n\n## Requirements\n\n### Requirement: R\n\nKawai works.\n`)
  }
  return root
}

afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('rename grep gate', () => {
  test('the working tree has no residual old name in non-test src or the current docs', () => {
    expect(renameGateResiduals(ROOT, cleanGitEnv())).toEqual([])
  })

  test('no main spec Purpose names the old product', () => {
    expect(purposeResiduals(ROOT)).toEqual([])
  })

  test('the runtime-naming Purpose keeps its one legacy compatibility reference', () => {
    // The landed Purpose, and the reference alone at either edge of the Purpose.
    for (const purpose of [RUNTIME_NAMING_PURPOSE, LEGACY_REFERENCE, `Kawai migrates ${LEGACY_REFERENCE}.`]) {
      expect(purposeResiduals(scratchSpecs({ 'runtime-naming': purpose }))).toEqual([])
    }
  })

  test('negative control: the Purpose check still reports the old product beside the compatibility reference, without its code span, and in any other capability', () => {
    const residual = (capability: string, purpose: string) => purposeResiduals(scratchSpecs({ [capability]: purpose }))
    // Any other old name in that Purpose: before or after the reference, a second
    // reference, or another spelling, case, wording or word boundary of it.
    for (const purpose of [
      `Kawai was called Agentboard. ${LEGACY_REFERENCE}`,
      `${LEGACY_REFERENCE} keep working, and so does ~/.agentboard.`,
      `${LEGACY_REFERENCE} and once more ${LEGACY_REFERENCE}`,
      'the legacy agentboard names',
      'the legacy `Agentboard` names',
      'The legacy `agentboard` names keep working.',
      'the legacy `agentboard` configuration names',
      `${LEGACY_REFERENCE}s keep working`,
      `uses${LEGACY_REFERENCE}`,
    ]) {
      expect(residual('runtime-naming', purpose)).toEqual(['openspec/specs/runtime-naming/spec.md'])
    }
    // The reference itself is a residual name in every other capability.
    for (const capability of ['app-updates', 'chat-debug', 'runtime-naming-extra']) {
      for (const purpose of [LEGACY_REFERENCE, 'the legacy agentboard names', 'Agentboard installs update in place.']) {
        expect(residual(capability, purpose)).toEqual([`openspec/specs/${capability}/spec.md`])
      }
    }
    expect(purposeResiduals(scratchSpecs({ 'runtime-naming': RUNTIME_NAMING_PURPOSE, 'app-updates': 'Installs Kawai.' }))).toEqual([])
    expect(purposeResiduals(scratchSpecs({ 'chat-debug': LEGACY_REFERENCE, 'runtime-naming': RUNTIME_NAMING_PURPOSE }))).toEqual(['openspec/specs/chat-debug/spec.md'])
  })

  test('negative control: a residual name injected outside the allowlist in a scratch repository is reported, and the compat sites are not', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-rename-gate-'))
    scratch.push(repo)
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
      fs.writeFileSync(path.join(repo, file), text)
    }
    write('src/server/env.ts', "export const LEGACY_ENV_PREFIX = 'AGENTBOARD_'\n")
    write('src/server/config.ts', "export const productName = 'Agentboard'\n")
    write('src/server/__tests__/x.test.ts', "const name = 'agentboard'\n")
    write('README.md', '# R\n\n## Environment\n\nAGENTBOARD_DB_PATH=~/.agentboard/agentboard.db\n\n## Upgrading from agentboard\n\nKawai was called agentboard.\n')
    const env = cleanGitEnv()
    for (const args of [['init', '-q'], ['add', '.']]) expect(spawnSync('git', args, { cwd: repo, env }).status).toBe(0)
    expect(renameGateResiduals(repo, env)).toEqual([
      { file: 'src/server/config.ts', line: 1, text: "export const productName = 'Agentboard'" },
      { file: 'README.md', line: 5, text: 'AGENTBOARD_DB_PATH=~/.agentboard/agentboard.db' },
    ])
    expect(grepGate(repo, GATE_PATHSPECS.src, env).map((hit) => hit.file)).toEqual(['src/server/config.ts', 'src/server/env.ts'])
  })

  test('negative control: each allowlist rule admits only its own lines', () => {
    const texts: Record<string, string> = {
      'docs/verification/a/README.md': '# A\n\nAGENTBOARD_DB_PATH=x\n',
      'docs/verification/b/README.md': '# B\n\n> Recorded before Kawai was renamed from agentboard: ...\n\nAGENTBOARD_DB_PATH=x\n',
    }
    const hits = [
      { file: 'src/client/stores/themeStore.ts', line: 1, text: "storage: createJSONStorage(() => withLegacyFallback(safeStorage, 'agentboard-theme'))," },
      { file: 'src/client/stores/themeStore.ts', line: 2, text: "const title = 'Agentboard'" },
      { file: 'src/server/db.ts', line: 1, text: ' * (rename-agentboard-to-kawai Decision 2)' },
      { file: 'src/server/db.ts', line: 2, text: "const dir = '.agentboard'" },
      { file: 'docs/verification/a/README.md', line: 3, text: 'AGENTBOARD_DB_PATH=x' },
      { file: 'docs/verification/b/README.md', line: 5, text: 'AGENTBOARD_DB_PATH=x' },
    ]
    expect(residualHits(hits, (file) => texts[file]!).map((hit) => `${hit.file}:${hit.line}`)).toEqual([
      'src/client/stores/themeStore.ts:2', 'src/server/db.ts:2', 'docs/verification/a/README.md:3',
    ])
  })
})
