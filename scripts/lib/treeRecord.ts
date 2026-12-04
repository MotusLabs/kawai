// treeRecord.ts - The full-pass record of one committed tree (per-result-suite
// D4, pre-push-bun-pin D2). `bun run check` keys its records by the working
// tree's tree id plus the Bun version, platform, and architecture
// (checkKey.ts); a commit whose tree is that id is the same content, so its
// record is found under the same key. The lookup names the Bun version it
// keys for: the running Bun by default (the commit hook's message-only amend
// gate), or the pushed tree's own pin (the pre-push hook's second lookup).
// The platform and architecture are always the running ones. Both hooks
// only read; writing stays checkRun's alone.

import { contentKeyFrom } from '../../src/server/checks/checkKey'
import { readRecord, type CheckRecord } from '../../src/server/checks/checkRecords'

/** The content key a full check of `treeId` records under, for `bunVersion`
 * (the running Bun by default) on this platform and architecture. */
export function treeRecordKey(treeId: string, bunVersion: string = Bun.version): string {
  return contentKeyFrom({
    treeId,
    bunVersion,
    platform: process.platform,
    arch: process.arch,
  })
}

/** A readable full pass for `treeId` under `bunVersion` in `dir`, or null.
 * readRecord rejects malformed retries along with bad shapes and stale
 * records. The record also has to describe this tree and runtime. */
export function readTreeRecord(
  dir: string,
  treeId: string,
  now = Date.now(),
  bunVersion: string = Bun.version
): CheckRecord | null {
  const record = readRecord(dir, treeRecordKey(treeId, bunVersion), now)
  if (record === null) return null
  if (record.treeId !== treeId) return null
  if (record.bun !== bunVersion || record.platform !== process.platform || record.arch !== process.arch) {
    return null
  }
  return record
}
