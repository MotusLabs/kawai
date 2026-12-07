// pruneWsSessionsProbe.ts - Runs the production startup prune in a child
// process. tmuxSessionRename.integration.test.ts launches it with a private
// TMUX_TMPDIR in its launch environment: `pruneOrphanedWsSessions` spawns tmux
// without an `env` option, so the child's tmux calls reach the socket its
// launch environment names, never the owner's server (I4).
//
// With `--kill-before-kill <name>`, the probe kills that session on the same
// private socket just before the prune's first destructive tmux command
// (`if-shell` or `kill-session`) runs, after every client-side listing, so
// only a guard inside the destructive command can see the group change
// (review F3, I3).
import { pruneOrphanedWsSessions } from '../../startupPreflight'

const flag = process.argv.indexOf('--kill-before-kill')
const raced = flag >= 0 ? process.argv[flag + 1] : undefined
if (raced) {
  const bun = Bun as typeof Bun & { spawnSync: typeof Bun.spawnSync }
  const spawnSync = bun.spawnSync
  let fired = false
  bun.spawnSync = ((...args: Parameters<typeof Bun.spawnSync>) => {
    const argv = args[0] as string[]
    if (!fired && (argv.includes('if-shell') || argv.includes('kill-session'))) {
      fired = true
      const killed = spawnSync(['tmux', 'kill-session', '-t', `=${raced}`], { stdout: 'pipe', stderr: 'pipe' })
      if (killed.exitCode !== 0) throw new Error(`probe could not kill ${raced}`)
    }
    return spawnSync(...args)
  }) as typeof Bun.spawnSync
}

pruneOrphanedWsSessions()
