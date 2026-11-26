// App's environment effects, moved out of App unchanged
// (team-workspace-redesign 1.3): audio priming on user interaction, and the
// server information fetch on mount and every reconnect.
import { useEffect, useState } from 'react'
import type { UpdateState } from '@shared/types'
import { useSettingsStore } from '../../stores/settingsStore'
import { useUpdateStore } from '../../stores/updateStore'
import { primeAudio, needsUserGesture } from '../../utils/sound'

export interface ServerInfo {
  port: number
  tailscaleIp: string | null
  protocol: string
  cwd?: string | null
  /** AGENTBOARD_PROJECT_DIR, when the server was started with it. */
  defaultProjectDir?: string | null
  /** Build version of the server, e.g. `1.0.0-17` or `1.0.0-dev`. */
  version?: string
  /** Update availability, seeded from discovery (see server/updates). */
  update?: UpdateState | null
}

/** Prime audio on interaction and fetch server information; returns the latest server information. */
export function useAppEnvironment(connectionEpoch: number): ServerInfo | null {
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null)
  const soundOnPermission = useSettingsStore((state) => state.soundOnPermission)
  const soundOnIdle = useSettingsStore((state) => state.soundOnIdle)
  // Prime audio on user interaction. Persistent listener (not once) because Safari
  // suspends AudioContext after sleep/wake and needs a fresh gesture to resume.
  useEffect(() => {
    if (typeof document === 'undefined') return
    if (!soundOnPermission && !soundOnIdle) return

    let primed = false
    const unlockAudio = () => {
      // After initial prime, only re-prime when wake detection flags it
      if (primed && !needsUserGesture()) return
      primed = true
      void primeAudio()
    }

    document.addEventListener('click', unlockAudio, { passive: true })
    document.addEventListener('keydown', unlockAudio, { passive: true })
    document.addEventListener('touchstart', unlockAudio, { passive: true })

    return () => {
      document.removeEventListener('click', unlockAudio)
      document.removeEventListener('keydown', unlockAudio)
      document.removeEventListener('touchstart', unlockAudio)
    }
  }, [soundOnPermission, soundOnIdle])

  // Fetch server info (including Tailscale IP) on mount and on every
  // reconnect: after an update the server across the socket is a different
  // build, and a fresh build never re-broadcasts the update state (its
  // checker starts at "current"), so this re-seed is what clears a stale
  // target the previous build pushed — and refreshes the shown version.
  useEffect(() => {
    fetch('/api/server-info')
      .then((res) => {
        if (!res.ok) throw new Error(`Server information request failed: ${res.status}`)
        return res.json()
      })
      .then((info: ServerInfo) => {
        setServerInfo(info)
        useUpdateStore.getState().setFromServerInfo(info.update)
      })
      .catch(() => {})
  }, [connectionEpoch])
  return serverInfo
}
