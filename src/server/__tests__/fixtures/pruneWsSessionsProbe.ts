// pruneWsSessionsProbe.ts - Runs the production startup prune in a child
// process. tmuxSessionRename.integration.test.ts launches it with a private
// TMUX_TMPDIR in its launch environment: `pruneOrphanedWsSessions` spawns tmux
// without an `env` option, so the child's tmux calls reach the socket its
// launch environment names, never the owner's server (I4).
import { pruneOrphanedWsSessions } from '../../startupPreflight'

pruneOrphanedWsSessions()
