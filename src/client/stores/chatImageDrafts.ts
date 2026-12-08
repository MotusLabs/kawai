// Client-only image drafts and captured submission snapshots. The connection
// recovery owner settles attempts even when no composer is mounted. A stored
// entry (chat-held-messages D8) is an image already in the chat's store,
// returned by Edit or Stop: it previews from the scoped GET route and its
// send reuses the reference, never uploading again.
import { create } from 'zustand'
import { CHAT_IMAGE_MAX_BYTES, CHAT_IMAGE_MAX_COUNT, CHAT_IMAGE_TYPES, chatImageUrl, type ChatImage } from '@shared/chatImages'
import type { CapturedWorkspaceScope } from './planWorkspaceScopeStore'

/**
 * A client correlation or draft id. `crypto.randomUUID` exists only in a
 * secure context, so the remote plain-HTTP UI (README, "Remote access")
 * lacks it; `getRandomValues` exists in every context and yields the same
 * version-4 shape.
 */
export function newClientId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export type DraftImage =
  | { clientId: string; file: File; url: string; uploaded?: ChatImage; stored?: undefined }
  | { clientId: string; file?: undefined; url: string; uploaded: ChatImage; stored: true }
export interface ImageSendAttempt {
  requestId: string; sessionId: string; revision: number; text: string
  images: DraftImage[]; scope: CapturedWorkspaceScope | null
  state: 'uploading' | 'awaiting-result' | 'unconfirmed' | 'refused'
  error?: string
}
interface ImageDraftState {
  drafts: Record<string, DraftImage[]>
  revisions: Record<string, number>
  attempts: Record<string, ImageSendAttempt>
  errors: Record<string, string | undefined>
  touch(id: string): void
  add(id: string, files: File[]): void
  /** Restore stored images up to the four-image limit; the rest are reported (D8). */
  addStored(id: string, images: ChatImage[]): void
  replace(id: string, images: DraftImage[]): void
  removeImage(id: string, clientId: string): void
  removeSession(id: string): void
  error(id: string, message?: string): void
  attempt(value: ImageSendAttempt): void
  forget(requestId: string): void
}
export const EMPTY_DRAFT_IMAGES: DraftImage[] = []

// Reference sharing between the editable draft and pending/recoverable
// snapshots is intentional. Revoke only after the last owner releases it.
const urls = new Set<string>()
function releaseUnused() {
  const state = useChatImageDrafts.getState()
  const used = new Set([
    ...Object.values(state.drafts).flat(), ...Object.values(state.attempts).flatMap(p => p.images),
  ].map(image => image.url))
  for (const url of urls) if (!used.has(url)) { URL.revokeObjectURL(url); urls.delete(url) }
}

export const useChatImageDrafts = create<ImageDraftState>((set, get) => ({
  drafts: {}, revisions: {}, attempts: {}, errors: {},
  touch: id => set(state => ({ revisions: { ...state.revisions, [id]: (state.revisions[id] ?? 0) + 1 } })),
  error: (id, message) => set(state => ({ errors: { ...state.errors, [id]: message } })),
  add: (id, files) => {
    const current = get().drafts[id] ?? EMPTY_DRAFT_IMAGES
    if (!files.length) return
    if (current.length + files.length > CHAT_IMAGE_MAX_COUNT) { get().error(id, 'Attach at most four images.'); return }
    if (files.some(file => file.size === 0 || file.size > CHAT_IMAGE_MAX_BYTES)) { get().error(id, 'Each image must contain between 1 byte and 5 MiB.'); return }
    if (files.some(file => !CHAT_IMAGE_TYPES.includes(file.type as typeof CHAT_IMAGE_TYPES[number]))) {
      get().error(id, 'Paste a PNG, JPEG, GIF, or WebP image.'); return
    }
    const added = files.map(file => {
      const url = URL.createObjectURL(file); urls.add(url)
      return { clientId: newClientId(), file, url }
    })
    get().replace(id, [...current, ...added]); get().error(id)
  },
  addStored: (id, images) => {
    if (!images.length) return
    const current = get().drafts[id] ?? EMPTY_DRAFT_IMAGES
    const room = Math.max(0, CHAT_IMAGE_MAX_COUNT - current.length)
    const kept = images.slice(0, room).map(image => ({
      clientId: newClientId(), url: chatImageUrl(id, image.id), uploaded: image, stored: true as const,
    }))
    if (kept.length) get().replace(id, [...current, ...kept])
    const dropped = images.length - kept.length
    if (dropped > 0) get().error(id, `${dropped} returned image${dropped === 1 ? ' was' : 's were'} not restored: a message holds at most four images.`)
  },
  replace: (id, images) => {
    set(state => ({ drafts: { ...state.drafts, [id]: images }, revisions: { ...state.revisions, [id]: (state.revisions[id] ?? 0) + 1 } }))
    releaseUnused()
  },
  removeImage: (id, clientId) => get().replace(id, (get().drafts[id] ?? []).filter(image => image.clientId !== clientId)),
  removeSession: id => {
    set(state => {
      const drafts = { ...state.drafts }, revisions = { ...state.revisions }, errors = { ...state.errors }
      delete drafts[id]; delete revisions[id]; delete errors[id]
      const attempts = Object.fromEntries(Object.entries(state.attempts).filter(([, value]) => value.sessionId !== id))
      return { drafts, revisions, errors, attempts }
    })
    releaseUnused()
  },
  attempt: value => set(state => ({ attempts: { ...state.attempts, [value.requestId]: value } })),
  forget: requestId => {
    set(state => { const attempts = { ...state.attempts }; delete attempts[requestId]; return { attempts } })
    releaseUnused()
  },
}))

/** Native clipboard items are authoritative; files are a fallback, not a
 * second collection to append (browsers expose the same image both ways). */
export function pastedImages(data: DataTransfer): { files: File[]; hasImages: boolean } {
  const items = Array.from(data.items ?? [])
  const imageItems = items.filter(item => item.kind === 'file' && item.type.startsWith('image/'))
  const files = imageItems.map(item => item.getAsFile()).filter((file): file is File => file !== null)
  const fallback = Array.from(data.files ?? []).filter(file => file.type.startsWith('image/'))
  return { files: fallback.length > files.length ? fallback : files, hasImages: imageItems.length > 0 || fallback.length > 0 }
}
