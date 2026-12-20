// Private tmux socket directory for the fixture children that call the real
// startServer(): bootstrap's startup listing (logStartupState → listWindows)
// runs tmux over the child's process env (runTmux → sanitizedTmuxEnv), so a
// spawn without TMUX_TMPDIR reads the host's live tmux. Pointing TMUX_TMPDIR
// at a directory of the fixture root makes tmux address a socket with no
// server, the error classifies as session-absent, and the listing is empty.
import { mkdirSync } from 'node:fs'
import path from 'node:path'

/** Create `<root>/tmux` and return the env spread that points tmux's client at it. */
export function fixtureTmuxSocketEnv(root: string): { TMUX: string; TMUX_TMPDIR: string } {
  const tmuxDir = path.join(root, 'tmux')
  mkdirSync(tmuxDir, { recursive: true })
  return { TMUX: '', TMUX_TMPDIR: tmuxDir }
}
