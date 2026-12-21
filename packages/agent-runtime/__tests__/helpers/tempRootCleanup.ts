// Removal of the temp roots the test helpers create (task W4 tmp-leak r1
// A1-A3): every root registered here is removed after the tests of the run
// that created it have ended — bun:test's afterAll, registered once when
// this module first loads (during collection of the importing test file),
// so a describe-level root shared across tests, or a home borrowed from one
// root by another, stays usable for as long as any test can touch it
// (r1 A3). bun test skips the process's 'exit' and 'beforeExit' listeners
// (probed on bun 1.4.5), so afterAll carries the removal in the test runner
// and the 'exit' listener backs it up for a plain `bun run` exit. Each
// removal is recursive and forced, tolerates a root that is already gone,
// and swallows every error with one retry: a root still being written by an
// exiting child must never throw into a test, a hook, or the exit path
// itself (r1 A3). Exits that skip all of these paths — SIGKILL, a runner
// timeout kill — are out of scope (r1 X4).
//
// Scope limit (r4 A1/X5): this covers the runs that give each test file
// its own module registry — the runner (`bun run test`, whose --parallel
// implies --isolate) and a bare single-file `bun test`. A bare `bun test`
// over several files in one process WITHOUT --isolate loads this module
// once, so the afterAll runs for the first importing file only and later
// files' roots remain (probed on bun 1.4.5: the shared two-file run leaks
// the later file's root). Covering that shared mode would need a test
// preload or caller edits, both excluded (r4 I2, X5).
import { rmSync } from 'node:fs'
import { afterAll } from 'bun:test'

const roots = new Set<string>()

function removeRootQuietly(root: string): void {
  // One retry: an exiting child can hold or recreate an entry between the
  // scan and the unlink; a second pass usually clears the remains, and
  // whatever still survives is left behind, never thrown.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      rmSync(root, { recursive: true, force: true })
      return
    } catch {
      // tolerated: already gone, busy, or still being written (r1 A3)
    }
  }
}

function removeRegisteredRoots(): void {
  for (const root of roots) removeRootQuietly(root)
}

// Registered at module load, the only moment every importer of this module
// shares: collection of a test file. Outside a test run the registration
// throws and the 'exit' listener below stays as the only path.
try {
  afterAll(removeRegisteredRoots)
} catch {
  // not inside a test run
}
process.on('exit', removeRegisteredRoots)

/** Registers `root` for removal once the run's tests have ended. */
export function trackTempRoot(root: string): void {
  roots.add(root)
}
