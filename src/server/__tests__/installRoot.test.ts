// installRoot.test.ts - install-root discovery for the update installer
// (rename-agentboard-to-kawai table U rows U1-U4): a compiled `bin/kawai`
// root updates `bin/kawai` and `dist/client`; a legacy `bin/agentboard` root
// also refreshes its legacy binary; partial, misplaced, or renamed layouts
// are refused with the named error; source runs target ~/.kawai/app without
// touching the checkout.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { discoverInstallRoot, platformSlug } from '../updates/installRoot'

let tempRoot = ''

beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kawai-install-root-'))
})

afterEach(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function makeCompiledLayout(root: string, { withClient = true, binaryName = 'kawai', binDirName = 'bin' } = {}): string {
  const binDir = path.join(root, binDirName)
  fs.mkdirSync(binDir, { recursive: true })
  const execPath = path.join(binDir, binaryName)
  fs.writeFileSync(execPath, '#!/bin/sh\n')
  if (withClient) {
    fs.mkdirSync(path.join(root, 'dist', 'client'), { recursive: true })
    fs.writeFileSync(path.join(root, 'dist', 'client', 'index.html'), '<html></html>')
  }
  return execPath
}

describe('discoverInstallRoot (compiled), table U', () => {
  test('U1: a bin/kawai root updates bin/kawai and dist/client', () => {
    const execPath = makeCompiledLayout(tempRoot)
    const found = discoverInstallRoot({ execPath, isCompiled: true })
    expect(found).toEqual({
      root: tempRoot,
      binPath: execPath,
      binName: 'kawai',
      livePaths: ['bin/kawai', 'dist/client'],
      binAliases: [],
      clientDir: path.join(tempRoot, 'dist', 'client'),
      compiled: true,
    })
  })

  test('U2: a legacy bin/agentboard root also refreshes its legacy binary', () => {
    const execPath = makeCompiledLayout(tempRoot, { binaryName: 'agentboard' })
    const found = discoverInstallRoot({ execPath, isCompiled: true })
    expect(found.binName).toBe('agentboard')
    expect(found.binPath).toBe(execPath)
    expect(found.livePaths).toEqual(['bin/kawai', 'bin/agentboard', 'dist/client'])
    expect(found.binAliases).toEqual(['bin/agentboard'])
  })

  // @covers: app-updates › Update install places both installed paths › Unknown binary name is refused
  test('U3: a binary named other than kawai or agentboard is refused naming the layout', () => {
    for (const binaryName of ['agentboard2', 'kawai-old', 'bun']) {
      const execPath = makeCompiledLayout(path.join(tempRoot, binaryName), { binaryName })
      expect(() => discoverInstallRoot({ execPath, isCompiled: true })).toThrow(
        new RegExp(`ERR_UPDATE_UNEXPECTED_LAYOUT[\\s\\S]*"${binaryName}", not "kawai" or "agentboard"`),
      )
    }
  })

  // @covers: app-updates › Update install places both installed paths › Partial layout is refused
  test('refuses a partial layout (missing dist/client) with the named error', () => {
    const execPath = makeCompiledLayout(tempRoot, { withClient: false })
    expect(() => discoverInstallRoot({ execPath, isCompiled: true })).toThrow(
      /ERR_UPDATE_UNEXPECTED_LAYOUT[\s\S]*client bundle not found/,
    )
  })

  test('refuses a binary outside a bin directory', () => {
    const execPath = makeCompiledLayout(tempRoot, { binDirName: 'libexec' })
    expect(() => discoverInstallRoot({ execPath, isCompiled: true })).toThrow(
      /not a "bin" directory/,
    )
  })
})

describe('discoverInstallRoot (source run), table U row U4', () => {
  test('targets ~/.kawai/app/bin/kawai without layout requirements', () => {
    const home = path.join(tempRoot, 'home')
    const found = discoverInstallRoot({ isCompiled: false, homeDir: home, execPath: '/ignored/bun' })
    expect(found.compiled).toBe(false)
    expect(found.root).toBe(path.join(home, '.kawai', 'app'))
    expect(found.binPath).toBe(path.join(home, '.kawai', 'app', 'bin', 'kawai'))
    expect(found.binName).toBe('kawai')
    expect(found.livePaths).toEqual(['bin/kawai', 'dist/client'])
    // The parent of the install root exists after discovery; the install
    // itself is created only by the update action.
    expect(fs.existsSync(path.join(home, '.kawai'))).toBe(true)
    expect(fs.existsSync(found.root)).toBe(false)
    expect(fs.existsSync(path.join(home, '.agentboard'))).toBe(false)
  })
})

describe('platformSlug', () => {
  test('maps supported platforms to release asset slugs', () => {
    expect(platformSlug('darwin' as NodeJS.Platform, 'arm64')).toBe('darwin-arm64')
    expect(platformSlug('darwin' as NodeJS.Platform, 'x64')).toBe('darwin-x64')
    expect(platformSlug('linux' as NodeJS.Platform, 'x64')).toBe('linux-x64')
    expect(platformSlug('linux' as NodeJS.Platform, 'arm64')).toBe('linux-arm64')
    expect(platformSlug('win32' as NodeJS.Platform, 'x64')).toBeNull()
  })
})
