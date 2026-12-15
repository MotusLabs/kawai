// The owner's Assess alignment form (plan-lead-delegation D2, the owner-form
// clause of row 3.1), on the whole Plans view: each condition takes its own
// Product or Delivery domain, product the default; the `team-plan-assess`
// command carries each selected domain on its own condition with the text
// and gate as typed; a chosen domain stays with the condition it was chosen
// for, by text and gate, so another condition on that line reads product, and
// so does a line that has a twin once the list is edited; the guards, the
// disabled state and the command-id handling are unchanged, for values with
// and without conditions; and the Validation section shows a stored
// assessment's domains, a condition stored without one reading as product.
import { afterEach, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ClientMessage } from '@shared/types'
import type { PlanRevision } from '@shared/plans'
import { normalizePlanContent } from '@shared/plans'
import type { AlignmentAssessment, AlignmentCondition, AssessmentRow, ConditionGate, PlanRevisionValidation } from '@shared/planValidation'
import TeamPlansView from '../components/team/TeamPlansView'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { planDetail, planSummary } from './planViewFixtures'

afterEach(() => { useTeamPlanStore.setState({ views: {} }) })

const pin = { strategyId: 's1', revision: 3, hash: 'abcdef0123456789' }
const revision = (number: number): PlanRevision => ({
  revision: number, status: 'approved', content: normalizePlanContent({ goal: 'Ship', changes: [{ change: 'api', group: 'middle-devs' }] }),
  contentHash: `hash-${number}`, pin, author: { kind: 'agent', sessionId: 'lead' }, createdAt: '2026-10-14T00:00:00.000Z',
})

const entry = (extra: Partial<PlanRevisionValidation> = {}): PlanRevisionValidation =>
  ({ revision: 1, standing: { state: 'not-validated' }, report: null, assessments: [], decisions: [], ...extra })

/** A stored report, so the section renders its alignment list; no findings, so nothing else claims a control. */
const report = (extra: Partial<NonNullable<PlanRevisionValidation['report']>> = {}): NonNullable<PlanRevisionValidation['report']> => ({
  id: 'pvr-1', planId: 'p1', revision: 1, seq: 1, inputHash: 'h', inputs: {
    checksVersion: 1, plan: { planId: 'p1', revision: 1, contentHash: 'hash-1' }, impactStateKey: 'impact',
    adapter: { tool: 'openspec', version: '1.14.2', capabilities: [] }, changes: [],
    catalog: { groups: {}, profiles: 'p' }, claims: { branch: [], changes: {} }, records: { assessments: [], decisions: [] },
  },
  findings: [], relations: [], evidence: { changes: {}, branch: null, capacity: [] },
  readiness: { ready: false, errors: [], unansweredQuestions: [], unacceptedWarnings: [], alignment: { state: 'unassessed', reason: null, effective: null }, carriedConditions: [] },
  ready: false, requestedBy: { kind: 'human', sessionId: null }, createdAt: '2026-10-14T00:00:00.000Z', dryRun: false,
  ...extra,
})

/** An alignment assessment row as the server stores an owner's assess: the sent alignment whole, authored by the human. */
const storedAlignment = (id: string, alignment: AlignmentAssessment): AssessmentRow =>
  ({ id, revision: 1, kind: 'alignment', author: { kind: 'human', sessionId: null }, createdAt: '2026-10-14T00:00:00.000Z', payload: alignment })

const textOf = (node: TestRenderer.ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('')
type Assess = Extract<ClientMessage, { type: 'team-plan-assess' }>
const SLOT = 'assess:p1:1'

/** The whole Plans view on approved, pinned revision 1 with `validation` pushed; `assess()` is every assess command it sent. */
function mount(validation: PlanRevisionValidation[] = [entry()]) {
  useTeamPlanStore.getState().open('/repo', 'p1')
  const detail = planDetail(planSummary('p1', { state: 'ready', currentApprovedRevision: 1 }), { revisions: [revision(1)] })
  act(() => {
    useTeamPlanStore.getState().applySnapshot({ type: 'team-plans-snapshot', teamPath: '/repo', teamId: 't', plans: [detail.plan] })
    useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail, validation })
  })
  const sent: ClientMessage[] = []
  let connected = true
  let renderer!: TestRenderer.ReactTestRenderer
  const element = () => <TeamPlansView teamPath="/repo" view={useTeamPlanStore.getState().views['/repo']!}
    sendMessage={message => { sent.push(message) }} connected={connected} connectionEpoch={0} sessions={[]} onCaptureStrategy={() => {}} />
  act(() => {
    renderer = TestRenderer.create(element(), { createNodeMock: () => ({ focus: () => {} }) })
  })
  const byId = (testId: string) => renderer.root.findByProps({ 'data-testid': testId })
  const has = (testId: string) => renderer.root.findAllByProps({ 'data-testid': testId }).length > 0
  const rerender = (next: Partial<{ connected: boolean }> = {}) => {
    if (next.connected !== undefined) connected = next.connected
    act(() => { renderer.update(element()) })
  }
  /** The server pushes a newer validation section for the same plan. */
  const apply = (next: PlanRevisionValidation[]) => {
    act(() => { useTeamPlanStore.getState().applyDetail({ type: 'team-plan-detail', teamPath: '/repo', teamId: 't', detail, validation: next }) })
    rerender()
  }
  /** The server's answer to the newest assess command. */
  const answer = (result: { error?: string; assessmentId?: string }) => {
    const requestId = (sent.filter(message => message.type === 'team-plan-assess').at(-1) as { requestId: string }).requestId
    act(() => {
      useTeamPlanStore.getState().applyResult({ type: 'team-plan-result', teamPath: '/repo', requestId, ...result,
        ...(result.assessmentId === undefined ? {} : { assessment: { ids: { alignment: result.assessmentId, questions: [], findings: [] }, replayed: false } }) })
    })
    rerender()
  }
  const assess = () => sent.filter((message): message is Assess => message.type === 'team-plan-assess')
  return { renderer, sent, assess, byId, has, rerender, apply, answer }
}
type View = ReturnType<typeof mount>

const type = (view: View, testId: string, value: string) => act(() => { view.byId(testId).props.onChange({ target: { value } }) })
const choose = (view: View, index: number, domain: 'product' | 'delivery') => type(view, `plan-assess-1-domain-${index}`, domain)
const save = (view: View) => act(() => { view.byId('plan-assess-1-confirm').props.onClick() })
const confirmOff = (view: View) => view.byId('plan-assess-1-confirm').props.disabled === true
/** The form open on `aligned-with-conditions`, the value that takes conditions. */
function openConditionsForm(view: View) {
  act(() => { view.byId('plan-assess-1').props.onClick() })
  type(view, 'plan-assess-1-value', 'aligned-with-conditions')
}
/** The domain each line's select shows. */
const shownDomains = (view: View) => view.byId('plan-assess-1-domains').findAllByType('select').map(select => select.props.value)

// @covers: plan-alignment › Each assessment carries what its value needs › Condition domain recorded
test('the form sends a delivery and a product condition in one assessment, each with its text and gate as typed and the command id armed at open', () => {
  const view = mount()
  openConditionsForm(view)
  const armed = useTeamPlanStore.getState().views['/repo']!.commands[SLOT]!.commandId
  // Each line's select offers both domains and reads Product before anything is chosen.
  type(view, 'plan-assess-1-conditions', '  The smoke run passes on the landed tree @ start \n\nThe rollout plan names the target users\nDocs are updated @ acceptance  ')
  expect(view.byId('plan-assess-1-domains').findAllByType('select').map(select => select.findAllByType('option').map(option => option.props.value)))
    .toEqual([['product', 'delivery'], ['product', 'delivery'], ['product', 'delivery']])
  expect(shownDomains(view)).toEqual(['product', 'product', 'product'])
  choose(view, 0, 'delivery')
  type(view, 'plan-assess-1-rationale', '  The rollout stays within the early cohort  ')
  save(view)
  expect(view.assess()).toEqual([{
    type: 'team-plan-assess', teamPath: '/repo', requestId: expect.any(String), planId: 'p1', revision: 1, commandId: armed,
    alignment: {
      assessment: 'aligned-with-conditions', outcomes: [], conflicts: [], experiment: null, rationale: 'The rollout stays within the early cohort',
      conditions: [
        { text: 'The smoke run passes on the landed tree', gate: 'start', domain: 'delivery' },
        { text: 'The rollout plan names the target users', gate: 'ready', domain: 'product' },
        { text: 'Docs are updated', gate: 'acceptance', domain: 'product' },
      ],
    },
  }])
})

test('each condition takes its own domain: every choice over three lines is sent on its own condition, in line order', () => {
  const lines = ['One @ ready', 'Two @ start', 'Three @ acceptance']
  for (let mask = 0; mask < 8; mask++) {
    const chosen = [0, 1, 2].map(index => ((mask >> index) & 1) === 1 ? 'delivery' : 'product')
    const view = mount()
    openConditionsForm(view)
    type(view, 'plan-assess-1-conditions', lines.join('\n'))
    // Every line is first set to the other domain, in no line order, so a line that ends as Product is a choice too, not the untouched default.
    const other = (index: number) => chosen[index] === 'delivery' ? 'product' : 'delivery'
    for (const index of [2, 0, 1]) choose(view, index, other(index))
    expect(shownDomains(view)).toEqual([0, 1, 2].map(other))
    for (const index of [0, 1, 2]) choose(view, index, chosen[index])
    type(view, 'plan-assess-1-rationale', 'r')
    save(view)
    expect(view.assess().at(-1)!.alignment.conditions).toEqual([
      { text: 'One', gate: 'ready', domain: chosen[0] },
      { text: 'Two', gate: 'start', domain: chosen[1] },
      { text: 'Three', gate: 'acceptance', domain: chosen[2] },
    ])
    act(() => { view.renderer.unmount() })
  }
})

test('a choice stays with its own line: lines added or removed never move a domain onto another text, an edited line reads as product again, and two identical lines choose independently', () => {
  const view = mount()
  openConditionsForm(view)
  type(view, 'plan-assess-1-conditions', 'Alpha @ start\nBeta @ ready\nGamma @ acceptance')
  choose(view, 1, 'delivery')
  // A line appended after keeps Beta's choice on Beta.
  type(view, 'plan-assess-1-conditions', 'Alpha @ start\nBeta @ ready\nGamma @ acceptance\nDelta')
  expect(shownDomains(view)).toEqual(['product', 'delivery', 'product', 'product'])
  // The line before Beta goes: no remaining line reads delivery. Beta returns to the default rather than handing its choice to Gamma or Delta.
  type(view, 'plan-assess-1-conditions', 'Beta @ ready\nGamma @ acceptance\nDelta')
  expect(shownDomains(view)).toEqual(['product', 'product', 'product'])
  // Restored, Beta holds its choice again, and still does once the lines after it go.
  type(view, 'plan-assess-1-conditions', 'Alpha @ start\nBeta @ ready\nGamma @ acceptance\nDelta')
  expect(shownDomains(view)).toEqual(['product', 'delivery', 'product', 'product'])
  type(view, 'plan-assess-1-conditions', 'Alpha @ start\nBeta @ ready')
  expect(shownDomains(view)).toEqual(['product', 'delivery'])
  // An edited text is another condition: product. The text put back reads as it did.
  type(view, 'plan-assess-1-conditions', 'Alpha @ start\nBeta revised @ ready')
  expect(shownDomains(view)).toEqual(['product', 'product'])
  type(view, 'plan-assess-1-conditions', 'Alpha @ start\nBeta @ ready')
  expect(shownDomains(view)).toEqual(['product', 'delivery'])
  // Lines reordered: Beta's text now sits at another line, so it reads as product like the rest.
  type(view, 'plan-assess-1-conditions', 'Beta @ ready\nAlpha @ start\nBeta @ acceptance')
  expect(shownDomains(view)).toEqual(['product', 'product', 'product'])
  // Two identical lines choose independently. What an edit then does to them, and to a gate, is the next tests'.
  type(view, 'plan-assess-1-conditions', 'Same @ ready\nSame @ ready')
  choose(view, 0, 'delivery')
  expect(shownDomains(view)).toEqual(['delivery', 'product'])
})

/** The form saved with a one-word rationale: the conditions of the assess command it sent. */
const saved = (view: View) => {
  type(view, 'plan-assess-1-rationale', 'r')
  save(view)
  return view.assess().at(-1)!.alignment.conditions
}
/** The list retyped as `text`, then saved. */
const savedAfter = (view: View, text: string) => { type(view, 'plan-assess-1-conditions', text); return saved(view) }

// @covers: plan-alignment › Each assessment carries what its value needs › Condition domain recorded
test('one text at two gates is two conditions: across list edits each line sends only the domain chosen for its own text and gate', () => {
  const view = mount()
  openConditionsForm(view)
  const both = 'Sign-off @ start\nSign-off @ acceptance'
  const start: AlignmentCondition = { text: 'Sign-off', gate: 'start', domain: 'delivery' }
  const acceptance: AlignmentCondition = { text: 'Sign-off', gate: 'acceptance', domain: 'product' }
  type(view, 'plan-assess-1-conditions', both)
  choose(view, 0, 'delivery')
  // The chosen line goes: the line left is the acceptance condition, and it never had a domain.
  expect(savedAfter(view, 'Sign-off @ acceptance')).toEqual([acceptance])
  // Back in place, the start condition reads as it did. Reordered, it sits on the other line, where nothing was chosen for it.
  expect(savedAfter(view, both)).toEqual([start, acceptance])
  expect(savedAfter(view, 'Sign-off @ acceptance\nSign-off @ start')).toEqual([acceptance, { ...start, domain: 'product' }])
  // Put back, it reads as it did. With its gate retyped in place it is another condition, one that was never given a domain.
  expect(savedAfter(view, both)).toEqual([start, acceptance])
  expect(savedAfter(view, 'Sign-off @ acceptance\nSign-off @ acceptance')).toEqual([acceptance, acceptance])
  // Put back once more.
  expect(savedAfter(view, both)).toEqual([start, acceptance])
  // The other line retyped to the chosen gate leaves two lines of one condition: neither can be told from the
  // other, so both read product, and keep doing so once the list is put back.
  expect(savedAfter(view, 'Sign-off @ start\nSign-off @ start')).toEqual([{ ...start, domain: 'product' }, { ...start, domain: 'product' }])
  expect(savedAfter(view, both)).toEqual([{ ...start, domain: 'product' }, acceptance])
})

test('a choice on a line that has a twin lasts until the list is edited: no twin reads delivery again until the owner chooses for it', () => {
  const view = mount()
  openConditionsForm(view)
  const audit: AlignmentCondition = { text: 'Audit', gate: 'start', domain: 'product' }
  const docs: AlignmentCondition = { text: 'Docs', gate: 'ready', domain: 'product' }
  const ping: AlignmentCondition = { text: 'Ping', gate: 'ready', domain: 'product' }
  type(view, 'plan-assess-1-conditions', 'Audit @ start\nAudit @ start')
  choose(view, 0, 'delivery')
  // While the list stands, each twin holds its own choice.
  expect(saved(view)).toEqual([{ ...audit, domain: 'delivery' }, audit])
  // An edit, one that only appends a line included, leaves neither twin to be told from the other.
  expect(savedAfter(view, 'Audit @ start\nAudit @ start\nDocs')).toEqual([audit, audit, docs])
  choose(view, 1, 'delivery')
  expect(saved(view)).toEqual([audit, { ...audit, domain: 'delivery' }, docs])
  // Both twins chosen, then the second goes: the survivor may be either, so it reads product.
  choose(view, 0, 'delivery')
  expect(savedAfter(view, 'Audit @ start\nDocs')).toEqual([audit, docs])
  // Chosen again, now the only line of its text and gate, it keeps its choice when a line is appended.
  choose(view, 0, 'delivery')
  expect(savedAfter(view, 'Audit @ start\nDocs\nPing')).toEqual([{ ...audit, domain: 'delivery' }, docs, ping])
  // A twin appearing beside a chosen line drops that choice too, so the survivor of the two never inherits it.
  expect(savedAfter(view, 'Ping')).toEqual([ping])
  choose(view, 0, 'delivery')
  expect(savedAfter(view, 'Ping\nPing')).toEqual([ping, ping])
  expect(savedAfter(view, 'Ping')).toEqual([ping])
})

test('a condition is the text and gate it is sent with: a gate word retyped to send the same condition keeps its choice, and a line with no gate word or an unknown one twins it', () => {
  const view = mount()
  openConditionsForm(view)
  const signOff: AlignmentCondition = { text: 'Sign-off', gate: 'ready', domain: 'delivery' }
  const unchosen: AlignmentCondition = { ...signOff, domain: 'product' }
  // Typed without a gate and chosen: typed with the word `ready`, it is still the condition chosen.
  type(view, 'plan-assess-1-conditions', 'Sign-off')
  choose(view, 0, 'delivery')
  expect(savedAfter(view, 'Sign-off @ ready')).toEqual([signOff])
  // A line added that sends the same condition is a twin, gate word or none, and an edit drops the choice.
  expect(savedAfter(view, 'Sign-off @ ready\nSign-off')).toEqual([unchosen, unchosen])
  choose(view, 0, 'delivery')
  expect(savedAfter(view, 'Sign-off\nSign-off @ someday')).toEqual([unchosen, unchosen])
  expect(savedAfter(view, 'Sign-off')).toEqual([unchosen])
  // With every line gone there is nothing to choose for; typed back on its line, the condition holds the new choice.
  choose(view, 0, 'delivery')
  type(view, 'plan-assess-1-conditions', '')
  expect(view.has('plan-assess-1-domains')).toBe(false)
  expect(savedAfter(view, 'Sign-off')).toEqual([signOff])
})

/** Each line's condition as the form labels it: the text and gate it sends with. */
type Labelled = { text: string; gate: ConditionGate }
const labelled = (view: View): Labelled[] => view.byId('plan-assess-1-domains').findAllByType('label').map(label => {
  const match = /^Condition \d+ \((\w+)\): (.*)$/.exec(textOf(label.findByType('span')))!
  return { gate: match[1] as ConditionGate, text: match[2]! }
})
const sameCondition = (a: Labelled, b: Labelled) => a.text === b.text && a.gate === b.gate
const gates = ['ready', 'start', 'acceptance']
const retyped = (line: string, gate: string) => line.replace(/@ \w+$/, `@ ${gate}`)

// @covers: plan-alignment › Each assessment carries what its value needs › Condition domain recorded
test('a domain goes only where it was chosen: for every line chosen and every list edit, delivery stays on the chosen line only while it still holds the chosen text and gate, and never once that condition had a twin', () => {
  // Two lines of one condition and two others; every line has its text on another line at another gate.
  const lines = ['Same @ ready', 'Other @ start', 'Same @ ready', 'Other @ acceptance']
  const edits: [string, (list: string[], chosen: number, before: Labelled[]) => string[]][] = [
    ['nothing', list => list],
    ['the chosen line goes', (list, chosen) => list.filter((_, at) => at !== chosen)],
    ['the twin of the chosen line goes', (list, chosen, before) => {
      const twin = before.findIndex((condition, at) => at !== chosen && sameCondition(condition, before[chosen]!))
      return twin < 0 ? list : list.filter((_, at) => at !== twin)
    }],
    ['the first line goes', list => list.slice(1)],
    ['the last line goes', list => list.slice(0, -1)],
    ['the lines are reversed', list => [...list].reverse()],
    ['the first two lines swap', list => [list[1]!, list[0]!, ...list.slice(2)]],
    ['the chosen gate is retyped', (list, chosen, before) =>
      list.map((line, at) => at === chosen ? retyped(line, gates[(gates.indexOf(before[chosen]!.gate) + 1) % gates.length]!) : line)],
    ['another line of that text takes the chosen gate', (list, chosen, before) => {
      const twin = before.findIndex((condition, at) => at !== chosen && condition.text === before[chosen]!.text)
      return list.map((line, at) => at === twin ? retyped(line, before[chosen]!.gate) : line)
    }],
    ['a line is appended', list => [...list, 'Added @ ready']],
    ['the chosen line is repeated below it', (list, chosen) => [...list.slice(0, chosen + 1), list[chosen]!, ...list.slice(chosen + 1)]],
  ]
  for (const chosen of lines.keys()) for (const [name, edit] of edits) {
    const view = mount()
    openConditionsForm(view)
    type(view, 'plan-assess-1-conditions', lines.join('\n'))
    choose(view, chosen, 'delivery')
    const before = labelled(view)
    if (name !== 'nothing') type(view, 'plan-assess-1-conditions', edit(lines, chosen, before).join('\n'))
    // The rule apart from the form: after an edit, delivery stays on the chosen line only while it still holds the
    // chosen text and gate, and leaves once that condition had a twin on either side of the edit.
    const chosenCondition = before[chosen]!
    const copies = (list: Labelled[]) => list.filter(condition => sameCondition(condition, chosenCondition)).length
    const after = labelled(view)
    const twinned = name !== 'nothing' && (copies(before) > 1 || copies(after) > 1)
    expect(saved(view), `line ${chosen + 1} chosen, ${name}`).toEqual(after.map((condition, at) =>
      ({ ...condition, domain: !twinned && at === chosen && sameCondition(condition, chosenCondition) ? 'delivery' : 'product' })))
    act(() => { view.renderer.unmount() })
  }
})

test('every gate stays available on a line with a domain: a line without a gate reads ready, start and acceptance are kept, and an unknown gate word reads ready', () => {
  const view = mount()
  openConditionsForm(view)
  type(view, 'plan-assess-1-conditions', 'One\nTwo @ start\nThree @ acceptance\nFour @ someday\nFive @ @ start')
  choose(view, 1, 'delivery')
  choose(view, 2, 'delivery')
  // Each line's row names its gate and the text that is sent.
  expect(view.byId('plan-assess-1-domains').findAllByType('label').map(label => textOf(label.findByType('span')))).toEqual([
    'Condition 1 (ready): One', 'Condition 2 (start): Two', 'Condition 3 (acceptance): Three', 'Condition 4 (ready): Four', 'Condition 5 (start): Five @',
  ])
  type(view, 'plan-assess-1-rationale', 'r')
  save(view)
  expect(view.assess().at(-1)!.alignment.conditions).toEqual([
    { text: 'One', gate: 'ready', domain: 'product' },
    { text: 'Two', gate: 'start', domain: 'delivery' },
    { text: 'Three', gate: 'acceptance', domain: 'delivery' },
    { text: 'Four', gate: 'ready', domain: 'product' },
    { text: 'Five @', gate: 'start', domain: 'product' },
  ])
})

test('the guards are unchanged: Confirm waits for the rationale, for a condition line once the value takes conditions, and for both experiment fields on exploratory', () => {
  const view = mount()
  act(() => { view.byId('plan-assess-1').props.onClick() })
  // `aligned` has no conditions field and no domain rows; only the rationale is required.
  type(view, 'plan-assess-1-rationale', '   ')
  expect([view.has('plan-assess-1-conditions'), view.has('plan-assess-1-domains'), confirmOff(view)]).toEqual([false, false, true])
  type(view, 'plan-assess-1-rationale', 'fits')
  expect(confirmOff(view)).toBe(false)
  // `aligned-with-conditions` needs a line: blank lines are none, so there is no domain row and no Confirm.
  type(view, 'plan-assess-1-value', 'aligned-with-conditions')
  type(view, 'plan-assess-1-conditions', ' \n\n')
  expect([view.has('plan-assess-1-conditions'), view.has('plan-assess-1-domains'), confirmOff(view)]).toEqual([true, false, true])
  type(view, 'plan-assess-1-conditions', 'One')
  expect([shownDomains(view), confirmOff(view)]).toEqual([['product'], false])
  // `exploratory` takes no conditions and needs both experiment fields.
  type(view, 'plan-assess-1-value', 'exploratory')
  expect([view.has('plan-assess-1-conditions'), view.has('plan-assess-1-domains'), confirmOff(view)]).toEqual([false, false, true])
  const experimentField = () => view.byId('plan-assess-1-dialog').findAllByProps({ value: '' })[0]!
  act(() => { experimentField().props.onChange({ target: { value: 'a probe' } }) })
  expect(confirmOff(view)).toBe(true)
  act(() => { experimentField().props.onChange({ target: { value: 'the pilot team' } }) })
  expect(confirmOff(view)).toBe(false)
  expect(view.assess()).toEqual([])
})

test('a value without conditions sends none and offers no domain: aligned with its rationale, then exploratory with its experiment', () => {
  const view = mount()
  act(() => { view.byId('plan-assess-1').props.onClick() })
  type(view, 'plan-assess-1-rationale', 'fits the pinned strategy')
  save(view)
  view.answer({ assessmentId: 'pas-1' })
  // The success retires the command and closes the form.
  expect([view.has('plan-assess-1-dialog'), view.has('plan-assess-1')]).toEqual([false, true])
  act(() => { view.byId('plan-assess-1').props.onClick() })
  type(view, 'plan-assess-1-value', 'exploratory')
  type(view, 'plan-assess-1-rationale', 'unknown until probed')
  const experimentField = () => view.byId('plan-assess-1-dialog').findAllByProps({ value: '' })[0]!
  act(() => { experimentField().props.onChange({ target: { value: 'a probe' } }) })
  act(() => { experimentField().props.onChange({ target: { value: 'the pilot team' } }) })
  save(view)
  expect(view.assess().map(message => message.alignment)).toEqual([
    { assessment: 'aligned', outcomes: [], conditions: [], experiment: null, conflicts: [], rationale: 'fits the pinned strategy' },
    { assessment: 'exploratory', outcomes: [], conditions: [], experiment: { criteria: 'a probe', scope: 'the pilot team' }, conflicts: [], rationale: 'unknown until probed' },
  ])
  // The second form is a new command.
  expect(new Set(view.assess().map(message => message.commandId)).size).toBe(2)
})

test('the command id is the one armed when the form opened and a resend keeps it, while a changed domain re-mints it', () => {
  const view = mount()
  openConditionsForm(view)
  const armed = useTeamPlanStore.getState().views['/repo']!.commands[SLOT]!.commandId
  type(view, 'plan-assess-1-conditions', 'One @ start\nTwo')
  choose(view, 0, 'delivery')
  type(view, 'plan-assess-1-rationale', 'r')
  save(view)
  const first: AlignmentCondition[] = [{ text: 'One', gate: 'start', domain: 'delivery' }, { text: 'Two', gate: 'ready', domain: 'product' }]
  // The answer is lost: the view reconnects with nothing pending, and the same assessment is saved again.
  const reconnect = () => {
    act(() => { useTeamPlanStore.getState().reconnected('/repo') })
    view.rerender()
  }
  reconnect()
  expect(confirmOff(view)).toBe(false)
  save(view)
  // A changed domain is a changed payload: a new command id carrying the new domains.
  choose(view, 1, 'delivery')
  reconnect()
  save(view)
  const reminted = view.assess().at(-1)!.commandId
  expect(reminted).not.toBe(armed)
  expect(view.assess().map(message => [message.commandId, message.alignment.conditions])).toEqual([
    [armed, first], [armed, first],
    [reminted, [{ text: 'One', gate: 'start', domain: 'delivery' }, { text: 'Two', gate: 'ready', domain: 'delivery' }]],
  ])
})

test('a refusal keeps the form open with Confirm off and the chosen domains shown, until it is reopened under a new command id', () => {
  const view = mount()
  openConditionsForm(view)
  type(view, 'plan-assess-1-conditions', 'One @ start\nTwo @ acceptance')
  choose(view, 0, 'delivery')
  type(view, 'plan-assess-1-rationale', 'r')
  save(view)
  const refused = view.assess().at(-1)!.commandId
  view.answer({ error: 'no approved strategy: alignment is unassessed' })
  expect([view.has('plan-assess-1-dialog'), textOf(view.byId('plan-assess-1-refused')), confirmOff(view)]).toEqual([
    true, 'Refused. Close and reopen this dialog to try again against the current state.', true,
  ])
  expect(shownDomains(view)).toEqual(['delivery', 'product'])
  const cancel = view.byId('plan-assess-1-dialog').findAllByType('button').find(button => textOf(button) === 'Cancel')!
  act(() => { cancel.props.onClick() })
  expect(view.has('plan-assess-1-dialog')).toBe(false)
  act(() => { view.byId('plan-assess-1').props.onClick() })
  // What was typed is still there, Confirm is back, and the reopened form arms a new command.
  expect([shownDomains(view), confirmOff(view)]).toEqual([['delivery', 'product'], false])
  save(view)
  const reopened = view.assess().at(-1)!
  expect([reopened.commandId !== refused, reopened.alignment.conditions]).toEqual([
    true, [{ text: 'One', gate: 'start', domain: 'delivery' }, { text: 'Two', gate: 'acceptance', domain: 'product' }],
  ])
})

test('every form control disables while disconnected, and Confirm also while a request of the view is pending', () => {
  const view = mount()
  openConditionsForm(view)
  type(view, 'plan-assess-1-conditions', 'One\nTwo @ start')
  type(view, 'plan-assess-1-rationale', 'r')
  const states = () => [
    ...['plan-assess-1-value', 'plan-assess-1-conditions', 'plan-assess-1-domain-0', 'plan-assess-1-domain-1', 'plan-assess-1-rationale']
      .map(id => view.byId(id).props.disabled === true),
    confirmOff(view),
  ]
  expect(states()).toEqual([false, false, false, false, false, false])
  view.rerender({ connected: false })
  expect(states()).toEqual([true, true, true, true, true, true])
  view.rerender({ connected: true })
  expect(states()).toEqual([false, false, false, false, false, false])
  // A pending request (here a Validate) leaves the inputs usable and holds Confirm.
  act(() => { useTeamPlanStore.getState().begin('/repo', 'req-validate', 'validate') })
  view.rerender()
  expect(states()).toEqual([false, false, false, false, false, true])
})

// @covers: plan-alignment › Each assessment carries what its value needs › Condition domain recorded
test('a saved assessment shows each condition\'s domain in both condition lists, and a condition stored with no domain reads as product', () => {
  const view = mount()
  openConditionsForm(view)
  type(view, 'plan-assess-1-conditions', 'The smoke run passes on the landed tree @ start\nDocs are updated @ acceptance\nThe rollout plan names the target users')
  choose(view, 0, 'delivery')
  type(view, 'plan-assess-1-rationale', 'two conditions gate the start')
  save(view)
  const sent = view.assess().at(-1)!
  view.answer({ assessmentId: 'pas-1' })
  expect(view.has('plan-assess-1-dialog')).toBe(false)
  // The server stored the sent alignment whole and pushes the section. With no report only the carried list renders.
  const saved = storedAlignment('pas-1', sent.alignment)
  view.apply([entry({ assessments: [saved] })])
  expect(['plan-validation-1-carried-pas-1-0', 'plan-validation-1-carried-pas-1-1'].map(id => view.byId(`${id}-domain`).props['data-domain'])).toEqual(['delivery', 'product'])
  expect(textOf(view.byId('plan-validation-1-carried-pas-1-0'))).toContain('start condition 1: The smoke run passes on the landed tree [delivery]')
  expect(view.has('plan-validation-1-condition-pas-1-2')).toBe(false)
  // With a report the alignment list renders every condition, the ready one among them.
  view.apply([entry({ assessments: [saved], report: report() })])
  expect([0, 1, 2].map(index => view.byId(`plan-validation-1-condition-pas-1-${index}-domain`).props['data-domain'])).toEqual(['delivery', 'product', 'product'])
  expect(textOf(view.byId('plan-validation-1-condition-pas-1-2'))).toContain('condition 3 (ready): The rollout plan names the target users [product]')
  // An assessment stored before the change, its conditions without a domain: each reads as product in both lists.
  const legacy = storedAlignment('pas-0', { ...sent.alignment, rationale: 'recorded before domains', conditions: [{ text: 'Legacy start', gate: 'start' }, { text: 'Legacy ready', gate: 'ready' }] })
  view.apply([entry({ assessments: [legacy], report: report() })])
  // Only its start condition is carried; the report's list holds both.
  expect(['plan-validation-1-carried-pas-0-0', 'plan-validation-1-condition-pas-0-0', 'plan-validation-1-condition-pas-0-1']
    .map(id => view.byId(`${id}-domain`).props['data-domain'])).toEqual(['product', 'product', 'product'])
  expect(view.has('plan-validation-1-carried-pas-0-1')).toBe(false)
})
