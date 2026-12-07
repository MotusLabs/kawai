// pruneWsSessionsProbe.ts - Runs the production startup prune in a child
// process. tmuxSessionRename.integration.test.ts launches it with a private
// TMUX_TMPDIR in its launch environment: `pruneOrphanedWsSessions` spawns tmux
// without an `env` option, so the child's tmux calls reach the socket its
// launch environment names, never the owner's server (I4).
//
// With `--kill-after-first-list <name>`, the probe kills that session on the
// same private socket right after the prune's first `list-sessions` returns,
// so the prune's later decisions race a group change (review F3, I3).
import { pruneOrphanedWsSessions } from '../../startupPreflight'

const flag = process.argv.indexOf('--kill-after-first-list')
const raced = flag >= 0 ? process.argv[flag + 1] : undefined
if (raced) {
  const bun = Bun as typeof Bun & { spawnSync: typeof Bun.spawnSync }
  const spawnSync = bun.spawnSync
  let lists = 0
  bun.spawnSync = ((...args: Parameters<typeof Bun.spawnSync>) => {
    const result = spawnSync(...args)
    const argv = args[0] as string[]
    if (argv.includes('list-sessions') && lists++ === 0) {
      const killed = spawnSync(['tmux', 'kill-session', '-t', `=${raced}`], { stdout: 'pipe', stderr: 'pipe' })
      if (killed.exitCode !== 0) throw new Error(`probe could not kill ${raced}`)
    }
    return result
  }) as typeof Bun.spawnSync
}

pruneOrphanedWsSessions()
