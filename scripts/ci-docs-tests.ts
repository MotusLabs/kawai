// ci-docs-tests.ts - The docs-only pull request's unit tests in CI
// (ci-docs-only-tests). CI runs it instead of the whole unit suite when the
// `changes` job classified a pull request as docs-only: it lists the paths
// between two revisions (the PR merge commit's base parent and the merge
// commit), and runs the same declaration pass the pre-commit hook runs for a
// docs-only commit — the fast-tier files whose `@reads` header matches a
// changed path, through the suite runner. A range that holds a non-docs path
// or an escape is refused (exit 2), so a misclassified PR fails CI instead of
// running too little.
//
//   bun scripts/ci-docs-tests.ts <base> <head>

import { runGit } from '../src/server/git/gitCommand'
import {
  isDocsOnlyPath,
  runAffectedTests,
  selectAffectedTests,
  type AffectedSelection,
} from './affected-tests'
import { listUnitTestFiles } from './lib/reads'

export type DocsRangeSelection = { ok: true; selection: AffectedSelection } | { ok: false; error: string }

// Classifies a docs-only range's changed paths. The paths stand in for a
// commit's staged paths, so selectAffectedTests applies the hook's rules
// unchanged: escapes first, then the docs-only declaration pass.
export function selectDocsRange(input: {
  root: string
  changedPaths: readonly string[]
  unitFiles: readonly string[]
  readSource?: (file: string) => string
}): DocsRangeSelection {
  if (input.changedPaths.length === 0) {
    return { ok: false, error: 'ci-docs-tests: the range changes no path' }
  }
  const nonDocs = input.changedPaths.filter((candidate) => !isDocsOnlyPath(candidate))
  if (nonDocs.length > 0) {
    return { ok: false, error: `ci-docs-tests: the range is not docs-only: ${nonDocs.join(', ')}` }
  }
  const selection = selectAffectedTests({
    root: input.root,
    unitFiles: input.unitFiles,
    changed: { staged: [...input.changedPaths], unstaged: [], untracked: [] },
    readSource: input.readSource,
  })
  if (selection.kind !== 'docs-only') {
    return {
      ok: false,
      error: `ci-docs-tests: the range selects ${selection.kind}, not docs-only: ${selection.escapePaths.join(', ')}`,
    }
  }
  return { ok: true, selection }
}

async function main(argv: readonly string[]): Promise<number> {
  if (argv.length !== 2) {
    console.error('usage: bun scripts/ci-docs-tests.ts <base> <head>')
    return 2
  }
  const top = runGit(['rev-parse', '--show-toplevel'], { cwd: process.cwd() })
  if (!top.ok) {
    console.error(`ci-docs-tests: not a git repository (${top.stderr.trim()})`)
    return 2
  }
  const root = top.stdout.trim()
  const diff = runGit(['diff', '--no-renames', '--name-only', '-z', argv[0], argv[1]], { cwd: root })
  if (!diff.ok) {
    console.error(`ci-docs-tests: git diff failed: ${diff.stderr.trim()}`)
    return 2
  }
  const changedPaths = diff.stdout.split('\0').filter((entry) => entry !== '')
  const result = selectDocsRange({ root, changedPaths, unitFiles: listUnitTestFiles(root) })
  if (!result.ok) {
    console.error(result.error)
    return 2
  }
  const files = result.selection.declarationFiles
  console.log(`ci-docs-tests: ${changedPaths.length} docs path(s); ${files.length} declared test file(s)`)
  for (const file of files) console.log(`  ${file}`)
  const outcome = await runAffectedTests({ root, selection: result.selection })
  for (const line of outcome.lines) console.log(line)
  for (const failure of outcome.failures) console.error(failure)
  return outcome.code
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exit(2)
    })
}
