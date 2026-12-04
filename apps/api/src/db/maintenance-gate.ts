import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * Serialize database startup/migration and maintenance, not normal requests.
 * A crashed owner leaves a fail-closed gate; an operator must verify quiescence
 * before removing it. Never guess ownership using container-local PIDs.
 */
function canonicalDatabasePath(path: string): string {
  let canonical: string
  try { canonical = realpathSync(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    canonical = join(realpathSync(dirname(path)), basename(path))
  }
  return canonical
}

export function acquireDatabaseGate(path: string): () => void {
  const gate = canonicalDatabasePath(path) + '.maintenance-lock'
  try { mkdirSync(gate, { mode: 0o700 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Database startup or maintenance gate is held: ' + gate, { cause: error })
    throw error
  }
  return () => rmdirSync(gate)
}

/** Register a live libSQL client while the startup/maintenance gate is held.
 * POSIX locks are process scoped; SQLite journal switching alone does not
 * prove that another client in the same process is closed. Markers also
 * protect across processes/containers sharing the database directory. */
export function registerDatabaseClient(path: string): () => void {
  const directory = canonicalDatabasePath(path) + '.active-clients'
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const marker = mkdtempSync(join(directory, 'client-'))
  return () => rmdirSync(marker)
}

/** Caller holds the maintenance gate: startup cannot register concurrently. */
export function assertNoActiveDatabaseClients(path: string) {
  let clients: string[]
  try { clients = readdirSync(canonicalDatabasePath(path) + '.active-clients') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  if (clients.length) throw new Error('Database is busy; stop all database users and verify quiescence before clearing any stale client markers')
}
