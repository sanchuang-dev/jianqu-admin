import { createServer } from 'node:net'
import ports from '../dev-ports.json' with { type: 'json' }
for (const [name, port] of Object.entries(ports)) {
  const server = createServer()
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => server.close(resolve))
    })
    console.log(name + ': ' + port + ' available')
  } catch (error) {
    throw new Error(name + ' port ' + port + ' unavailable', { cause: error })
  }
}
