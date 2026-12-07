// Which team each chat session belongs to (agent-teams design D6), kept in
// memory beside the manager's records. Team resolution runs git, so it is
// asynchronous: `track` starts it and `onResolved` fires once the answer is
// in (and again whenever the session's project path moves to another team).
// Group display — label, and whether the group's file still exists — is read
// from the team's catalog on demand, so a removed or edited file shows up the
// next time the session is published.
import fs from 'node:fs'
import path from 'node:path'
import { groupCatalogStamp, loadGroupCatalog, type GroupCatalog } from './groupCatalog'
import type { GroupEffort } from './groupFile'
import { buildTeamPrompt } from './teamPrompt'
import { resolveTeam, type TeamIdentity } from './teamIdentity'
import { OutboundDestinations } from '../outbound/destinations'

export interface SessionGroupInfo {
  /** The group's label, or its id when the group is missing. */
  label: string
  /** The stored id names no group of the team's catalog any more. */
  missing: boolean
}

interface Entry {
  projectPath: string
  team?: TeamIdentity
  /** In-flight resolution for `projectPath`, shared by repeated tracks. */
  pending?: Promise<void>
}

/** A catalog kept warm between file changes (validated by stamp, below). */
interface CachedCatalog {
  stamp: string
  catalog: GroupCatalog
}

export class SessionTeams {
  private readonly entries = new Map<string, Entry>()
  /**
   * Parsed catalogs keyed by team id and groups root, reused while the files'
   * listing stamp holds. Status flips re-ask for group labels on every turn
   * boundary; without this each one would re-read and re-parse every file.
   */
  private readonly catalogCache = new Map<string, CachedCatalog>()

  /** Reads `~/.kawai/outbound.json` the same home-scoped way as the catalogs. */
  private readonly outbound: OutboundDestinations

  constructor(
    private readonly options: {
      /** Home holding the user-level `.kawai/groups/`; tests inject it. */
      homeDir?: string
      /** A session's team became known or changed. */
      onResolved?: (sessionId: string) => void
      /** The destinations loader (execution-safety-recovery D2); defaults to one on `homeDir`. */
      outbound?: OutboundDestinations
      /**
       * The repository team last recorded for a session (its common git
       * dir), for a session whose project directory no longer exists.
       */
      recordedTeam?: (sessionId: string) => string | undefined
    } = {}
  ) {
    this.outbound = options.outbound
      ?? new OutboundDestinations(this.options.homeDir ? { homeDir: this.options.homeDir } : {})
  }

  /** Start (or redo, when the path changed) team resolution for a session. */
  track(sessionId: string, projectPath: string): Promise<void> {
    const current = this.entries.get(sessionId)
    if (current?.projectPath === projectPath) return current.pending ?? Promise.resolve()
    const entry: Entry = { projectPath, ...(current?.team ? { team: current.team } : {}) }
    this.entries.set(sessionId, entry)
    entry.pending = this.resolve(sessionId, projectPath).then(team => {
      // A newer track() or forget() superseded this resolution.
      if (this.entries.get(sessionId) !== entry) return
      delete entry.pending
      const changed = entry.team?.teamId !== team.teamId || entry.team?.groupsRoot !== team.groupsRoot
      entry.team = team
      if (changed) this.options.onResolved?.(sessionId)
    })
    return entry.pending
  }

  /**
   * The session's team. A project directory that no longer exists (a removed
   * worktree) is not a directory outside any repository: git can no longer
   * say which repository it belonged to, so a session with a repository team
   * recorded while the directory existed keeps that team instead of becoming
   * a team of its own, keyed by a path that is gone. Without a recorded
   * repository team the path resolves as before.
   */
  private async resolve(sessionId: string, projectPath: string): Promise<TeamIdentity> {
    if (!fs.existsSync(projectPath)) {
      const recorded = this.options.recordedTeam?.(sessionId)
      const identity = recorded === undefined ? undefined : repositoryIdentity(recorded)
      if (identity) return identity
    }
    return resolveTeam(projectPath)
  }

  forget(sessionId: string): void {
    this.entries.delete(sessionId)
  }

  /** The session's team; undefined until resolution finishes. */
  teamOf(sessionId: string): TeamIdentity | undefined {
    return this.entries.get(sessionId)?.team
  }

  /** Mailbox opens wait for startup/path-change resolution before scoping. */
  async resolvedTeamOf(sessionId: string): Promise<TeamIdentity | undefined> {
    let entry = this.entries.get(sessionId)
    while (entry?.pending) {
      await entry.pending
      entry = this.entries.get(sessionId)
    }
    return entry?.team
  }

  /** Session ids whose resolved team is `teamId`. */
  membersOf(teamId: string): string[] {
    return [...this.entries].filter(([, entry]) => entry.team?.teamId === teamId).map(([id]) => id)
  }

  /**
   * The team's identity by id — a team with no live member still resolves,
   * its groups root read off the id the way `resolveTeam` derives it (an
   * execution's ticks must not depend on a session existing).
   */
  identityFor(teamId: string): TeamIdentity | undefined {
    const member = this.membersOf(teamId)[0]
    if (member !== undefined) return this.teamOf(member)
    return repositoryIdentity(teamId)
  }

  /**
   * Whether any tracked session (live or archived; killed ones are forgotten)
   * belongs to `teamId`, once every in-flight resolution has settled — a view
   * opened right after a restart must not be refused while teams resolve.
   */
  async hasTeam(teamId: string): Promise<boolean> {
    if (this.membersOf(teamId).length > 0) return true
    // One settle pass: a rejected resolution never clears its `pending`, so
    // looping until none remain could spin forever.
    await Promise.allSettled([...this.entries.values()].flatMap(entry => entry.pending ? [entry.pending] : []))
    return this.membersOf(teamId).length > 0
  }

  /** Display state of a session's group; undefined until its team is known. */
  groupInfo(sessionId: string, groupId: string, cache?: Map<string, GroupCatalog>): SessionGroupInfo | undefined {
    const group = this.catalogOf(sessionId, cache)?.groups.get(groupId)?.group
    if (!this.teamOf(sessionId)) return undefined
    return group ? { label: group.label, missing: false } : { label: groupId, missing: true }
  }

  /**
   * The system-prompt addition for a spawn (design D7), read from the files
   * as they are now. A missing group gets the note without a role; a team
   * not resolved yet gets the note with no group list. The outbound facts
   * ride along (execution-safety-recovery D1), read from the loader at each
   * call so an edit reaches only the next spawn.
   */
  promptFor(sessionId: string, groupId: string | null | undefined): string {
    const catalog = this.catalogOf(sessionId)
    const groups = [...(catalog?.groups.values() ?? [])].map(entry => entry.group)
    const group = groupId ? catalog?.groups.get(groupId)?.group : undefined
    return buildTeamPrompt({ sessionId, groups, ...(group ? { group } : {}), outbound: this.outbound.facts() })
  }

  /**
   * The launch effort for a spawn (group-effort D2), read from the files as
   * they are now like `promptFor`: the group's `profileEffort` entry for the
   * member's profile (group-profile-effort D2), else its `effort`; undefined
   * without a group, team, or either, leaving Claude Code's own settings to
   * decide.
   */
  effortFor(
    sessionId: string, groupId: string | null | undefined, profileId: string
  ): GroupEffort | undefined {
    const group = groupId ? this.catalogOf(sessionId)?.groups.get(groupId)?.group : undefined
    return group?.profileEffort?.[profileId] ?? group?.effort
  }

  /**
   * The role's auto-compaction window for a spawn (mimo-million-token-context
   * D3), read from the files as they are now like `effortFor`: the group's
   * `profileAutoCompactWindow` entry for the member's profile, else its
   * `autoCompactWindow`; undefined without a group, team, or either, leaving
   * the catalog scalar or today's launch to decide.
   */
  compactWindowFor(
    sessionId: string, groupId: string | null | undefined, profileId: string
  ): number | undefined {
    const group = groupId ? this.catalogOf(sessionId)?.groups.get(groupId)?.group : undefined
    return group?.profileAutoCompactWindow?.[profileId] ?? group?.autoCompactWindow
  }

  /**
   * The session's team catalog; undefined until resolved. A per-cycle `cache`
   * map shares one read across a dispatch pass; behind both sits a parsed
   * catalog reused while its files' stamp is unchanged, so frequent callers
   * (status flips, spawns) still see edits without re-reading every turn.
   */
  catalogOf(sessionId: string, cache?: Map<string, GroupCatalog>): GroupCatalog | undefined {
    const team = this.teamOf(sessionId)
    return team ? this.catalogForTeam(team, cache) : undefined
  }

  /** A team's catalog, for callers that hold the team rather than a session. */
  catalogForTeam(team: TeamIdentity, cache?: Map<string, GroupCatalog>): GroupCatalog {
    const cached = cache?.get(team.teamId)
    if (cached) return cached
    const context = {
      groupsRoot: team.groupsRoot,
      ...(this.options.homeDir ? { homeDir: this.options.homeDir } : {}),
    }
    const stamp = groupCatalogStamp(context)
    // Same team from two worktrees would share an id but not a groups root.
    const key = `${team.teamId}\0${team.groupsRoot}`
    const warm = this.catalogCache.get(key)
    if (warm && warm.stamp === stamp) {
      cache?.set(team.teamId, warm.catalog)
      return warm.catalog
    }
    const catalog = loadGroupCatalog(context)
    this.catalogCache.set(key, { stamp, catalog })
    cache?.set(team.teamId, catalog)
    return catalog
  }
}

/** A non-bare repository's team by its common dir `<main tree>/.git`, groups read from the main tree; undefined for any other id. */
function repositoryIdentity(teamId: string): TeamIdentity | undefined {
  return path.basename(teamId) === '.git' ? { teamId, groupsRoot: path.dirname(teamId) } : undefined
}
