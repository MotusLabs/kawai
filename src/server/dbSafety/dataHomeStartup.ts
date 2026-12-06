// dataHomeStartup.ts - Settle the data home before anything reads it
// (rename-agentboard-to-kawai Decision 2, task 3.7). Imported for its side
// effect as the first import of `bootstrap.ts`, so the resolver runs (and a
// default-mode migration or reconciliation finishes) before `config.ts`
// evaluates its log and pid-file paths and before `initDatabase` opens a
// database. A refusal is memoized, not thrown: `startServer` reports it on
// stderr and exits before `initDatabase`. Imports no logger and no config.
import { resolveDataHome } from './dataHomeResolve'

resolveDataHome()
