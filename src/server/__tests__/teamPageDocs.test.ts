// @reads: docs/architecture/*.md, AGENTS.md
// The Team page docs (team-workspace-redesign 4.7, DC1): the architecture
// reference's Team page bullet names the Team mode shell and its areas, and
// no doc describes the retired attention bands or the eight-tab strip as the
// current layout (mentions of them as former are allowed).
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dir, '../../..')
const docsDir = path.join(root, 'docs/architecture')
const docs = fs.readdirSync(docsDir).filter(name => name.endsWith('.md'))
  .map(name => ({ name: `docs/architecture/${name}`, text: fs.readFileSync(path.join(docsDir, name), 'utf8') }))

test('DC1: the Team page bullet names the shell and its areas', () => {
  // A bullet with its indented sub-bullets, as one block.
  const bullets = docs.flatMap(doc => doc.text.split(/\n(?=- )/).filter(block => block.startsWith('- Team page')))
  const shell = bullets.find(line => line.startsWith('- Team page shell'))
  expect(shell).toBeDefined()
  for (const name of ['TeamShell', 'TopBar', '**Sessions | Team**', 'TeamRail']) expect(shell).toContain(name)
  const host = bullets.find(line => line.startsWith('- Team page and side slot'))!
  for (const area of ['Today', 'Plans', 'Tasks', 'Conversations', 'Strategy', 'Agents', 'Insights', 'Outbound audit']) expect(host).toContain(area)
})

test('DC1: no doc names the bands or the eight-tab strip as current', () => {
  const current = /collapsible bands? (?:\([^)]*\) )?sits? above|above the Team page's tab strip on every tab|mount only as tabs of the Team page|the \*\*Messages\*\* tab of the Team page/
  for (const doc of [...docs, { name: 'AGENTS.md', text: fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8') }]) {
    const hits = doc.text.split('\n').filter(line => current.test(line))
    expect({ doc: doc.name, hits }).toEqual({ doc: doc.name, hits: [] })
  }
})
