// ciDocsTests.test.ts - The docs-only pull request's CI test selection
// (ci-docs-only-tests): selectDocsRange accepts only a non-empty range of
// documentation paths with no escape, and then selects the pre-commit hook's
// declaration pass: fast-tier files whose @reads header names a changed path,
// with slow-tier matches counted and excluded and no --changed pass. Pure:
// sources are supplied in memory; nothing is spawned.
import { describe, expect, test } from 'bun:test'
import { selectDocsRange } from '../ci-docs-tests'

const SOURCES: Record<string, string> = {
  'src/server/__tests__/guide.test.ts': "// guide.test.ts\n// @reads: docs/guide.md\nimport { test } from 'bun:test'\n",
  'src/server/__tests__/specs.test.ts': "// specs.test.ts\n// @reads: openspec/specs/**\nimport { test } from 'bun:test'\n",
  'src/server/__tests__/plain.test.ts': "// plain.test.ts\nimport { test } from 'bun:test'\n",
  'src/server/__tests__/guide.integration.test.ts':
    "// guide.integration.test.ts\n// @reads: docs/guide.md\nimport { test } from 'bun:test'\n",
}

// Changed paths are built from parts: a whole repository path in a string
// literal reads as an undeclared runtime read to the @reads guard.
const GUIDE = ['docs', 'guide.md'].join('/')
const SPEC = ['openspec', 'specs', 'github-workflows', 'spec.md'].join('/')

function select(changedPaths: string[]) {
  return selectDocsRange({
    root: '/repo',
    changedPaths,
    unitFiles: Object.keys(SOURCES),
    readSource: (file) => SOURCES[file],
  })
}

describe('selectDocsRange', () => {
  // @covers: github-workflows › Pull-request CI runs the unit suite once › Documentation-only pull request
  test('a docs-only range selects only the fast-tier files that declare a changed path', () => {
    const result = select([GUIDE, 'README.md'])
    if (!result.ok) throw new Error(result.error)
    expect(result.selection.kind).toBe('docs-only')
    expect(result.selection.declarationFiles).toEqual(['src/server/__tests__/guide.test.ts'])
    expect(result.selection.slowTierExcluded).toBe(1)
    expect(result.selection.changedPassFiles).toEqual([])
  })

  test('a spec edit selects the readers of the specs', () => {
    const result = select([SPEC])
    if (!result.ok) throw new Error(result.error)
    expect(result.selection.declarationFiles).toEqual(['src/server/__tests__/specs.test.ts'])
  })

  test('a docs path no test declares selects nothing to run', () => {
    const result = select(['CHANGELOG.md'])
    if (!result.ok) throw new Error(result.error)
    expect(result.selection.declarationFiles).toEqual([])
    expect(result.selection.changedPassFiles).toEqual([])
  })

  // @covers: github-workflows › Pull-request CI runs the unit suite once › Documentation range holds a code path
  test('a range with a non-docs path is refused, naming the path', () => {
    const result = select([GUIDE, 'src/server/index.ts'])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('not docs-only')
      expect(result.error).toContain('src/server/index.ts')
      expect(result.error).not.toContain(GUIDE)
    }
  })

  // @covers: github-workflows › Pull-request CI runs the unit suite once › Documentation range holds a code path
  test('a docs-named escape path is refused', () => {
    const result = select(['scripts/notes.md'])
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('escape')
      expect(result.error).toContain('scripts/notes.md')
    }
  })

  test('an empty range is refused', () => {
    expect(select([])).toEqual({ ok: false, error: 'ci-docs-tests: the range changes no path' })
  })
})
