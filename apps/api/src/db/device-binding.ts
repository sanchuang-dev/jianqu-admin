import type { Client } from '@libsql/client'
import type { Config } from '../config.js'

export type DeviceBinding = NonNullable<Config['deviceBinding']>

/** The deployment identity belongs to the DB, not to a request or NODE_ENV. */
export function assertDeviceBinding(expected: DeviceBinding | null, actual: { environment: unknown; deployment_id: unknown } | undefined) {
  if (expected === null && actual === undefined) return
  if (!expected || !actual || expected.environment !== actual.environment || expected.deploymentId !== actual.deployment_id) {
    throw new Error('Device database binding mismatch; use the dedicated deployment database')
  }
}

export async function verifyDeviceBinding(client: Client, config: Config) {
  const table = await client.execute("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='device_database_binding'")
  const row = table.rows.length ? (await client.execute('SELECT environment,deployment_id FROM device_database_binding WHERE singleton=1')).rows[0] : undefined
  assertDeviceBinding(config.deviceBinding, row ? { environment: row.environment, deployment_id: row.deployment_id } : undefined)
}

export async function initializeDeviceBinding(client: Client, config: Config) {
  const binding = config.deviceBinding
  if (binding) await client.execute({ sql: 'INSERT INTO device_database_binding(singleton,environment,deployment_id) VALUES (1,?,?)', args: [binding.environment,binding.deploymentId] })
  await verifyDeviceBinding(client, config)
}
