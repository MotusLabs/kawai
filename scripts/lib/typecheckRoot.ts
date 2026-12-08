// typecheckRoot.ts - The root half of `bun run typecheck`: `tsc --noEmit`
// (incremental, build info under node_modules) with one recovery
// (typecheck-stale-buildinfo). A fresh build info stores text hashes as file
// signatures, so the first run after files change declaration-emits the
// dependent closure of each of them; after a large merge that walk exhausts
// Node's default heap, tsc dies of SIGABRT (status 134) and writes no build
// info, so every later run repeats it. When tsc dies that way while the
// project's build info exists, this removes the build info and runs the same
// command once more from a clean state, still at the default heap, which a
// clean run fits. Every other outcome is returned as is, and nothing is
// retried without a build info to remove: a cold run that outgrows the heap
// is reported, not repeated. `bun run check` reads the step's exit status
// alone, so its records are unaffected.
import fs from 'node:fs'
import path from 'node:path'

/** The root project's compiler command. `bun run` puts node_modules/.bin
 * first on PATH, as the package.json script's `tsc --noEmit` resolved it. */
export const ROOT_TSC = ['tsc', '--noEmit']

/** The exit status of a process that died of SIGABRT, Node's heap failure:
 * 128 plus the signal number, as a shell and Bun's `exited` both report it. */
export const HEAP_ABORT_STATUS = 134

export interface RootTypecheckDeps {
  /** Runs the compiler and resolves to its exit status: the exit code, or
   * 128 plus the signal number when it died of a signal. */
  spawn: () => Promise<number>
  /** The project's build info file, or null when this cannot find one. */
  buildInfo: () => string | null
  /** Removes that file; throws when it is not there or cannot be removed. */
  removeBuildInfo: (file: string) => void
  /** Names the removed file, once, before the clean rerun. */
  notice: (file: string) => void
}

/** The root typecheck's exit status. */
export async function typecheckRoot(deps: RootTypecheckDeps): Promise<number> {
  const first = await deps.spawn()
  if (first !== HEAP_ABORT_STATUS) return first
  const file = deps.buildInfo()
  if (file === null) return first
  try {
    deps.removeBuildInfo(file)
  } catch {
    return first
  }
  deps.notice(file)
  return deps.spawn()
}

/** The build info of the tsconfig.json in `root`, or null when that file
 * cannot be read as JSON, turns on neither incremental nor composite, or
 * names no tsBuildInfoFile (tsc then derives one; this does not guess it). */
export function buildInfoPath(root: string): string | null {
  let config: unknown
  try {
    config = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8'))
  } catch {
    return null
  }
  const options = (config as { compilerOptions?: Record<string, unknown> | null } | null)?.compilerOptions
  if (!options?.incremental && !options?.composite) return null
  const file = options.tsBuildInfoFile
  if (typeof file !== 'string' || file === '') return null
  return path.resolve(root, file)
}

/** `bun run typecheck`'s root half in this process: the compiler on PATH,
 * output inherited, the project in the working directory. */
export async function main(): Promise<number> {
  const proc = (): Promise<number> => {
    return Bun.spawn({ cmd: ROOT_TSC, env: process.env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' }).exited
  }
  const root = process.cwd()
  return typecheckRoot({
    spawn: proc,
    buildInfo: () => buildInfoPath(root),
    removeBuildInfo: (file) => fs.rmSync(file),
    notice: (file) =>
      console.error(
        `typecheck: tsc ran out of heap against its incremental build info (${path.relative(root, file)}); removed it and ran clean instead`,
      ),
  })
}
