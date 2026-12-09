// Server entry point. Importing this module boots the server: startServer()
// in ./bootstrap is the composition root that constructs every subsystem and
// opens Bun.serve (boot-on-import is kept so `bun src/server/index.ts` and
// the isolated harness's cache-busting re-import both start a fresh server;
// split-server-index design D1).
//
// The same executable also runs the interval backup's two child roles
// (background-interval-backups D1, D7): `KAWAI_DB_BACKUP_CHILD=supervisor` or
// `=copier` loads only that role. The specifiers are literal so a compiled
// binary bundles them; the branches not taken are never evaluated. Any other
// value starts the server as before.
const role = process.env.KAWAI_DB_BACKUP_CHILD
if (role === 'supervisor') await import('./dbSafety/backupSupervisor')
else if (role === 'copier') await import('./dbSafety/backupCopier')
else (await import('./bootstrap')).startServer()

export {}
