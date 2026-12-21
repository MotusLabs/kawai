import { describe, expect, it } from 'bun:test'
import { isWorkerPageLoad } from '../serviceWorkerNavigation'

type Matcher = typeof isWorkerPageLoad

const navigate = (path: string) => ({
  request: { mode: 'navigate' } as Request,
  url: new URL(path, 'https://kawai.example'),
})

// Workbox serializes the matcher with toString() into sw.js; rebuilding it
// from that source alone proves it references nothing outside its body.
const serialized = new Function(`return (${isWorkerPageLoad.toString()})`)() as Matcher

describe.each([
  ['the module function', isWorkerPageLoad],
  ['its serialized source', serialized],
])('isWorkerPageLoad (%s)', (_label, matcher: Matcher) => {
  it('routes app page loads, which go network-first with the shell as fallback', () => {
    for (const path of ['/', '/team', '/?session=1', '/apiary', '/wsx']) {
      expect(matcher(navigate(path))).toBe(true)
    }
    expect(matcher(navigate('/?x_coder_application_connect_api_key=1'))).toBe(true)
  })

  it('leaves the Coder login callback to the proxy so it can set its cookie', () => {
    expect(matcher(navigate('/?coder_application_connect_api_key=abc'))).toBe(false)
    expect(matcher(navigate('/team?x=1&coder_application_connect_api_key=abc'))).toBe(false)
  })

  it('leaves the API and WebSocket paths to the network', () => {
    for (const path of ['/api', '/api/health', '/ws', '/ws/']) {
      expect(matcher(navigate(path))).toBe(false)
    }
  })

  it('ignores requests that are not page loads', () => {
    const request = { mode: 'cors' } as Request
    expect(matcher({ request, url: new URL('https://kawai.example/') })).toBe(false)
  })
})
