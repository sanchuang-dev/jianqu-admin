import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { Writable } from 'node:stream'
import { loadConfig } from './config.js'
import { databaseFor, openDatabase } from './db/client.js'
import { bootstrapAdmin } from './auth/bootstrap.js'
const command = process.argv[2]
if (command !== 'migrate' && command !== 'bootstrap-admin') throw new Error('Expected migrate or bootstrap-admin')
if (command === 'bootstrap-admin' && !stdin.isTTY) throw new Error('Administrator bootstrap requires an interactive terminal')
const client = await openDatabase(loadConfig())
try {
  if (command === 'migrate') stdout.write('Migrations applied.\n')
  else {
    let muted = false
    const output = new Writable({ write(chunk, _encoding, done) { if (!muted) stdout.write(chunk); done() } })
    const rl = createInterface({ input: stdin, output, terminal: true })
    try {
      const username = await rl.question('Administrator username: ')
      stdout.write('Password (12+ characters, hidden): ')
      muted = true
      const password = await rl.question('')
      stdout.write('\nConfirm password (hidden): ')
      const confirm = await rl.question('')
      muted = false
      stdout.write('\n')
      if (password !== confirm) throw new Error('Passwords do not match')
      const user = await bootstrapAdmin(databaseFor(client), { username, password })
      stdout.write('Administrator created: ' + user.username + '\n')
    } finally { rl.close() }
  }
} catch {
  process.stderr.write('Operation refused or failed. Check input, database and whether accounts already exist.\n')
  process.exitCode = 1
} finally { client.close() }
