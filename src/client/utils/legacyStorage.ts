// legacyStorage.ts - Browser storage keys move from `agentboard-*` to
// `kawai-*` (rename-agentboard-to-kawai Decision 7, table K). The copy works
// on the persistent `localStorage` directly, never through storage.ts's safe
// wrappers: `safeStorage.setItem` swallows a failed write into a per-tab
// memory copy that does not survive a reload, while `removeItem` would still
// delete the persistent legacy key. A legacy key is removed only after
// `localStorage.getItem(next)` reads back the bytes this call wrote, or when
// the new key already holds a usable persist value (K3). A failed or
// unconfirmed write never removes either key (`retained`): a read-back that
// differs cannot prove the new key's bytes are this call's (another tab may
// have written them), so they stay too. A new key that is not a usable persist
// value (an altered write, for example) never displaces the legacy one either
// (K3a): both stay, on this load and every later one until the new key holds
// a usable value. For the rest of a load with a `retained` key the stores'
// persist storage reads the legacy bytes first (`withLegacyFallback`), so the
// settings stay in effect, and the next load tries again.
import type { StateStorage } from 'zustand/middleware'
import { safeStorage } from './storage'

export type StorageKeyOutcome =
  /** Storage unavailable, or reading it threw (K5): nothing written or removed. */
  | 'unavailable'
  /** No legacy key (K1, K4). */
  | 'none'
  /** The new key already held a usable persist value; the legacy key was removed (K3). */
  | 'kept-new'
  /** Copied, read back equal, legacy removed (K2, K6). */
  | 'migrated'
  /** The write threw, the read-back was absent or differed, or the existing new key is unusable; no key removed (K3a, K8, K9). */
  | 'retained'

/** New keys whose copy was `retained` in this page load; their stores hydrate the legacy bytes. */
const retainedThisLoad = new Set<string>()

/** Forget this load's retained keys (tests only). */
export function resetRetainedKeys(): void {
  retainedThisLoad.clear()
}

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
  const outcome = copyStorageKey(legacy, next, storage)
  if (outcome === 'retained') retainedThisLoad.add(next)
  else retainedThisLoad.delete(next)
  return outcome
}

/**
 * Whether `bytes` is a value a persist store can hydrate from: JSON whose
 * `state` is an object, the envelope zustand's `persist` writes (K3, K3a).
 */
export function isUsablePersistValue(bytes: string): boolean {
  try {
    const parsed: unknown = JSON.parse(bytes)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return false
    const state = (parsed as { state?: unknown }).state
    return typeof state === 'object' && state !== null && !Array.isArray(state)
  } catch {
    return false
  }
}

function copyStorageKey(legacy: string, next: string, storage: PersistentStorage | null): StorageKeyOutcome {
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
  // An unusable new value keeps both keys, so the readable legacy bytes stay in effect (K3a).
  if (nextValue !== null && !isUsablePersistValue(nextValue)) return 'retained'
  if (nextValue === null) {
    try {
      storage.setItem(next, legacyValue)
      // A differing read-back may be another tab's write: keep it and the legacy key.
      if (storage.getItem(next) !== legacyValue) return 'retained'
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
 * Persist storage for a renamed key: reads `next`, falling back to the legacy
 * key's bytes while `next` is absent; when this load's copy was `retained`
 * (K3a, K8, K9) it reads the legacy bytes first, whatever `next` holds. Writes and
 * removals go to `next` only, so the legacy key stays until a later load
 * confirms the copy.
 */
export function withLegacyFallback(base: StateStorage, legacy: string, read: StateStorage = safeStorage): StateStorage {
  return {
    getItem(key) {
      if (retainedThisLoad.has(key)) {
        const legacyValue = read.getItem(legacy) as string | null
        if (legacyValue !== null) return legacyValue
      }
      const value = base.getItem(key) as string | null
      return value !== null ? value : (read.getItem(legacy) as string | null)
    },
    setItem: (key, value) => base.setItem(key, value),
    removeItem: (key) => base.removeItem(key),
  }
}
