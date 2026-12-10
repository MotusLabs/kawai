// The instruction-history walker of rework-loop-metrics D1: one assignment's
// message events (`team_message_events`, `seq` order, each dated before the
// read's end) become proved mailbox segments and attempts. Each event proves
// the state its store transition leaves (D1's table). An event is coherent
// with its predecessor when its `seq` is the next one and its `prev_state` is
// the state the predecessor proved; the first is coherent when it is `seq` 1
// and the send. A break ends every proved segment at the last coherent event
// (whose own state is proved for no time). After a break only an event whose
// (kind, `prev_state`) the store can write and that proves a waiting state,
// or a `delivered` event, proves anything again; a park or unpark never
// does. An attempt opens at a `claimed` event, or at a `delivered` one with no
// attempt open, and closes at a requeue, release, retry, terminal event, or
// break. Nothing reads the message's or the assignment's current columns. Pure.

export interface HistoryEvent {
  seq: number
  kind: string
  prevState: string | null
  /** Epoch ms. */
  at: number
}

export type SegmentState = 'waiting' | 'running' | 'paused'

export interface ProvedSegment {
  state: SegmentState
  start: number
  end: number
  /** The attempt the segment belongs to (index into `attempts`), or null for waiting before any claim. */
  attempt: number | null
  /** The event whose open span bounds the segment: its own start when waiting; the delivery that began the run
   * (through any park and unpark) when running or paused. */
  proof: number
}

export interface AttemptInfo {
  /** The event that opened it. */
  start: number
  /** Its first recorded delivery, or null. */
  firstRunning: number | null
}

export interface HistoryWalk {
  segments: ProvedSegment[]
  attempts: AttemptInfo[]
  /** complete: no break; partial: a break at its start or inside; none: no visible event. */
  coverage: 'complete' | 'partial' | 'none'
  /** Times of every visible `claimed` and `delivered` event (activity), break or not. */
  activity: number[]
}

/** The state each event's transition leaves (D1's table, pinned against the store in task 1.1). */
export const PROVES: Readonly<Record<string, string>> = {
  sent: 'queued', requeued: 'queued', released: 'queued', retried: 'queued', reserved: 'spawning', 'held-for-request': 'awaiting-request',
  claimed: 'claimed', pushed: 'claimed', 'held-uncertain': 'uncertain', delivered: 'delivered', parked: 'parked', unparked: 'delivered',
  forwarded: 'forwarded', 'dead-lettered': 'dead', cancelled: 'cancelled', discarded: 'discarded',
}

/** Every (kind, state left) the store writes (task 1.1's transition matrix); a null state left is the send. */
export const STORE_TRANSITIONS: Readonly<Record<string, readonly (string | null)[]>> = {
  sent: [null], reserved: ['queued'], 'held-for-request': ['queued'], claimed: ['queued', 'awaiting-request', 'spawning'],
  pushed: ['claimed'], delivered: ['claimed', 'uncertain', 'queued'], 'held-uncertain': ['claimed'], parked: ['delivered', 'parked'],
  unparked: ['parked'], requeued: ['claimed', 'awaiting-request', 'spawning'], released: ['delivered', 'parked'], retried: ['dead', 'uncertain'],
  forwarded: ['delivered', 'parked'], cancelled: ['queued', 'awaiting-request', 'parked'], discarded: ['dead', 'uncertain'],
  'dead-lettered': [null, 'queued', 'claimed', 'awaiting-request', 'spawning', 'delivered', 'uncertain', 'dead'],
}

const WAITING = new Set(['queued', 'spawning', 'awaiting-request', 'claimed'])
const CLOSES_ATTEMPT = new Set(['requeued', 'released', 'retried', 'forwarded', 'dead-lettered', 'cancelled', 'discarded'])
const SEGMENT_OF: Readonly<Record<string, SegmentState>> = {
  queued: 'waiting', spawning: 'waiting', 'awaiting-request': 'waiting', claimed: 'waiting', delivered: 'running', parked: 'paused',
}

const validTransition = (event: HistoryEvent) => (STORE_TRANSITIONS[event.kind] ?? []).includes(event.prevState)

/** Walk one history up to `to` (epoch ms, exclusive); events at or after `to` are not read. */
export function walkHistory(history: readonly HistoryEvent[], to: number): HistoryWalk {
  const events = history.filter(e => e.at < to).sort((a, b) => a.seq - b.seq)
  const segments: ProvedSegment[] = []
  const attempts: AttemptInfo[] = []
  const activity: number[] = []
  if (events.length === 0) return { segments, attempts, coverage: 'none', activity }
  let partial = false
  // The proved state and its start; null while nothing is proved (before the first event, after a break).
  let state: string | null = null
  let since = 0
  let attempt: number | null = null
  let previous: HistoryEvent | null = null
  // The delivery that began the current running run; a park and unpark keep it.
  let deliveredAt = 0

  const close = (at: number) => {
    const kind = state === null ? undefined : SEGMENT_OF[state]
    if (kind && at > since) {
      segments.push({ state: kind, start: since, end: at, attempt: kind === 'waiting' && state !== 'claimed' ? null : attempt, proof: kind === 'waiting' ? since : deliveredAt })
    }
  }
  const enter = (next: string | null, at: number) => {
    if (next === 'delivered' && state !== 'parked') deliveredAt = at
    state = next
    since = at
  }

  for (const event of events) {
    if (event.kind === 'claimed' || event.kind === 'delivered') activity.push(event.at)
    const coherent = previous === null
      ? event.seq === 1 && (event.kind === 'sent' || event.kind === 'dead-lettered') && event.prevState === null
      : event.seq === previous.seq + 1 && event.prevState === PROVES[previous.kind]
    previous = event
    if (!coherent) {
      // A break: what the last coherent event proved is dropped, nothing is given across the gap.
      partial = true
      state = null
      attempt = null
    }
    if (state !== null && event.kind === 'unparked' && (state !== 'parked' || attempt === null)) {
      // An unpark resumes running only inside one coherent delivery, park, and unpark run.
      close(event.at)
      attempt = null
      enter(null, event.at)
      continue
    }
    if (state !== null) {
      // An ordinary transition inside a coherent, proved run.
      close(event.at)
      if (CLOSES_ATTEMPT.has(event.kind)) attempt = null
      if (event.kind === 'claimed' || (event.kind === 'delivered' && attempt === null)) attempt = attempts.push({ start: event.at, firstRunning: null }) - 1
      if (event.kind === 'delivered' && attempt !== null) attempts[attempt]!.firstRunning ??= event.at
      enter(PROVES[event.kind] ?? null, event.at)
      continue
    }
    // Nothing is proved here: only a valid waiting event or a delivery proves anything again.
    const proves = PROVES[event.kind] ?? null
    if (event.kind === 'delivered') {
      attempt = attempts.push({ start: event.at, firstRunning: event.at }) - 1
      enter('delivered', event.at)
    } else if (proves !== null && WAITING.has(proves) && validTransition(event)) {
      attempt = event.kind === 'claimed' ? attempts.push({ start: event.at, firstRunning: null }) - 1 : null
      enter(proves, event.at)
    } else {
      attempt = null
      enter(null, event.at)
    }
  }
  close(to)
  return { segments, attempts, coverage: partial ? 'partial' : 'complete', activity }
}
