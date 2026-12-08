// Resolve only the session ids referenced by the rendered view, batched per frame.
import { useEffect, useMemo } from 'react'
import { sessionReferences } from '@shared/sessionReferences'
import { useSessionStore } from '../stores/sessionStore'
import { requestSessionRows, useArchiveRowsStore } from '../stores/archivedChatRows'

export function useReferencedSessions(references: unknown) {
  const live = useSessionStore(state => state.sessions)
  const archived = useSessionStore(state => state.archivedChats)
  const generation = useArchiveRowsStore(state => state.generation)
  const ids = JSON.stringify(sessionReferences(references))
  useEffect(() => { requestSessionRows(JSON.parse(ids)) }, [ids, generation])
  return useMemo(() => [...live, ...archived.values()], [live, archived])
}
