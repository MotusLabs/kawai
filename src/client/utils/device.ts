import type { ShortcutModifier } from '../stores/settingsStore'

export function isIOSDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  const iOS = /iPad|iPhone|iPod/.test(ua)
  const iPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1
  return iOS || iPadOS
}

export function isIOSPWA(): boolean {
  if (typeof navigator === 'undefined') return false
  return isIOSDevice() && (navigator as { standalone?: boolean }).standalone === true
}

// Android phones and tablets carry "Android" in the user agent; an iOS or
// desktop user agent never does.
export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return navigator.userAgent.includes('Android')
}

// Chrome's default (resizes-visual) shrinks only the visual viewport, so the
// bottom-pinned composer stays under the keyboard.
const ANDROID_KEYBOARD_TOKEN = 'interactive-widget=resizes-content'

// Makes the layout viewport, and with it 100dvh and #root, follow the Android
// soft keyboard. The token is added at runtime for Android only: in
// index.html it would reach iOS too, whose keyboard handling relies on the
// layout and visual viewport staying apart.
export function applyAndroidViewport(): void {
  if (!isAndroidDevice()) return
  const meta = document.querySelector('meta[name="viewport"]')
  if (!meta) return
  const content = meta.getAttribute('content') ?? ''
  const tokens = content.split(',').map((token) => token.trim())
  if (tokens.includes(ANDROID_KEYBOARD_TOKEN)) return
  meta.setAttribute(
    'content',
    content ? `${content}, ${ANDROID_KEYBOARD_TOKEN}` : ANDROID_KEYBOARD_TOKEN
  )
}

export function isSafari(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  // Safari but not Chrome (Chrome includes "Safari" in its UA)
  return /Safari/.test(ua) && !/Chrome/.test(ua) && !/Chromium/.test(ua)
}

export function isMacOS(): boolean {
  if (typeof navigator === 'undefined') return false
  return navigator.platform.toUpperCase().indexOf('MAC') >= 0
}

// Like isMacOS, but also matches iPhone/iPad/iPod platform strings — the
// terminal's paste and link-modifier logic treats those as Mac-family.
export function getIsMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)
}

// Keyboard shortcut display helpers

export type EffectiveModifier = ShortcutModifier

// Resolve 'auto' to platform default
export function getEffectiveModifier(
  setting: ShortcutModifier | 'auto'
): EffectiveModifier {
  if (setting === 'auto') {
    return isMacOS() ? 'ctrl-option' : 'ctrl-shift'
  }
  return setting
}

// Display symbols for each modifier combo
const MODIFIER_DISPLAY: Record<EffectiveModifier, string> = {
  'ctrl-option': '⌃⌥',
  'ctrl-shift': '⌃⇧',
  'cmd-option': '⌘⌥',
  'cmd-shift': '⌘⇧',
}

// Get display string for the shortcut modifier
export function getModifierDisplay(modifier: EffectiveModifier): string {
  return MODIFIER_DISPLAY[modifier]
}

// Check if a keyboard event matches the modifier combo
export function matchesModifier(
  event: KeyboardEvent,
  modifier: EffectiveModifier
): boolean {
  switch (modifier) {
    case 'ctrl-option':
      return event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey
    case 'ctrl-shift':
      return event.ctrlKey && event.shiftKey && !event.metaKey && !event.altKey
    case 'cmd-option':
      return event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey
    case 'cmd-shift':
      return event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
  }
}

// Legacy helper - returns display for current platform default
export function getNavShortcutMod(): string {
  return isMacOS() ? '⌃⌥' : '⌃⇧'
}
