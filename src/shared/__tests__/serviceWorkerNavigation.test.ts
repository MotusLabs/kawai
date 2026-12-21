import { describe, expect, it } from 'bun:test'
import { bypassesServiceWorkerShell } from '../serviceWorkerNavigation'

const at = (path: string) => new URL(path, 'https://kawai.example')

describe('bypassesServiceWorkerShell', () => {
  it('leaves the Coder login callback to the network so the proxy can set its cookie', () => {
    expect(bypassesServiceWorkerShell(at('/?coder_application_connect_api_key=abc'))).toBe(true)
    expect(bypassesServiceWorkerShell(at('/team?x=1&coder_application_connect_api_key=abc'))).toBe(
      true
    )
  })

  it('leaves the API and WebSocket paths to the network', () => {
    for (const path of ['/api', '/api/health', '/ws', '/ws/']) {
      expect(bypassesServiceWorkerShell(at(path))).toBe(true)
    }
  })

  it('serves app pages from the cached shell', () => {
    const pages = ['/', '/team', '/?session=1', '/apiary', '/wsx']
    pages.push('/?x_coder_application_connect_api_key=1')
    for (const path of pages) {
      expect(bypassesServiceWorkerShell(at(path))).toBe(false)
    }
  })
})
