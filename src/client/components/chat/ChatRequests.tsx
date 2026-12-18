// Interactive pending requests are authoritative server snapshots/events.
// A question with a standing auto-answer deadline shows what will be chosen
// and when, offers Wait for me, and holds the deadline on the form's first
// edit so the timeout never overrides an unsubmitted answer (D4/D6).
// Allow/Deny, Submit answers and Wait for me carry a `clientRequestId` and
// settle on their correlated result through `teamCommandStore`
// (team-pending-feedback D1, D4): Allow/Deny and Submit answers share the
// request's `chat:` target, Wait for me has its own `hold:` target, so a hold
// never disables the answer. The automatic hold on the first edit stays
// unkeyed. A refusal shows inline under the request.
import { useRef, useState } from 'react'
import type { ChatPendingRequest, ChatQuestionAnswer } from '@shared/chat'
import type { SendClientMessage } from '@shared/types'
import { autoAnswerChoiceLabels, formatCountdown } from './autoAnswerLabels'
import { useTickingClock } from './chatElapsed'
import {
  chatButtonState, chatTarget, commandLocked, commandRefusal, holdTarget, useTeamCommandStore,
} from '../../stores/teamCommandStore'
import PendingButton, { Refusal } from '../team/PendingButton'

function QuestionForm({ request, sessionId, sendMessage, disabled, todayTeam }: {
  request: Extract<ChatPendingRequest, { kind: 'question' }>
  sessionId: string
  sendMessage: SendClientMessage
  disabled: boolean
  todayTeam?: string | undefined
}) {
  const answerEntry = useTeamCommandStore(state => state.entries[chatTarget(sessionId, request.requestId)])
  const hold = useTeamCommandStore(state => state.entries[holdTarget(sessionId, request.requestId)])
  const [answers, setAnswers] = useState<Record<string, ChatQuestionAnswer>>({})
  // One hold per form, sent on the first edit while a deadline stands (D4);
  // once sent — or when no deadline ever stood — later edits are ordinary.
  const holdSent = useRef(false)
  const update = (question: string, answer: ChatQuestionAnswer) => {
    if (!holdSent.current) {
      holdSent.current = true
      if (request.autoAnswer) {
        sendMessage({ type: 'chat-question-hold', sessionId, requestId: request.requestId })
      }
    }
    setAnswers(current => ({ ...current, [question]: answer }))
  }
  // The countdown ticks on the client clock while the deadline stands; the
  // server's timer decides, so 0:00 just waits for the resolution (D6).
  const now = useTickingClock(request.autoAnswer !== undefined)
  return <form className="space-y-3 border border-border bg-elevated p-4" onSubmit={event => {
    event.preventDefault()
    const clientRequestId = useTeamCommandStore.getState().beginChat(sessionId, request.requestId, 'answer', todayTeam)
    if (clientRequestId) sendMessage({ type: 'chat-answer', sessionId, requestId: request.requestId, answers, clientRequestId })
  }}>
    {request.questions.map(question => {
      const answer = answers[question.question] ?? {}
      return <fieldset key={question.question} disabled={disabled}>
        <legend className="mb-2 text-chat-body font-medium">{question.question}</legend>
        <div className="space-y-2">
          {question.options.map(option => <label key={option.label} className="flex items-start gap-2 text-chat-body">
            <input type={question.multiSelect ? 'checkbox' : 'radio'} name={`${request.requestId}-${question.header}`}
              checked={answer.options?.includes(option.label) ?? false}
              onChange={event => update(question.question, question.multiSelect
                ? { ...answer, options: event.target.checked ? [...(answer.options ?? []), option.label] : (answer.options ?? []).filter(value => value !== option.label) }
                // Single-select: an option replaces the user's own text.
                : { options: [option.label] })} />
            <span>{option.label}{option.description && <span className="block text-chat-meta text-secondary">{option.description}</span>}</span>
          </label>)}
          {/* Codex F3: free text where Codex allows another answer (absent,
              as on every Claude question, keeps it) and always when the
              question offers no options — text is then its only answer; a
              secret answer is masked in the input, which stays masked on
              the answered card until the resolved event removes it. */}
          {(question.options.length === 0 || question.isOther !== false) && <input className="input chat-composer text-chat-body" aria-label={`Free-text answer: ${question.question}`}
            type={question.isSecret ? 'password' : undefined}
            placeholder={question.multiSelect ? 'Add your own answer' : 'Or type your own answer'}
            value={answer.text ?? ''} onChange={event => update(question.question, question.multiSelect || !event.target.value.trim()
              ? { ...answer, text: event.target.value }
              // Single-select: typing an answer replaces the chosen option.
              : { text: event.target.value })} />}
        </div>
      </fieldset>
    })}
    {request.autoAnswer && <div className="flex items-center gap-3" data-testid="auto-answer-deadline">
      <p className="text-chat-meta text-secondary" data-testid="auto-answer-countdown">
        Will choose {autoAnswerChoiceLabels(request.autoAnswer.answers)} in {formatCountdown(request.autoAnswer.at, now)}
      </p>
      <PendingButton className="btn text-chat-meta" testId="wait-for-me" state={chatButtonState(hold, 'hold')}
        label="Wait for me" pendingLabel="Holding…" doneLabel="Holding" disabled={disabled}
        onClick={() => {
          const clientRequestId = useTeamCommandStore.getState().beginHold(sessionId, request.requestId)
          if (clientRequestId) sendMessage({ type: 'chat-question-hold', sessionId, requestId: request.requestId, clientRequestId })
        }} />
    </div>}
    <Refusal text={commandRefusal(hold)} />
    <PendingButton type="submit" className="btn btn-primary text-chat-meta" testId="submit-answers" state={chatButtonState(answerEntry, 'answer')}
      label="Submit answers" pendingLabel="Sending…" doneLabel="Answer sent"
      disabled={disabled || commandLocked(answerEntry) || request.questions.some(question => {
        const given = answers[question.question]
        return !given?.text?.trim() && !given?.options?.length
      })} />
    <Refusal text={commandRefusal(answerEntry)} />
  </form>
}

function ApprovalRequest({ request, sessionId, sendMessage, disabled }: {
  request: Extract<ChatPendingRequest, { kind: 'approval' }>
  sessionId: string
  sendMessage: SendClientMessage
  disabled: boolean
}) {
  const entry = useTeamCommandStore(state => state.entries[chatTarget(sessionId, request.requestId)])
  const decide = (decision: 'allow' | 'deny') => {
    const clientRequestId = useTeamCommandStore.getState().beginChat(sessionId, request.requestId, decision)
    if (clientRequestId) sendMessage({ type: 'chat-approval', sessionId, requestId: request.requestId, decision, clientRequestId })
  }
  return <section className="border border-border bg-elevated p-4">
    <h3 className="text-chat-body font-medium">Approve {request.tool}?</h3>
    <p className="mt-1 truncate text-chat-meta text-secondary">{JSON.stringify(request.input)}</p>
    <details className="my-3 text-chat-meta"><summary>Arguments</summary>
      <pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(request.input, null, 2)}</pre>
    </details>
    <div className="flex gap-2">{(['allow', 'deny'] as const).map(decision =>
      <PendingButton key={decision} testId={`chat-${decision}`} state={chatButtonState(entry, decision)}
        className={`btn text-chat-meta ${decision === 'allow' ? 'btn-primary' : ''}`}
        label={decision === 'allow' ? 'Allow' : 'Deny'} pendingLabel={decision === 'allow' ? 'Approving…' : 'Denying…'}
        doneLabel={decision === 'allow' ? 'Approved' : 'Denied'}
        disabled={disabled || commandLocked(entry)} onClick={() => decide(decision)} />)}</div>
    <Refusal text={commandRefusal(entry)} />
  </section>
}

export default function ChatRequests({ requests, sessionId, sendMessage, disabled, todayTeam }: {
  requests: ChatPendingRequest[]; sessionId: string; sendMessage: SendClientMessage; disabled: boolean
  /** Set when Today renders the form: the team whose workspace frame retires its entry. */
  todayTeam?: string
}) {
  return <div className="space-y-3" data-testid="chat-requests">
    {requests.map(request => request.kind === 'question'
      ? <QuestionForm key={request.requestId} request={request} sessionId={sessionId} sendMessage={sendMessage} disabled={disabled} todayTeam={todayTeam} />
      : <ApprovalRequest key={request.requestId} request={request} sessionId={sessionId} sendMessage={sendMessage} disabled={disabled} />)}
  </div>
}
