// updateInstaller.ts - the one update verb: discover the install root,
// download and verify the platform tarball, extract into staging outside the
// live root, and swap all-or-restore. Source runs never touch the git tree —
// the release lands as a fresh install under ~/.kawai/app. An install root
// with a binary alias (a legacy root's second binary name) gets the staged
// `bin/kawai` copied to that alias in staging, so one all-or-restore swap
// covers every live path. The restart verb is injected by the caller.
//
// Order (I5, note-ea8e2e6c): discovery checks only the root's provenance;
// the release is downloaded, verified, and staged outside the root; then a
// previous run's leftovers in that trusted root are settled
// (recoverInterruptedSwap), and only then the full live layout is checked
// before the swap. So an interrupted swap that left the client at its aside
// is put back by the next update instead of refused as a partial layout,
// and nothing in the live root changes before verification. Recovery runs
// only inside this verb, never at startup (decision-8c630b7d).

import fs from 'node:fs'
import path from 'node:path'
import { assertLiveLayout, discoverInstallRoot, platformSlug, type DiscoverInstallRootOptions, type InstallRoot } from './installRoot'
import { downloadAndVerify } from './updateDownload'
import { UpdateError } from './updateErrors'
import { extractTarball, swapInstallPaths } from './updateSwap'
import { recoverInterruptedSwap } from './updateSwapRecovery'
import type { LatestRelease } from './releaseFeed'

export interface InstallUpdateOptions {
  release: LatestRelease
  /** Platform slug override for tests; defaults to the running platform. */
  platform?: string
  discover?: (options?: DiscoverInstallRootOptions) => InstallRoot
  fetchImpl?: typeof fetch
  /**
   * Invoked after a successful swap, while the staged files are in place.
   * The caller restarts the deployment (systemd/launchd verb or re-exec).
   */
  restart?: () => void | Promise<void>
}

export interface InstallUpdateResult {
  /** The install root that now holds the new release. */
  root: string
  /** True when the running process's own files were swapped. */
  compiled: boolean
}

export async function installUpdate(options: InstallUpdateOptions): Promise<InstallUpdateResult> {
  const platform = options.platform ?? platformSlug()
  if (platform === null) {
    throw new UpdateError(
      'ERR_UPDATE_UNSUPPORTED_PLATFORM',
      `No release tarball exists for ${process.platform}-${process.arch}`,
    )
  }

  const discover = options.discover ?? discoverInstallRoot
  const install = discover({ layout: 'provenance' })

  // Staging lives beside the install root: outside it (the design forbids
  // writes into the live root before verification) yet on the same
  // filesystem, so the swap's renames can never fail cross-device.
  const stagingParent = path.dirname(install.root)
  fs.mkdirSync(stagingParent, { recursive: true })
  const stagingDir = fs.mkdtempSync(path.join(stagingParent, '.kawai-update-'))

  try {
    const verified = await downloadAndVerify({
      release: options.release,
      platform,
      stagingDir,
      fetchImpl: options.fetchImpl,
    })
    await extractTarball({ tarballPath: verified.tarballPath, stagingDir })
    stageBinaryAliases(stagingDir, install.binAliases)
    recoverInterruptedSwap(install.root, install.livePaths)
    assertLiveLayout(install)
    swapInstallPaths({ root: install.root, stagedRoot: stagingDir, livePaths: install.livePaths })
    await options.restart?.()
    return { root: install.root, compiled: install.compiled }
  } finally {
    // Everything worth keeping has been renamed into the install root; the
    // leftovers here (tarball, emptied dirs) are garbage on both paths.
    fs.rmSync(stagingDir, { recursive: true, force: true })
  }
}

/**
 * Copy the staged `bin/kawai` (mode included) to each alias path in staging.
 * A tarball without `bin/kawai` refuses the update before any live path moves.
 */
function stageBinaryAliases(stagingDir: string, aliases: readonly string[]): void {
  const staged = path.join(stagingDir, 'bin', 'kawai')
  for (const alias of aliases) {
    try {
      fs.copyFileSync(staged, path.join(stagingDir, alias))
    } catch (cause) {
      throw new UpdateError(
        'ERR_UPDATE_TARBALL_EXTRACT',
        `Staging ${alias} from ${staged} failed (${cause instanceof Error ? cause.message : String(cause)})`,
      )
    }
  }
}
