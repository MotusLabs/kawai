// devTls.ts - The dev server's TLS pem pair (rename-agentboard-to-kawai task
// 3.8): `~/.kawai/tls-cert.pem` and `tls-key.pem`, else the legacy
// `~/.agentboard` pair while that home is not yet migrated (the server moves
// both files with the rest of the home on its first default start). A pair
// counts only when both files exist; an unreadable pair means plain HTTP.
import fs from 'node:fs'
import path from 'node:path'

export function devTlsFiles(homeDir: string | undefined, exists: (file: string) => boolean = fs.existsSync): { cert: string; key: string } | null {
  if (!homeDir) return null
  for (const dir of ['.kawai', '.agentboard']) {
    const cert = path.join(homeDir, dir, 'tls-cert.pem')
    const key = path.join(homeDir, dir, 'tls-key.pem')
    if (exists(cert) && exists(key)) return { cert, key }
  }
  return null
}

/** The pair's bytes for Vite's `server.https`, or undefined for plain HTTP. */
export function devHttpsOptions(homeDir: string | undefined): { cert: Buffer; key: Buffer } | undefined {
  const files = devTlsFiles(homeDir)
  if (!files) return undefined
  try {
    return { cert: fs.readFileSync(files.cert), key: fs.readFileSync(files.key) }
  } catch {
    // Fall back to HTTP when local certs are unreadable/invalid.
    return undefined
  }
}
