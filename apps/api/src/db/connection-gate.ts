/**
 * libSQL local clients reject ordinary execute/batch calls while an interactive
 * transaction is active (TRANSACTION_ACTIVE). Ordinary requests can share the
 * connection as before; interactive device operations take an exclusive turn.
 * This is a connection gate, not a substitute for DB transactions/constraints.
 */
export function connectionGate() {
  let barrier = Promise.resolve()
  const shared = new Set<Promise<void>>()
  return async function run<T>(exclusive: boolean, operation: () => Promise<T>): Promise<T> {
    const before = barrier
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    const preceding = exclusive ? [...shared] : []
    if (exclusive) {
      shared.clear()
      barrier = done
    } else shared.add(done)
    try {
      await before
      if (exclusive) await Promise.all(preceding)
      return await operation()
    } finally {
      shared.delete(done)
      finish()
    }
  }
}
