// storageMigration.ts - Side-effect module: moves the four persisted stores'
// browser keys from `agentboard-*` to `kawai-*` (rename-agentboard-to-kawai
// Decision 7) before any store hydrates. `main.tsx` imports it first, and
// storageMigrationEntry.test.ts checks that order (table K, row K7).
import { migrateLegacyStorageKeys } from './utils/legacyStorage'

export const storageMigrationOutcomes = migrateLegacyStorageKeys()
