// openWatch.ts - Record every open of the given files, by any process, while
// the watch runs (Linux inotify `IN_OPEN` through libc over bun:ffi). The
// data-home refusal tests use it to prove a refused start never opened a
// database, even an open whose failure the code swallowed (note-a1d0727b):
// file bytes alone prove only the footprint. Throws where inotify is not
// available, so a caller never mistakes "could not watch" for "not opened".
import { dlopen, FFIType, ptr } from 'bun:ffi'

const IN_OPEN = 0x20
const IN_NONBLOCK = 0o4000
const EVENT_HEADER = 16

export interface OpenWatch {
  /** The watched files opened since the watch began, in event order (repeats kept). */
  opened(): string[]
  close(): void
}

export function watchOpens(files: readonly string[]): OpenWatch {
  if (process.platform !== 'linux') throw new Error(`watchOpens needs Linux inotify, not ${process.platform}`)
  const libc = dlopen('libc.so.6', {
    inotify_init1: { args: [FFIType.i32], returns: FFIType.i32 },
    inotify_add_watch: { args: [FFIType.i32, FFIType.cstring, FFIType.u32], returns: FFIType.i32 },
    read: { args: [FFIType.i32, FFIType.ptr, FFIType.u64], returns: FFIType.i64 },
    close: { args: [FFIType.i32], returns: FFIType.i32 },
  })
  const fd = libc.symbols.inotify_init1(IN_NONBLOCK)
  if (fd < 0) {
    libc.close()
    throw new Error('inotify_init1 failed')
  }
  const byWatch = new Map<number, string>()
  for (const file of files) {
    const wd = libc.symbols.inotify_add_watch(fd, ptr(Buffer.from(`${file}\0`)), IN_OPEN)
    if (wd < 0) {
      libc.symbols.close(fd)
      libc.close()
      throw new Error(`inotify_add_watch failed for ${file}`)
    }
    byWatch.set(wd, file)
  }
  const seen: string[] = []
  const buffer = new Uint8Array(64 * 1024)
  const drain = () => {
    for (;;) {
      const count = Number(libc.symbols.read(fd, ptr(buffer), buffer.length))
      if (count <= 0) return
      const view = new DataView(buffer.buffer, 0, count)
      for (let offset = 0; offset + EVENT_HEADER <= count;) {
        const wd = view.getInt32(offset, true)
        const mask = view.getUint32(offset + 4, true)
        const nameLength = view.getUint32(offset + 12, true)
        if ((mask & IN_OPEN) !== 0 && byWatch.has(wd)) seen.push(byWatch.get(wd)!)
        offset += EVENT_HEADER + nameLength
      }
    }
  }
  return {
    opened() {
      drain()
      return [...seen]
    },
    close() {
      drain()
      libc.symbols.close(fd)
      libc.close()
    },
  }
}
