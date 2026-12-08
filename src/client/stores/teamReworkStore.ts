// The rework alert's client side (team-workspace-redesign D5, RC8): the
// threshold save and the Let it continue acknowledgements, per team. The
// store sends both commands itself over the connection it is given, so every
// control (the strip's Flag at N+, Agents, Today's stuck item) uses one path;
// the matching `-result` frames settle them. An acknowledgement keeps its
// command id while its payload is unchanged, so a resend after a lost answer
// replays rather than duplicates; the authoritative snapshot a reconnect
// brings releases what was still pending for that team.
import { create } from 'zustand'
import type { SendClientMessage, ServerMessage } from '@shared/types'
import { newClientId } from '../utils/clientId'

type ThresholdResult = Extract<ServerMessage, { type: 'team-workspace-rework-threshold-result' }>
type AckResult = Extract<ServerMessage, { type: 'team-workspace-rework-ack-result' }>

export interface ReworkSave { pending: boolean; error: string | null }
export interface ReworkAck { commandId: string; taskId: string; rounds: number; note: string; pending: boolean; error: string | null; done: boolean }

interface ReworkState {
  thresholds: Record<string, ReworkSave>
  /** Per team, per task: the newest acknowledgement command. */
  acks: Record<string, Record<string, ReworkAck>>
  setThreshold: (send: SendClientMessage, teamKey: string, rounds: number) => void
  acknowledge: (send: SendClientMessage, teamKey: string, taskId: string, rounds: number, note?: string) => void
  applyThresholdResult: (message: ThresholdResult) => void
  applyAckResult: (message: AckResult) => void
  /** Release waits whose answer can no longer arrive: one team's on its fresh snapshot, every team's when absent. */
  dropPending: (teamKey?: string) => void
}

export const useTeamReworkStore = create<ReworkState>((set, get) => ({
  thresholds: {},
  acks: {},
  setThreshold: (send, teamKey, rounds) => {
    set(state => ({ thresholds: { ...state.thresholds, [teamKey]: { pending: true, error: null } } }))
    send({ type: 'team-workspace-rework-threshold-set', teamPath: teamKey, rounds })
  },
  acknowledge: (send, teamKey, taskId, rounds, note = '') => {
    const previous = get().acks[teamKey]?.[taskId]
    const same = previous && !previous.done && previous.rounds === rounds && previous.note === note.trim()
    const commandId = same ? previous.commandId : newClientId()
    const ack: ReworkAck = { commandId, taskId, rounds, note: note.trim(), pending: true, error: null, done: false }
    set(state => ({ acks: { ...state.acks, [teamKey]: { ...state.acks[teamKey], [taskId]: ack } } }))
    send({ type: 'team-workspace-rework-ack', teamPath: teamKey, commandId, taskId, rounds, ...(ack.note ? { note: ack.note } : {}) })
  },
  applyThresholdResult: message => set(state => ({
    thresholds: { ...state.thresholds, [message.teamPath]: { pending: false, error: message.ok ? null : message.error } },
  })),
  applyAckResult: message => set(state => {
    const team = state.acks[message.teamPath] ?? {}
    const entry = Object.values(team).find(ack => ack.commandId === message.commandId)
    if (!entry) return state
    const next: ReworkAck = { ...entry, pending: false, error: message.ok ? null : message.error, done: message.ok }
    return { acks: { ...state.acks, [message.teamPath]: { ...team, [entry.taskId]: next } } }
  }),
  dropPending: teamKey => set(state => {
    const mine = (key: string) => teamKey === undefined || key === teamKey
    return {
      thresholds: Object.fromEntries(Object.entries(state.thresholds).map(([key, save]) => [key, mine(key) ? { ...save, pending: false } : save])),
      acks: Object.fromEntries(Object.entries(state.acks).map(([key, team]) => [key, mine(key)
        ? Object.fromEntries(Object.entries(team).map(([taskId, ack]) => [taskId, { ...ack, pending: false }])) : team])),
    }
  }),
}))
