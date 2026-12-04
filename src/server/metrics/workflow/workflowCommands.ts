// The human's workflow commands over the chat connection
// (process-workflow-observability D3, D5, D6): an advice decision, an
// intervention link, the team's schedule and retention, and experiment
// commands. Each runs as the human for the team its `teamPath` resolved to,
// by command key, through the workflow services; the services' commit hook
// republishes the Metrics snapshot. Nothing here dispatches work, edits a
// file, or touches a chat (I1).
import type { WorkflowClientMessage, WorkflowCommandKind } from '../../../shared/metricsMessages'
import type { ClientMessage } from '../../../shared/types'
import type { ProcessWorkflow } from './processWorkflow'

export type WorkflowCommands = Pick<ProcessWorkflow, 'decisions' | 'settings' | 'experiments'>

/** The four human workflow command types the chat connection routes to `MetricsConnections.handleWorkflow` (I4). */
export const WORKFLOW_MESSAGE_TYPES: ReadonlySet<string> = new Set<WorkflowClientMessage['type']>([
  'process-advice-decide', 'process-intervention-link', 'process-workflow-settings', 'process-experiment',
])

export function isWorkflowCommand(message: ClientMessage): message is WorkflowClientMessage {
  return WORKFLOW_MESSAGE_TYPES.has(message.type)
}

export function workflowCommandKind(message: WorkflowClientMessage): WorkflowCommandKind {
  switch (message.type) {
    case 'process-advice-decide': return 'advice-decide'
    case 'process-intervention-link': return 'intervention-link'
    case 'process-workflow-settings': return 'workflow-settings'
    case 'process-experiment': return 'experiment'
  }
}

/** Runs one command for `teamId`; returns whether its key replayed a stored outcome. Throws a refusal. */
export function runWorkflowCommand(workflow: WorkflowCommands, teamId: string, message: WorkflowClientMessage): boolean {
  switch (message.type) {
    case 'process-advice-decide':
      return workflow.decisions.decide(teamId, {
        recommendationId: message.recommendationId, assessmentVersion: message.assessmentVersion,
        decision: message.decision, reason: message.reason ?? null, commandId: message.commandId,
      }).replay
    case 'process-intervention-link':
      return workflow.decisions.link(teamId, {
        recommendationId: message.recommendationId, decisionId: message.decisionId ?? null, targetKind: message.targetKind,
        targetId: message.targetId, note: message.note ?? null, commandId: message.commandId,
      }).replay
    case 'process-workflow-settings': {
      const result = workflow.settings.update(teamId, {
        timeZone: message.timeZone, localTime: message.localTime, cadence: message.cadence,
        usageRetentionDays: message.usageRetentionDays, detailRetentionDays: message.detailRetentionDays, commandId: message.commandId,
      })
      return result.replay
    }
    case 'process-experiment': {
      const { type: _type, teamPath: _path, ...command } = message
      return workflow.experiments.command(teamId, command).replay
    }
  }
}
