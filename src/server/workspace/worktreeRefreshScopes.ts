// Route a watcher path to its affected repositories and checkout roots.
import path from 'node:path'
import type { WorkspaceRepository } from '../../shared/workspace'
import { canonicalizePath } from '../git/repositoryResolution'

type Scope = Set<string> | null // null selects the whole repository

function contains(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep)
}

function overlaps(left: string, right: string): boolean {
  return contains(left, right) || contains(right, left)
}

export function worktreeRefreshScopes(paths: string[], repositories: WorkspaceRepository[]): Map<string, Scope> {
  const scopes = new Map<string, Scope>()
  for (const rawPath of paths) {
    if (!path.isAbsolute(rawPath)) {
      return new Map(repositories.map(({ commonDir }) => [commonDir, null]))
    }
    const lexical = path.resolve(rawPath)
    const canonical = canonicalizePath(lexical)
    const affected = repositories.flatMap(({ commonDir, worktrees }) => {
      const shared = overlaps(commonDir, canonical) || overlaps(commonDir, lexical)
      const roots = worktrees.map((worktree) => worktree.path).filter(
        (root) => overlaps(root, canonical) || overlaps(root, lexical),
      )
      return shared || roots.length > 0 ? [{ commonDir, roots, shared }] : []
    })
    for (const { commonDir, roots, shared } of affected) {
      const prior = scopes.get(commonDir)
      if (prior === null) continue
      if (shared || canonical !== lexical || affected.length > 1 || roots.some((root) =>
        !contains(root, canonical) || contains(path.join(root, '.git'), canonical),
      )) {
        scopes.set(commonDir, null)
        continue
      }
      // For nested linked worktrees both the linked checkout and its containing
      // checkout can observe a path. Other linked checkouts cannot.
      const selected = prior ?? new Set<string>()
      for (const root of roots) selected.add(root)
      scopes.set(commonDir, selected)
    }
  }
  return scopes
}
