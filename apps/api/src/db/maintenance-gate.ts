import { mkdirSync, realpathSync, rmdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

/**
 * Serialize database startup/migration and maintenance, not normal requests.
 * A crashed owner leaves a fail-closed gate; an operator must verify quiescence
 * before removing it. Never guess ownership using container-local PIDs.
 */
export function acquireDatabaseGate(path: string): () => void {
  let canonical: string
  try { canonical = realpathSync(path) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    canonical = join(realpathSync(dirname(path)), basename(path))
  }
  const gate = canonical + '.maintenance-lock'
  try { mkdirSync(gate, { mode: 0o700 }) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Database startup or maintenance gate is held: ' + gate, { cause: error })
    throw error
  }
  return () => rmdirSync(gate)
}
