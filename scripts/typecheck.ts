// typecheck.ts - The root half of `bun run typecheck`: `tsc --noEmit` with
// the recovery for stale incremental build info (scripts/lib/typecheckRoot.ts).
// The agent-runtime package project follows in package.json's script.

import { main } from './lib/typecheckRoot'

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  })
