import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import {
  buildChatOptionsEnv,
  CHAT_PROVIDER_ENV_MAX_ENTRIES,
  CHAT_PROVIDER_ENV_MAX_VALUE_LENGTH,
  effectiveChatEnv,
  malformedEntryWarning,
  parseChatProviderEnv,
  validateChatProviderEnv,
} from '../chat/chatProviderEnv'

describe('parseChatProviderEnv', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  afterEach(() => warn.mockClear())

  test('unset or blank yields no overrides', () => {
    expect(parseChatProviderEnv(undefined)).toEqual({})
    expect(parseChatProviderEnv('')).toEqual({})
    expect(parseChatProviderEnv(' ; ;')).toEqual({})
  })

  test('parses semicolon-separated pairs, trimming whitespace', () => {
    expect(
      parseChatProviderEnv(' ANTHROPIC_BASE_URL = https://gw.example/anthropic ;ANTHROPIC_MODEL=m-pro; ')
    ).toEqual({
      ANTHROPIC_BASE_URL: 'https://gw.example/anthropic',
      ANTHROPIC_MODEL: 'm-pro',
    })
  })

  test('only the first "=" splits, so values may contain "="', () => {
    expect(parseChatProviderEnv('TOKEN=a=b==')).toEqual({ TOKEN: 'a=b==' })
  })

  test('an empty value is kept (it can blank an inherited variable)', () => {
    expect(parseChatProviderEnv('ANTHROPIC_API_KEY=')).toEqual({ ANTHROPIC_API_KEY: '' })
  })

  test('malformed pairs are skipped with a warning, the rest survive', () => {
    expect(parseChatProviderEnv('NOEQUALS;1BAD=x;has-dash=y;GOOD=1')).toEqual({ GOOD: '1' })
    expect(warn).toHaveBeenCalledTimes(3)
  })

  // @covers: runtime-naming › Legacy environment names log a deprecation warning › Secrets are not logged
  test('a malformed pair is reported by position and defect, with no fragment of its text', () => {
    const raw = 'zq-bare-secret-7c1;1zq-badname-4e2=zq-badvalue-9a0; ;GOOD=zq-valid-3b8'
    expect(parseChatProviderEnv(raw)).toEqual({ GOOD: 'zq-valid-3b8' })
    expect(warn.mock.calls).toEqual([
      [malformedEntryWarning(1, 'no-delimiter')],
      [malformedEntryWarning(2, 'invalid-name')],
    ])
    expect(warn.mock.calls[0]).toEqual(['[kawai] Ignoring malformed KAWAI_CHAT_ENV entry 1: it has no "=" between a name and a value.'])
    const logged = JSON.stringify(warn.mock.calls)
    for (const fragment of ['zq-bare', 'secret-7c1', 'zq-badname', '4e2', 'zq-badvalue', '9a0', 'zq-valid', '3b8']) {
      expect({ fragment, logged: logged.includes(fragment) }).toEqual({ fragment, logged: false })
    }
  })

  // @covers: provider-credentials › `__proto__` is not a credential or launch-env name › Environment sources leave `__proto__` out
  test('a __proto__ pair is skipped by name only: one warning names it and never its value, and the other pairs survive', () => {
    const env = parseChatProviderEnv('__proto__=zq-seed-proto-value;constructor=zq-ctor;prototype=zq-proto-name;Mixed_Legacy_Name=zq-mixed')
    expect(Object.keys(env)).toEqual(['constructor', 'prototype', 'Mixed_Legacy_Name'])
    expect(Object.getOwnPropertyDescriptor(env, 'constructor')?.value).toBe('zq-ctor')
    expect(Object.getOwnPropertyDescriptor(env, 'prototype')?.value).toBe('zq-proto-name')
    expect(env.Mixed_Legacy_Name).toBe('zq-mixed')
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]).toEqual(['[kawai] Ignoring malformed KAWAI_CHAT_ENV entry "__proto__": it is not a valid environment variable name.'])
  })
})

describe('validateChatProviderEnv', () => {
  test('accepts a map of valid names to strings', () => {
    expect(validateChatProviderEnv({ A: '1', _B2: '' })).toEqual({
      ok: true,
      env: { A: '1', _B2: '' },
    })
  })

  test.each([null, 'A=1', ['A'], 42])('refuses a non-object (%p)', (value) => {
    expect(validateChatProviderEnv(value).ok).toBe(false)
  })

  test('refuses an invalid name and names it', () => {
    const result = validateChatProviderEnv({ 'BAD NAME': 'x' })
    expect(result).toEqual({ ok: false, error: '"BAD NAME" is not a valid environment variable name.' })
  })

  test('refuses __proto__ exactly as spelled: __PROTO__ and the other prototype-shaped names stay valid', () => {
    // An own entry by computed key: the literal `{ __proto__: … }` sets the prototype instead.
    expect(validateChatProviderEnv(Object.fromEntries([['__proto__', 'v']]))).toEqual({ ok: false, error: '"__proto__" is not a valid environment variable name.' })
    for (const name of ['__PROTO__', 'constructor', 'prototype', 'Mixed_Legacy_Name']) {
      expect(validateChatProviderEnv({ [name]: 'v' })).toEqual({ ok: true, env: { [name]: 'v' } })
    }
  })

  test('refuses non-string, oversized, and NUL-containing values', () => {
    expect(validateChatProviderEnv({ A: 1 }).ok).toBe(false)
    expect(validateChatProviderEnv({ A: 'x'.repeat(CHAT_PROVIDER_ENV_MAX_VALUE_LENGTH + 1) }).ok).toBe(false)
    expect(validateChatProviderEnv({ A: 'a\0b' }).ok).toBe(false)
  })

  test('refuses too many entries', () => {
    const many = Object.fromEntries(
      Array.from({ length: CHAT_PROVIDER_ENV_MAX_ENTRIES + 1 }, (_, i) => [`V${i}`, 'x'])
    )
    expect(validateChatProviderEnv(many).ok).toBe(false)
  })
})

describe('buildChatOptionsEnv', () => {
  test('omits env entirely when there are no overrides', () => {
    expect(buildChatOptionsEnv({})).toBeUndefined()
  })

  test('spreads process.env and lets overrides win', () => {
    const env = buildChatOptionsEnv({ PATH: '/override', ANTHROPIC_MODEL: 'm' })!
    expect(env.PATH).toBe('/override')
    expect(env.ANTHROPIC_MODEL).toBe('m')
    expect(env.HOME).toBe(process.env.HOME)
  })

  test('effectiveChatEnv does not mutate process.env', () => {
    effectiveChatEnv({ KAWAI_TEST_ONLY_VAR: '1' })
    expect(process.env.KAWAI_TEST_ONLY_VAR).toBeUndefined()
  })
})
