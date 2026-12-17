// The top bar's team switcher (team-workspace-redesign 1.4): the discovered
// repositories' teams, plus the shown team when it is a plain directory.
// Picking another team keeps the area and its sub-view (and Insights' window)
// and drops the selection, which names an item of the old team only
// ("Switching teams keeps the area").
import type { WorkspaceRepository } from '@shared/workspace'
import { repositoryTeamKey } from '../../../utils/teamKey'
import type { TeamLocation } from '../../../utils/teamLocation'

/** The switcher's choices: each repository's team key with its name; the shown key leads when unlisted. */
export function teamChoices(repositories: readonly WorkspaceRepository[] | null | undefined, current: string): Array<{ key: string; label: string }> {
  const choices = (repositories ?? []).map(repository => ({ key: repositoryTeamKey(repository), label: repository.name }))
  if (!choices.some(choice => choice.key === current)) {
    choices.unshift({ key: current, label: current.split('/').filter(Boolean).at(-1) ?? current })
  }
  return choices
}

/** The location of `teamKey` on the same area as `location` (D2). */
export function switchedLocation(location: TeamLocation, teamKey: string): TeamLocation {
  return {
    teamKey,
    tab: location.tab,
    ...(location.sub !== undefined ? { sub: location.sub } : {}),
    ...(location.window !== undefined ? { window: location.window } : {}),
  }
}

export default function TeamSwitcher({ location, repositories, onSwitch }: {
  location: TeamLocation
  repositories: readonly WorkspaceRepository[] | null | undefined
  onSwitch: (location: TeamLocation) => void
}) {
  const choices = teamChoices(repositories, location.teamKey)
  return <label className="inline-flex min-w-0 items-center gap-1 text-sm text-secondary">
    <span className="sr-only">Team</span>
    <select data-testid="team-switcher" aria-label="Team" value={location.teamKey}
      className="min-w-0 max-w-[14rem] truncate rounded border border-border bg-transparent px-1.5 py-1 text-sm text-primary"
      onChange={event => { if (event.target.value !== location.teamKey) onSwitch(switchedLocation(location, event.target.value)) }}>
      {choices.map(choice => <option key={choice.key} value={choice.key}>{choice.label}</option>)}
    </select>
  </label>
}
