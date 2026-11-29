// update-merge-trailers E1 over the landing matrix's real bare origin. When a
// team lists `updateMergeTrailers`, its branch update goes through the merges
// API with GitHub's subject and the trailer, and update-branch never runs.
// The merge commit on origin carries the trailer, and the change lands on the
// clean-merge check as before.
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import {
  createMatrixBench, createMatrixWorld, git, passedChange, pushCommit, removeMatrixWorld, startedExecution,
  type MatrixBench, type MatrixWorld,
} from './executionMatrixHarness'

const TRAILERS = ['Model-Vendor: none']

let matrix: MatrixWorld
let h: MatrixBench

beforeAll(async () => { matrix = await createMatrixWorld('kawai-update-trailers-') })
afterAll(() => removeMatrixWorld(matrix))
beforeEach(() => {
  h = createMatrixBench(matrix, {
    executor: () => ({ settings: { planExecution: async () => ({ floorChecks: null, maxParallelChanges: 2, mergeMethod: 'merge', updateMergeTrailers: TRAILERS }) } }),
  })
})
afterEach(() => { h.executor.close(); h.bench.db.close() })

const row = (executionId: string, change: string) => h.executions.change(executionId, change)!

// @covers: plan-execution › Branch updates can carry the team's trailers › Configured trailers
test('E1: the update merge carries the trailer, update-branch never runs, and the change lands', async () => {
  const executionId = await startedExecution(h, [{ change: 'trailer-a' }])
  const reviewed = await passedChange(h, executionId, 'trailer-a')
  pushCommit(matrix, 'master', 'other-trailer.txt', 't\n')
  for (let pass = 0; pass < 4 && row(executionId, 'trailer-a').state !== 'landed'; pass++) await h.tick()
  expect(row(executionId, 'trailer-a').state).toBe('landed')
  expect(h.gh.updates).toEqual([])
  const branch = row(executionId, 'trailer-a').branch!
  const message = `Merge branch 'master' into ${branch}\n\nModel-Vendor: none`
  expect(h.gh.mergeBranches).toEqual([{ branch, headRef: 'master', message }])
  // The carried round's commit is the merge GitHub made: its first parent is the reviewed head.
  const rounds = h.executions.rounds(executionId, 'trailer-a')
  expect(rounds).toHaveLength(2)
  const carried = rounds[1]!.commitSha
  expect(git(['rev-parse', `${carried}^1`], matrix.origin).trim()).toBe(reviewed)
  expect(git(['log', '-1', '--format=%B', carried], matrix.origin).trim()).toBe(message)
  expect(git(['log', '-1', '--format=%(trailers:key=Model-Vendor,valueonly)', carried], matrix.origin).trim()).toBe('none')
})
