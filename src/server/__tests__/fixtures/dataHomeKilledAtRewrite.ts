// dataHomeKilledAtRewrite.ts - One default-mode start on the HOME in argv[2]
// that dies by SIGKILL the moment it renames anything onto the migration
// record in argv[3], with the inverse move onto argv[4] failing first (a
// stray kept, so the record stays and is rewritten). The process dies holding
// the exclusive lock after the lock replayed any journal at the legacy path
// and before the rewrite lands (dataHomeJournal.test.ts, note-9f2fb8c3).
import { realMoveOps } from '../../dbSafety/dataHomeApply'
import { resolveDataHomeUncached } from '../../dbSafety/dataHomeResolve'

const [home, record, stray] = process.argv.slice(2) as [string, string, string]
resolveDataHomeUncached({
  env: {},
  homeDir: home,
  probe: () => ({ state: 'free', skipped: 0 }),
  ops: {
    rename(from, to) {
      if (to === stray) throw new Error('EIO: undo failed')
      if (to === record) process.kill(process.pid, 'SIGKILL')
      realMoveOps.rename(from, to)
    },
    fsyncDir: (dir) => realMoveOps.fsyncDir(dir),
  },
})
console.log('not killed')
