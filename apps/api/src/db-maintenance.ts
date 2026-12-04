import { parseArgs } from 'node:util'
import { loadConfig } from './config.js'
import { backupDatabase, restoreDatabase } from './db/maintenance.js'

const command = process.argv[2]
const help = [
  'db:backup [--output <absolute backup directory>]',
  'db:restore --from <absolute backup bundle> --offline --confirm <absolute DATABASE_PATH>',
  'Stop all API instances, CLI writers and external database tools before restore.',
].join('\n')

try {
  if (command !== 'backup' && command !== 'restore') throw new Error(help)
  const { values } = parseArgs({
    args: process.argv.slice(3),
    options: command === 'backup'
      ? { output: { type: 'string' }, help: { type: 'boolean' } }
      : { from: { type: 'string' }, confirm: { type: 'string' }, offline: { type: 'boolean' }, help: { type: 'boolean' } },
  })
  if (values.help) console.log(help)
  else {
    const config = loadConfig()
    if (command === 'backup') {
      const output = typeof values.output === 'string' ? values.output : undefined
      const result = await backupDatabase(config, output)
      console.log(JSON.stringify({ event: 'database.backup.verified', ...result }, null, 2))
    } else {
      if (typeof values.from !== 'string' || typeof values.confirm !== 'string' || values.offline !== true) throw new Error(help)
      const result = await restoreDatabase(config, { from: values.from, confirm: values.confirm, offline: true })
      console.log(JSON.stringify({ event: 'database.restore.completed', ...result }, null, 2))
      console.log('Verify the intended release and restart the API explicitly; all restored sessions were revoked.')
    }
  }
} catch (error) {
  for (let cause: unknown = error, depth = 0; cause instanceof Error && depth < 3; cause = cause.cause, depth++) console.error(cause.message)
  process.exitCode = 1
}
