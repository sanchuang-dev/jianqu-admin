import { seedConfig, seedDevelopment } from './seed.js'
import { openDatabase, databaseFor } from '../src/db/client.js'
try {
  const config = seedConfig()
  const client = await openDatabase(config)
  try {
    const results = await seedDevelopment(databaseFor(client))
    for (const result of results) console.log(result.username + ': ' + (result.ready ? 'ready' : 'existing account preserved; default credentials not guaranteed'))
    if (results.some(result => !result.ready)) process.exitCode = 1
    console.log('Development sample records initialized; existing rows preserved.')
  } finally { client.close() }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Seed failed')
  process.exitCode = 1
}
