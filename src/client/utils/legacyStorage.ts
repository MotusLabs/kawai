// legacyStorage.ts - Browser storage keys move from `agentboard-*` to
// `kawai-*` (rename-agentboard-to-kawai Decision 7, table K). The copy works
// on the persistent `localStorage` directly, never through storage.ts's safe
// wrappers: `safeStorage.setItem` swallows a failed write into a per-tab
// memory copy that does not survive a reload, while `removeItem` would still
// delete the persistent legacy key. A legacy key is removed only after
// `localStorage.getItem(next)` reads back the bytes this call wrote (or a
// value already stored under the new key, K3). A failed or unconfirmed write
// leaves both keys as they were (`retained`), and the stores' persist storage
// reads the legacy bytes while the new key is absent (`withLegacyFallback`),
// so the settings stay in effect and the next load tries again.
import type { StateStorage } from 'zustand/middleware'
import { safeStorage } from './storage'

export type StorageKeyOutcome =
  /** Storage unavailable, or reading it threw (K5): nothing written or removed. */
  | 'unavailable'
  /** No legacy key (K1, K4). */
  | 'none'
  /** The new key already existed; the legacy key was removed (K3). */
  | 'kept-new'
  /** Copied, read back equal, legacy removed (K2, K6). */
  | 'migrated'
  /** The write threw or the read-back differed; both keys kept (K8, K9). */
  | 'retained'

/** The four persisted stores' keys, legacy → new. */
export const STORAGE_KEY_RENAMES = [
  ['agentboard-settings', 'kawai-settings'],
  ['agentboard-theme', 'kawai-theme'],
  ['agentboard-workspace', 'kawai-workspace'],
  ['agentboard-session', 'kawai-session'],
] as const

type PersistentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function persistentStorage(): PersistentStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function migrateStorageKey(
  legacy: string,
  next: string,
  storage: PersistentStorage | null = persistentStorage(),
): StorageKeyOutcome {
  if (!storage) return 'unavailable'
  let legacyValue: string | null
  let nextValue: string | null
  try {
    legacyValue = storage.getItem(legacy)
    if (legacyValue === null) return 'none'
    nextValue = storage.getItem(next)
  } catch {
    return 'unavailable'
  }
  if (nextValue === null) {
    try {
      storage.setItem(next, legacyValue)
      const readBack = storage.getItem(next)
      if (readBack !== legacyValue) {
        // Drop our own unconfirmed write so the fallback reads the legacy bytes.
        if (readBack !== null) storage.removeItem(next)
        return 'retained'
      }
    } catch {
      return 'retained'
    }
  }
  try {
    storage.removeItem(legacy)
  } catch {
    return 'retained'
  }
  return nextValue === null ? 'migrated' : 'kept-new'
}

/** Run the four renames once; the outcome per new key. */
export function migrateLegacyStorageKeys(
  storage: PersistentStorage | null = persistentStorage(),
): Record<string, StorageKeyOutcome> {
  const outcomes: Record<string, StorageKeyOutcome> = {}
  for (const [legacy, next] of STORAGE_KEY_RENAMES) outcomes[next] = migrateStorageKey(legacy, next, storage)
  return outcomes
}

/**
 * Persist storage for a renamed key: reads `next`, and while `next` is
 * absent, the legacy key's bytes (a `retained` copy, K8/K9). Writes and
 * removals go to `next` only, so the legacy key stays until a later load
 * confirms the copy.
 */
export function withLegacyFallback(base: StateStorage, legacy: string, read: StateStorage = safeStorage): StateStorage {
  return {
    getItem(key) {
      const value = base.getItem(key) as string | null
      return value !== null ? value : (read.getItem(legacy) as string | null)
    },
    setItem: (key, value) => base.setItem(key, value),
    removeItem: (key) => base.removeItem(key),
  }
}
