// CMP-08 only. BCM must be stopped; the lab owns this disposable JetStream server.
import assert from 'node:assert/strict'
import { connect } from '@nats-io/transport-node'
import { jetstream } from '@nats-io/jetstream'

const jobId = process.argv[2]
const { COMPUTE_NATS_PORT: port, COMPUTE_NATS_TOKEN: token } = process.env
assert.match(jobId, /^[a-zA-Z0-9_-]{1,128}$/)
assert.ok(/^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535)
assert.ok(/^[0-9a-f]{64}$/.test(token), 'Invalid lab credentials')
const connection = await connect({
  servers: '127.0.0.1:' + port, token, reconnect: false, timeout: 3000,
})
try {
  const js = jetstream(connection)
  const consumer = await js.consumers.get('COMPUTE_LAB', 'windows-v2')
  const payload = { jobId, dispatchSeq: 1 }
  const subject = 'compute.jobs.sample'
  const published = await js.publish(subject, Buffer.from(JSON.stringify(payload)))
  assert.equal(published.stream, 'COMPUTE_LAB')
  assert.ok(!published.duplicate, 'JetStream suppressed the duplicate notification')
  const message = await consumer.next({ expires: 5000 })
  assert.ok(message, 'Consumer did not receive the injected notification')
  assert.equal(message.subject, subject)
  assert.equal(message.seq, published.seq)
  assert.equal(message.redelivered, false)
  assert.deepEqual(message.json(), payload)
  message.nak()
  // Flush before the orchestrator restarts BCM. Its duplicate ACK proves redelivery.
  await connection.flush()
  console.log(JSON.stringify({ check: 'nak', jobId, stream: published.stream, seq: message.seq }))
} finally {
  await connection.close()
}
