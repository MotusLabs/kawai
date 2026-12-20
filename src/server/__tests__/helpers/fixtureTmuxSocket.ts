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

/** Refuse to start unless tmux is pointed at this fixture's own socket
 * directory (root/tmux) with no TMUX override. The child's startup listing
 * (startServer → logStartupState) runs tmux over this env; a launcher that
 * lost its env spread would otherwise read the host's live tmux — and tmux
 * prefers a nonempty TMUX socket path over TMUX_TMPDIR, so both must hold.
 * Called first thing by every child script that calls the real startServer(),
 * so a reverted launcher fails fast before the child's first tmux call. */
export function refuseWithoutPrivateTmuxSocket(root: string): void {
  const tmuxDir = path.join(root, 'tmux')
  if (process.env.TMUX_TMPDIR !== tmuxDir || process.env.TMUX) {
    console.error(`refusing to start: TMUX_TMPDIR must be ${tmuxDir} and TMUX empty (TMUX_TMPDIR=${process.env.TMUX_TMPDIR ?? ''}, TMUX=${process.env.TMUX ?? ''})`)
    process.exit(1)
  }
}
