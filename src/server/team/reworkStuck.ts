// The `rework-stuck` attention source (team-workspace-redesign D5): one item
// per open task the shared predicate raises — a rework stage, rounds at or
// past the team's threshold, no acknowledgement covering the count. Only the
// human makes the call: requiresHuman, owner the human, next action Make the
// call, link the task. Pure over the per-task facts `taskFlow` gathers.
import { attentionItemId, type AttentionItem, type TeamTaskStage } from '../../shared/teamWorkspace'
import { reworkStuckRaised } from '../../shared/flowStrip'

export interface ReworkStuckFact {
  taskId: string
  title: string
  open: boolean
  stage: TeamTaskStage | null
  rounds: number
  threshold: number
  ackedRounds: number | null
}

export function reworkStuckRaisedFor(fact: ReworkStuckFact): boolean {
  return fact.open && reworkStuckRaised(fact)
}

export function reworkStuckItems(facts: readonly ReworkStuckFact[]): AttentionItem[] {
  return facts.filter(reworkStuckRaisedFor).map(fact => ({
    id: attentionItemId('rework-stuck', fact.taskId),
    kind: 'rework-stuck',
    cause: `Sent back ${fact.rounds} times (alert at ${fact.threshold}): ${fact.title}`,
    owner: { kind: 'human' as const, id: null, label: 'You' },
    impact: { taskId: fact.taskId, taskTitle: fact.title },
    nextAction: 'Make the call',
    link: { kind: 'task' as const, id: fact.taskId },
    requiresHuman: true,
  }))
}
