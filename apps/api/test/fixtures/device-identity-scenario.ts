import { randomUUID, createHash } from 'node:crypto'
import { loadConfig } from '../../src/config.js'
import { openDatabase } from '../../src/db/client.js'

const client = await openDatabase(loadConfig())
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
try {
  const now = Date.now(), active = randomUUID(), pending = randomUUID(), consumed = randomUUID(), unused = randomUUID()
  await client.batch([
    { sql: "INSERT INTO devices VALUES (?,?,'active fixture','enabled',1,?,?)", args: [active,'FIX-A',now,now] },
    { sql: "INSERT INTO devices VALUES (?,?,'pending fixture','enabled',1,?,?)", args: [pending,'FIX-B',now,now] },
    { sql: 'INSERT INTO device_pairing_codes (id,device_id,code_hash,issued_at,expires_at,consumed_at) VALUES (?,?,?,?,?,?)', args: [consumed,active,digest(randomUUID()),now,now+600000,now] },
    { sql: 'INSERT INTO device_credentials (token_hash,device_id,pairing_code_id,installation_id,issued_at) VALUES (?,?,?,?,?)', args: [digest(randomUUID()),active,consumed,randomUUID(),now] },
    { sql: 'INSERT INTO device_pairing_codes (id,device_id,code_hash,issued_at,expires_at) VALUES (?,?,?,?,?)', args: [unused,pending,digest(randomUUID()),now,now+600000] },
  ], 'write')
} finally { client.close() }
