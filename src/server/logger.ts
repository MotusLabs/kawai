// Structured logger using pino
// Configure via env vars:
//   LOG_LEVEL: debug | info | warn | error (default: info)
//   LOG_FILE: path to log file (optional, enables file logging)
//
// Deferred file sink (rename-agentboard-to-kawai Decision 2, "Deferred log
// sink", task 3.7): the logger writes to the console from load, and its file
// opens only when `openLogFile()` is called, which `startServer` does once
// the data home has resolved and was not refused. Lines logged earlier wait
// in a bounded buffer and are written first when the file opens; overflow is
// counted and reported in the file. A refused start never opens the file, so
// it creates no log at a recorded move's source (H12a, H13a, H14, H15) and
// its message goes to stderr alone.

import path from 'node:path'
import pino from 'pino'
import { config } from './config'

type LogData = Record<string, unknown>
type LogLevel = 'debug' | 'info' | 'warn' | 'error'

// Resolve log level from env or config, with fallback
// Env var takes precedence over config
function getLogLevel(): LogLevel {
  const level = process.env.LOG_LEVEL?.toLowerCase() ?? config?.logLevel
  if (level === 'debug' || level === 'info' || level === 'warn' || level === 'error') {
    return level
  }
  return 'info'
}

// Resolve log file from env or config, expanding ~ to home dir
// Env var takes precedence over config
function getLogFile(): string {
  const logFile = process.env.LOG_FILE ?? config?.logFile ?? ''
  if (logFile.startsWith('~/')) {
    const home = process.env.HOME || process.env.USERPROFILE || ''
    return path.join(home, logFile.slice(2))
  }
  return logFile
}

/** Lines kept before the file opens; later ones are counted and dropped. */
export const MAX_BUFFERED_LINES = 1000

type FileDestination = pino.DestinationStream & { flushSync?: () => void; end?: () => void }

/**
 * The file half of the logger: buffers until `open`, then writes through.
 * `target` is the file the configuration named (empty when none), fixed at load.
 */
function deferredFile(target: string) {
  let destination: FileDestination | null = null
  let buffered: string[] = []
  let dropped = 0
  return {
    path: target,
    stream: {
      write(line: string): void {
        if (destination) destination.write(line)
        else if (buffered.length < MAX_BUFFERED_LINES) buffered.push(line)
        else dropped += 1
      },
      flushSync(): void {
        destination?.flushSync?.()
      },
    },
    isOpen: () => destination !== null,
    /** Open the file once, write the buffered lines in order, and return how many were dropped. */
    open(): number {
      if (destination || !target) return 0
      destination = pino.destination({ dest: target, sync: true, mkdir: true }) as FileDestination
      for (const line of buffered) destination.write(line)
      buffered = []
      const lost = dropped
      dropped = 0
      return lost
    },
    close(): void {
      destination?.flushSync?.()
      destination?.end?.()
      destination = null
      buffered = []
      dropped = 0
    },
  }
}

const PRETTY_OPTIONS = {
  colorize: true,
  translateTime: 'SYS:standard',
  ignore: 'pid,hostname',
}

function hasPinoPretty(): boolean {
  try {
    require.resolve('pino-pretty')
    return true
  } catch {
    return false
  }
}

/** The console stream: pino-pretty where it loads, else JSON on stdout. */
function consoleStream(canPretty: boolean): pino.DestinationStream {
  if (canPretty) {
    try {
      return pino.transport({ target: 'pino-pretty', options: PRETTY_OPTIONS })
    } catch { /* compiled binary: no worker transports */ }
  }
  return pino.destination({ dest: 1, sync: true })
}

const BASE_OPTIONS = {
  base: {},                              // strip pid, hostname
  timestamp: pino.stdTimeFunctions.isoTime, // ISO 8601 instead of epoch ms
}

function createLogger(file: ReturnType<typeof deferredFile>): pino.Logger {
  const logLevel = getLogLevel()
  const streams: pino.StreamEntry[] = [{ level: logLevel, stream: consoleStream(hasPinoPretty()) }]
  if (file.path) streams.push({ level: logLevel, stream: file.stream })
  return pino({ ...BASE_OPTIONS, level: logLevel }, pino.multistream(streams))
}

// Dev mode (NODE_ENV not production, pino-pretty present) writes a file only
// when LOG_FILE is set explicitly, to avoid noisy file logging; otherwise the
// configured file (LOG_FILE, else the data home's log) is used.
function fileTarget(): string {
  const isDev = process.env.NODE_ENV !== 'production'
  if (isDev && hasPinoPretty() && !process.env.LOG_FILE) return ''
  return getLogFile()
}

const file = deferredFile(fileTarget())
const pinoLogger: pino.Logger = createLogger(file)

/** Resolved log level — exposed so server-config can send it to the client. */
export const logLevel: LogLevel = getLogLevel()

/**
 * Open the file sink once the data home is settled (`startServer` after the
 * refusal check). Buffered lines go first; a count of dropped ones follows.
 * A no-op when no file is configured or it is already open.
 */
export function openLogFile(): void {
  if (file.isOpen()) return
  const dropped = file.open()
  if (dropped > 0) pinoLogger.warn({ event: 'log_buffer_overflow', dropped, kept: MAX_BUFFERED_LINES })
}

/** Whether the file sink is open (tests and diagnostics). */
export function logFileOpen(): boolean {
  return file.isOpen()
}

// Flush pending logs
// Call before process.exit() to ensure logs are written
export function flushLogger(): void {
  pinoLogger.flush()
  file.stream.flushSync()
}

// Close logger and release resources (for tests)
export function closeLogger(): void {
  flushLogger()
  file.close()
}

// Wrapper to maintain existing API: logger.info('event_name', { data })
// Pino's native API is logger.info({ data }, 'message'), so we adapt
// Note: { ...data, event } ensures event field isn't overwritten by data
export const logger = {
  debug: (event: string, data?: LogData) => pinoLogger.debug({ ...data, event }),
  info: (event: string, data?: LogData) => pinoLogger.info({ ...data, event }),
  warn: (event: string, data?: LogData) => pinoLogger.warn({ ...data, event }),
  error: (event: string, data?: LogData) => pinoLogger.error({ ...data, event }),
}
