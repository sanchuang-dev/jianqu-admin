import { createClient } from '@libsql/client'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { databaseFor, migrateDatabase } from '../src/db/client.js'

it('PAY-01 upgrades an actual 0006 database without losing prior payments or leases', async () => {
  if (!process.env.STARTER_TEST_DIR) throw new Error('Use isolated test runner')
  const root = mkdtempSync(join(process.env.STARTER_TEST_DIR, 'native-migration-'))
  const source = fileURLToPath(new URL('../db/migrations/', import.meta.url))
  const old = join(root, 'old')
  mkdirSync(join(old, 'meta'), { recursive: true })
  const journal = JSON.parse(readFileSync(join(source, 'meta/_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[]
  }
  journal.entries = journal.entries.filter(e => e.idx <= 6)
  expect(journal.entries.at(-1)?.tag).toBe('0006_rental_orders')
  for (const e of journal.entries) copyFileSync(join(source, e.tag + '.sql'), join(old, e.tag + '.sql'))
  writeFileSync(join(old, 'meta/_journal.json'), JSON.stringify(journal))
  const client = createClient({ url: pathToFileURL(join(root, 'upgrade.sqlite')).href, concurrency: 1 })
  try {
    await client.execute('PRAGMA foreign_keys = ON')
    await migrate(databaseFor(client), { migrationsFolder: old })
    const ids = Array.from({ length: 7 }, () => randomUUID())
    const [device, plan, order, intent, event, lease, grant] = ids
    await client.execute({ sql: "INSERT INTO devices(id,asset_code,display_name,created_at,updated_at) VALUES(?,'OLD-01','Old',1000,1000)", args: [device!] })
    await client.execute({ sql: "INSERT INTO rental_plans(id,code,name,term_months,amount_cents,status,created_at,updated_at) VALUES(?,'OLD','Old',1,18000,'published',1000,1000)", args: [plan!] })
    await client.execute({ sql: "INSERT INTO rental_orders(id,device_id,plan_id,plan_version,plan_name,term_months,amount_cents,currency,idempotency_key,order_state,payment_state,fulfillment_state,expires_at,created_at,updated_at,paid_at,fulfilled_at,closed_at) VALUES(?,?,?,1,'Old',1,18000,'CNY','old-fixture','closed','paid','fulfilled',9000,1000,2000,2000,2000,2000)", args: [order!,device!,plan!] })
    await client.execute({ sql: "INSERT INTO payment_intents(id,order_id,channel,amount_cents,currency,state,created_at,expires_at,succeeded_at) VALUES(?,?,'simulated_test',18000,'CNY','succeeded',1000,9000,2000)", args: [intent!,order!] })
    await client.execute({ sql: "INSERT INTO payment_events(id,intent_id,event_key,amount_cents,outcome,created_at) VALUES(?,?,?,18000,'confirmed',2000)", args: [event!,intent!,'simulated:'+intent!] })
    await client.execute({ sql: "INSERT INTO rental_leases(id,device_id,order_id,starts_at,ends_at,term_months,term_policy,created_at) VALUES(?,?,?,2000,2592002000,1,'test_30_day_month',2000)", args: [lease!,device!,order!] })
    await client.execute({ sql: "INSERT INTO lease_grants(id,lease_id,order_id,device_id,created_at) VALUES(?,?,?,?,2000)", args: [grant!,lease!,order!,device!] })
    const tables = ['rental_orders','payment_events','rental_leases','lease_grants']
    const before = await Promise.all(tables.map(t => client.execute('SELECT * FROM '+t).then(x => x.rows)))
    await migrateDatabase(client)
    await migrateDatabase(client)
    for (const [i,t] of tables.entries()) expect((await client.execute('SELECT * FROM '+t)).rows).toEqual(before[i])
    expect((await client.execute('SELECT * FROM payment_intents')).rows[0]).toMatchObject({
      id: intent, order_id: order, channel: 'simulated_test', amount_cents: 18000, state: 'succeeded', succeeded_at: 2000,
      code_url: null, merchant_app_id: null, merchant_id: null, out_trade_no: null, provider_transaction_id: null, provider_state: null,
    })
    expect((await client.execute('PRAGMA foreign_key_check')).rows).toEqual([])
    expect((await client.execute('PRAGMA foreign_keys')).rows[0]?.foreign_keys).toBe(1)
  } finally { client.close() }
}, 30000)
