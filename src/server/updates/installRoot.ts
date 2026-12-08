// installRoot.ts - where an update is allowed to write, discovered from how
// this process runs. A compiled binary lives in the documented flat layout
// `<root>/bin/kawai` + `<root>/dist/client` (the curl-then-tar install); a
// legacy root whose binary is `bin/agentboard` is accepted too and reports
// `binName: 'agentboard'`, so the swap refreshes both names
// (rename-agentboard-to-kawai Decision 4). Anything else is refused with a
// named error instead of guessed at. Running from source never writes the
// git tree: the release lands as a fresh install under `~/.kawai/app/`, a
// sibling the updater owns next to the data dir.

import path from 'node:path'
import fs from 'node:fs'
import { UpdateError } from './updateErrors'

/** The binary names an install root may run under; `agentboard` is the legacy one. */
export const INSTALL_BIN_NAMES = ['kawai', 'agentboard'] as const
export type InstallBinName = (typeof INSTALL_BIN_NAMES)[number]

export interface InstallRoot {
  /** Directory holding `bin/<binName>` and `dist/client`. */
  root: string
  binPath: string
  /** The running binary's name: `kawai`, or `agentboard` for a legacy root. */
  binName: InstallBinName
  /**
   * Paths relative to `root` the update replaces, in swap order: `bin/kawai`,
   * every alias below, then `dist/client` (table U rows U1, U2).
   */
  livePaths: string[]
  /**
   * Extra binary paths relative to `root` that receive a copy of the new
   * `bin/kawai`: `bin/agentboard` in a legacy root, so its service
   * definitions keep starting the new build; none otherwise.
   */
  binAliases: string[]
  clientDir: string
  /**
   * True when this process runs from the layout being updated (a swap of our
   * own files); false when installing a fresh release from source, where the
   * target may not exist yet.
   */
  compiled: boolean
}

export function platformSlug(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | null {
  if (platform === 'darwin') {
    if (arch === 'arm64') return 'darwin-arm64'
    if (arch === 'x64') return 'darwin-x64'
    return null
  }
  if (platform === 'linux') {
    if (arch === 'x64') return 'linux-x64'
    if (arch === 'arm64') return 'linux-arm64'
    return null
  }
  return null
}

export interface DiscoverInstallRootOptions {
  /** Path of the running executable; defaults to `process.execPath`. */
  execPath?: string
  /**
   * Whether this process runs from a compiled binary. Defaults to the
   * bunfs marker, which only exists inside `bun build --compile` output.
   */
  isCompiled?: boolean
  /** Home directory for the source-run install target. */
  homeDir?: string
  exists?: (path: string) => boolean
  mkdir?: (path: string) => void
  /**
   * `strict` (the default) also checks the live layout; `provenance` checks
   * only where the root comes from (binary name, `bin` directory), so the
   * update verb can settle a previous run's leftovers in that trusted root
   * before `assertLiveLayout` judges it (note-ea8e2e6c).
   */
  layout?: 'strict' | 'provenance'
}

/** See `discoverInstallRoot`; throws UpdateError on a refused layout. */
export function discoverInstallRoot(options: DiscoverInstallRootOptions = {}): InstallRoot {
  const {
    execPath = process.execPath,
    isCompiled = import.meta.url.includes('$bunfs'),
    homeDir = process.env.HOME || process.env.USERPROFILE || '',
    exists = (p: string) => fs.existsSync(p),
    mkdir = (p: string) => fs.mkdirSync(p, { recursive: true }),
    layout = 'strict',
  } = options

  if (!isCompiled) {
    // Source run: install fresh under the application directory. The git
    // checkout is never a write target; `~/.kawai/` stays data-only in this
    // server's mind, with `app/` as the install sibling.
    const root = path.join(homeDir, '.kawai', 'app')
    mkdir(path.dirname(root))
    return {
      root,
      binPath: path.join(root, 'bin', 'kawai'),
      binName: 'kawai',
      ...updatedPaths('kawai'),
      clientDir: path.join(root, 'dist', 'client'),
      compiled: false,
    }
  }

  const binDir = path.dirname(execPath)
  const root = path.dirname(binDir)
  const clientDir = path.join(root, 'dist', 'client')
  const binName = path.basename(execPath)
  if (!isInstallBinName(binName)) {
    throw layoutRefusal(execPath, `compiled binary is "${binName}", not "kawai" or "agentboard"`)
  }
  if (path.basename(binDir) !== 'bin') {
    throw layoutRefusal(execPath, `binary sits in "${path.basename(binDir)}", not a "bin" directory`)
  }
  const install: InstallRoot = { root, binPath: execPath, binName, ...updatedPaths(binName), clientDir, compiled: true }
  if (layout === 'strict') assertLiveLayout(install, exists)
  return install
}

/**
 * The live layout a compiled root must show before a swap: the running
 * binary and the client bundle beside it. A source-run target may not exist
 * yet and is not checked.
 */
export function assertLiveLayout(install: InstallRoot, exists: (path: string) => boolean = (p) => fs.existsSync(p)): void {
  if (!install.compiled) return
  if (!exists(install.binPath)) {
    throw layoutRefusal(install.binPath, 'binary path does not exist')
  }
  if (!exists(install.clientDir)) {
    throw layoutRefusal(install.binPath, `client bundle not found at ${install.clientDir}`)
  }
}

function layoutRefusal(execPath: string, why: string): UpdateError {
  return new UpdateError(
    'ERR_UPDATE_UNEXPECTED_LAYOUT',
    `Refusing update: ${why} (execPath ${execPath}, expected <root>/bin/kawai or <root>/bin/agentboard with dist/client beside it)`,
  )
}

function updatedPaths(binName: InstallBinName): Pick<InstallRoot, 'livePaths' | 'binAliases'> {
  const binAliases = binName === 'kawai' ? [] : [`bin/${binName}`]
  return { livePaths: ['bin/kawai', ...binAliases, 'dist/client'], binAliases }
}

function isInstallBinName(name: string): name is InstallBinName {
  return (INSTALL_BIN_NAMES as readonly string[]).includes(name)
}
