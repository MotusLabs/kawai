// updateSwap.ts - extract the verified tarball into staging and swap the
// live install all-or-restore. The live paths (`bin/kawai`, `dist/client`,
// and any binary alias the install root names; see installRoot) cannot be
// replaced in one atomic operation: `dist/client`
// is a directory and POSIX rename refuses to replace a non-empty directory
// (ENOTEMPTY). Correctness comes from ordering instead — each live path is
// moved aside before its replacement is moved in, and any failure restores
// every already-swapped path from its aside copy, leaving the install exactly
// as it was. A live path that does not exist yet (a fresh source install, or
// the first `bin/kawai` beside a legacy binary) has nothing to move aside;
// its placement is recorded too and restored by removal, so a failed update
// leaves no new path behind.
//
// Invariant I5 across failures and crashes (rename-agentboard-to-kawai,
// note-60201bc3): a path joins the rollback list the moment its original moves
// aside; the report says "restored unchanged" only when every undo succeeded;
// an intent record (`.update-pending`, then `.update-swapped` once every path
// is placed) tells the next run whether leftover asides are originals to put
// back or stale copies to drop (updateSwapRecovery.ts). No aside is deleted
// unless the record says the swap completed.

import fs from 'node:fs'
import path from 'node:path'
import { UpdateError } from './updateErrors'
import { asidePath, recoverInterruptedSwap, writeSwapRecord, SWAP_DONE, SWAP_PENDING } from './updateSwapRecovery'

export type TarRunner = (args: string[]) => Promise<{ exitCode: number | null; stderr: string }>

async function runTar(args: string[]): Promise<{ exitCode: number | null; stderr: string }> {
  const proc = Bun.spawn(['tar', ...args], {
    env: process.env,
    stdout: 'ignore',
    stderr: 'pipe',
  })
  const [stderr, exitCode] = await Promise.all([
    new Response(proc.stderr as ReadableStream<Uint8Array> | null).text(),
    proc.exited,
  ])
  return { exitCode, stderr }
}

export interface ExtractTarballOptions {
  tarballPath: string
  /** Directory to extract into; must be outside the live install root. */
  stagingDir: string
  /** Overridable tar invocation for tests. */
  runTarImpl?: TarRunner
}

/** Extract the verified tarball into `stagingDir`; throws UpdateError on failure. */
export async function extractTarball(options: ExtractTarballOptions): Promise<void> {
  const run = options.runTarImpl ?? runTar
  const result = await run(['-xzf', options.tarballPath, '-C', options.stagingDir])
  if (result.exitCode !== 0) {
    throw new UpdateError(
      'ERR_UPDATE_TARBALL_EXTRACT',
      `Extracting ${options.tarballPath} failed (${result.stderr.trim() || `exit ${result.exitCode}`})`,
    )
  }
}

export interface SwapInstallPathsOptions {
  /** Install root holding the binary and `dist/client` (see installRoot). */
  root: string
  /** Extracted release tree with the same layout, outside the live root. */
  stagedRoot: string
  /** Paths relative to both roots, in swap order (`InstallRoot.livePaths`). */
  livePaths: readonly string[]
}

/**
 * Replace every live path from the staged release. A previous run's leftovers
 * are settled first (recoverInterruptedSwap). Every live path is moved aside
 * before its replacement moves in; if placing any path fails, every path
 * already touched — the failing one included — is restored, so the install
 * is unchanged. If an undo itself fails, the error says the install was not
 * restored and names each original's recovery path; the intent record stays,
 * so the next run puts those originals back before changing anything.
 */
export function swapInstallPaths(options: SwapInstallPathsOptions): void {
  const { root, stagedRoot, livePaths } = options
  recoverInterruptedSwap(root, livePaths)

  // The paths that do not exist yet: their rollback is removal.
  const fresh = livePaths.filter((relative) => !fs.existsSync(path.join(root, relative)))
  try {
    writeSwapRecord(root, SWAP_PENDING, { livePaths: [...livePaths], fresh })
  } catch (cause) {
    throw new UpdateError('ERR_UPDATE_SWAP_FAILED', `Recording the swap into ${root} failed (${message(cause)}). Nothing was moved; the previous install was restored unchanged.`)
  }

  // `aside` is null for a fresh placement (nothing was moved aside).
  const touched: Array<{ live: string; aside: string | null; placed: boolean }> = []

  const rollback = (cause: unknown): UpdateError => {
    const problems: string[] = []
    for (const entry of [...touched].reverse()) {
      try {
        if (entry.placed) fs.rmSync(entry.live, { recursive: true, force: true })
        if (entry.aside !== null) fs.renameSync(entry.aside, entry.live)
      } catch (restoreCause) {
        const where = entry.aside !== null ? ` (the original is kept at ${entry.aside})` : ''
        problems.push(`${entry.live}: ${message(restoreCause)}${where}`)
      }
    }
    const why = `Swapping the update into ${root} failed (${message(cause)}).`
    if (problems.length > 0) {
      return new UpdateError(
        'ERR_UPDATE_SWAP_FAILED',
        `${why} The previous install was NOT restored: ${problems.join('; ')}. The next update run restores the kept originals before changing anything.`,
      )
    }
    fs.rmSync(path.join(root, SWAP_PENDING), { force: true })
    return new UpdateError('ERR_UPDATE_SWAP_FAILED', `${why} The previous install was restored unchanged.`)
  }

  try {
    for (const relative of livePaths) {
      const live = path.join(root, relative)
      const entry = { live, aside: null as string | null, placed: false }
      if (fs.existsSync(live)) {
        const aside = asidePath(live)
        fs.renameSync(live, aside)
        entry.aside = aside
      }
      // Accounted for from the moment its original moved (or before a fresh placement).
      touched.push(entry)
      // Fresh installs (source runs) may not have the parent directories.
      fs.mkdirSync(path.dirname(live), { recursive: true })
      fs.renameSync(path.join(stagedRoot, relative), live)
      entry.placed = true
    }
    // Every path is placed: from here on the asides are stale copies.
    fs.renameSync(path.join(root, SWAP_PENDING), path.join(root, SWAP_DONE))
  } catch (cause) {
    throw rollback(cause)
  }

  // Success: the aside copies are no longer needed, then the record goes.
  for (const { aside } of touched) {
    if (aside !== null) fs.rmSync(aside, { recursive: true, force: true })
  }
  fs.rmSync(path.join(root, SWAP_DONE), { force: true })
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
