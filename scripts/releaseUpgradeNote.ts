// releaseUpgradeNote.ts - The "Upgrading from agentboard" section that heads
// the GitHub Release body during the rename transition
// (rename-agentboard-to-kawai Open Question 6, decided yes in
// card-a74fbd70). Pure: `scripts/release.ts upgrade-note <tag>` prints it and
// release.yml passes the file to the release action ahead of the generated
// changelog. The follow-up change that ends the transition removes it.

const REPOSITORY = 'https://github.com/MotusLabs/kawai'

/** The README section the note links, at the released tag. */
export function upgradeNotesUrl(tag: string): string {
  return `${REPOSITORY}/blob/${encodeURIComponent(tag)}/README.md#upgrading-from-agentboard`
}

/** The Markdown section for the release `tag` (for example `v1.0.0-3900`). */
export function upgradeNoteMarkdown(tag: string): string {
  if (!/^v[0-9A-Za-z.+-]+$/.test(tag)) throw new Error(`not a release tag: ${JSON.stringify(tag)}`)
  return [
    '## Upgrading from agentboard',
    '',
    'This release renames agentboard to Kawai. Installed builds update themselves, and on first start the server moves its data. Read the new defaults before you update:',
    '',
    '| What | Before | Now |',
    '|---|---|---|',
    '| Data home | `~/.agentboard/` | `~/.kawai/` (moved on first start after a `pre-rename` backup) |',
    '| Database and log | `agentboard.db`, `agentboard.log` | `kawai.db`, `kawai.log` |',
    '| systemd unit | `agentboard.service` | `kawai.service` (re-run `systemd/install.sh` to switch) |',
    '| launchd agents | `com.agentboard`, `com.agentboard.logrotate` | `com.kawai`, `com.kawai.logrotate` (re-run `launchd/install.sh`) |',
    '| tmux session | `agentboard` | `kawai` (renamed on first start unless `TMUX_SESSION` is set) |',
    '| Release tarballs | `agentboard-<platform>.tar.gz` | `kawai-<platform>.tar.gz` (the old name is still published for now) |',
    '| Environment variables | `AGENTBOARD_*` | `KAWAI_*` (the old names still work and log a deprecation warning) |',
    '',
    'Existing services keep running through their old unit or agent until you re-run the installer.',
    `Upgrade and rollback steps: [README, "Upgrading from agentboard"](${upgradeNotesUrl(tag)}).`,
    '',
  ].join('\n')
}
