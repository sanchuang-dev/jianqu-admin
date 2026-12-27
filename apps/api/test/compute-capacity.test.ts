import { describe, expect, it } from 'vitest'
import { Capacity, capacityReportSchema, type CapacityReport, type Mode, type Reservation } from '../src/compute/capacity.js'

const ready = () => true
function sample(fields: Partial<CapacityReport> = {}): CapacityReport {
  return {
    bootId: 'boot1', slots: 2, cpuCount: 4, freeMemoryMiB: 4096, freeDiskMiB: 1024,
    runningJobs: 0, activeStreams: 0, activeSync: 0, ...fields,
  }
}

describe('single-process compute reservations', () => {
  it('drains an in-flight stream, keeps other nodes eligible and waits for an idle report', () => {
    const pool = new Capacity()
    pool.heartbeat('A', sample())
    const stream = pool.reserve('stream', ready)!
    const barrier = pool.drain('A')
    expect(() => pool.drain('A')).toThrow()
    expect(pool.reserve('async', ready)).toBeUndefined()
    expect(barrier.idle()).toBe(false)
    pool.heartbeat('A', sample())
    expect(barrier.idle()).toBe(false)
    stream.release()
    pool.heartbeat('A', sample({ runningJobs: 1 }))
    expect(barrier.idle()).toBe(false)
    pool.heartbeat('B', sample())
    expect(pool.reserve('sync', ready)?.id).toBe('B')
    pool.heartbeat('A', sample())
    expect(barrier.idle()).toBe(true)
    pool.drop('A')
    pool.heartbeat('A', sample({ bootId: 'boot2' }))
    expect(barrier.idle()).toBe(false)
    expect(pool.reserve('sync', ready)).toBeUndefined()
    barrier.release()
    expect(pool.reserve('sync', ready)?.id).toBe('A')
  })

  it('bounds the authenticated report for the fixed executors', () => {
    expect(capacityReportSchema.parse(sample())).toEqual(sample())
    for (const change of [
      { slots: 3 }, { bootId: '  ' }, { activeSync: 2 }, { runningJobs: -1 },
      { activeStreams: 0.5 }, { cpuCount: 0 }, { freeMemoryMiB: NaN }, { freeDiskMiB: -1 }, { port: 22 },
    ]) expect(capacityReportSchema.safeParse({ ...sample(), ...change }).success).toBe(false)
  })

  it('atomically bounds a simultaneous mixed burst by both machine and executor', async () => {
    const pool = new Capacity()
    for (const id of ['A', 'B']) pool.heartbeat(id, sample())
    const modes: Mode[] = ['async', 'stream', 'sync']
    const claims = await Promise.all(Array.from({ length: 600 }, async (_, i) => {
      await Promise.resolve()
      const mode = modes[i % modes.length]!
      const ticket = pool.reserve(mode, ready)
      return ticket && { mode, id: ticket.id }
    }))
    expect(claims.filter(Boolean)).toHaveLength(4)
    for (const id of ['A', 'B']) {
      const services = claims.filter(row => row?.id === id).map(row => row?.mode)
      expect(services).toHaveLength(2)
      expect(new Set(services).size).toBe(2)
    }
  })

  it('turns equal nodes fairly per mode and leaves real-time capacity for a mixed workload', () => {
    const pool = new Capacity()
    for (const id of ['A', 'B']) pool.heartbeat(id, sample())
    const byNode = { A: 0, B: 0 }
    for (let i = 0; i < 100; i++) {
      const ticket = pool.reserve('async', ready)!
      byNode[ticket.id as keyof typeof byNode]++
      ticket.release()
      const live = pool.reserve('stream', ready)!
      live.release()
    }
    expect(byNode).toEqual({ A: 50, B: 50 })
    const first = pool.reserve('async', ready)!
    const second = pool.reserve('async', ready)!
    expect(first.id).not.toBe(second.id)
    expect(pool.reserve('async', ready)).toBeUndefined()
    expect(pool.reserve('sync', ready)).toBeDefined()
    expect(pool.reserve('stream', ready)).toBeDefined()
    expect(pool.reserve('sync', ready)).toBeUndefined()
  })

  it('prefers warm services, then lower pressure and excludes unhealthy mappings', () => {
    const pool = new Capacity()
    pool.heartbeat('cold', sample({ warm: [], services: ['sync'] }))
    pool.heartbeat('hot', sample({ warm: ['sync'], runningJobs: 1 }))
    expect(pool.reserve('sync', ready)?.id).toBe('hot')
    expect(pool.reserve('sync', id => id !== 'cold')).toBeUndefined()
    expect(pool.reserve('stream', ready)).toBeUndefined()
    expect(pool.reserve('sync', ready)?.id).toBe('cold')
    pool.heartbeat('C', sample({ activeStreams: 1 }))
    pool.heartbeat('D', sample())
    expect(pool.reserve('sync', ready)?.id).toBe('D')
  })

  it('reserves one-slot machines for real-time calls, even when they are warm', () => {
    const pool = new Capacity()
    pool.heartbeat('single', sample({ slots: 1 }))
    expect(pool.reserve('async', ready)).toBeUndefined()
    expect(pool.reserve('stream', ready)?.id).toBe('single')
    expect(pool.reserve('sync', ready)).toBeUndefined()
  })

  it('checks CPU, disk and memory and does not charge resident work twice', () => {
    const pool = new Capacity()
    for (const change of [{ freeMemoryMiB: 1535 }, { freeDiskMiB: 63 }, { cpuCount: 1 }]) {
      pool.heartbeat('A', sample(change))
      expect(pool.reserve('async', ready)).toBeUndefined()
    }
    pool.heartbeat('A', sample({ freeMemoryMiB: 1536, freeDiskMiB: 64 }))
    const first = pool.reserve('async', ready)!
    expect(pool.reserve('stream', ready)).toBeUndefined()
    pool.heartbeat('A', sample({ freeMemoryMiB: 1028, runningJobs: 1 }))
    expect(pool.reserve('sync', ready)).toBeUndefined()
    expect(pool.reserve('stream', ready)?.id).toBe('A')
    first.release()
    pool.heartbeat('A', sample({ activeStreams: 1, cpuCount: 2 }))
    expect(pool.reserve('async', ready)).toBeUndefined()
  })

  it('requires a matching free GPU and exclusive GPU admission without consuming both host slots', () => {
    const pool = new Capacity()
    const request = { model: 'test', memoryMiB: 2048 }
    const gpu = { model: 'test', freeMemoryMiB: 2048, busy: false }
    for (const card of [undefined, { ...gpu, busy: true }, { ...gpu, model: 'other' }, { ...gpu, freeMemoryMiB: 2047 }]) {
      pool.heartbeat('A', sample({ gpu: card }))
      expect(pool.reserve('stream', ready, request)).toBeUndefined()
    }
    pool.heartbeat('A', sample({ gpu }))
    expect(pool.reserve('stream', ready, request)?.id).toBe('A')
    expect(pool.reserve('sync', ready, request)).toBeUndefined()
    expect(pool.reserve('sync', ready)?.id).toBe('A')
  })

  it('holds unknown outcomes until an idle report and fences callbacks from the previous request', () => {
    const pool = new Capacity()
    pool.heartbeat('A', sample())
    const stream = pool.reserve('stream', ready)!
    stream.uncertain()
    stream.release()
    expect(pool.reserve('stream', ready)).toBeUndefined()
    pool.heartbeat('A', sample({ activeStreams: 1 }))
    expect(pool.reserve('stream', ready)).toBeUndefined()
    pool.heartbeat('A', sample())
    const replacement = pool.reserve('stream', ready)!
    stream.release()
    expect(pool.reserve('stream', ready)).toBeUndefined()
    replacement.release()
    expect(pool.reserve('stream', ready)?.id).toBe('A')
  })

  it('fences offline and stale reports; a new boot must still account for existing work', () => {
    let now = 0
    const pool = new Capacity(() => now)
    pool.heartbeat('A', sample())
    const old = pool.reserve('async', ready)!
    now += 6000
    expect(pool.reserve('sync', ready)).toBeUndefined()
    pool.drop('A')
    pool.heartbeat('A', sample({ bootId: 'boot2', runningJobs: 1 }))
    expect(pool.reserve('async', ready)).toBeUndefined()
    pool.heartbeat('A', sample({ bootId: 'boot2' }))
    const current = pool.reserve('async', ready)!
    expect(current.bootId).toBe('boot2')
    old.release()
    expect(pool.reserve('async', ready)).toBeUndefined()
    pool.drop('A')
    expect(pool.reserve('stream', ready)).toBeUndefined()
    pool.heartbeat('A', sample({ bootId: 'boot2', runningJobs: 1 }))
    current.release()
    expect(pool.reserve('async', ready)).toBeUndefined()
  })

  it('never exceeds either node budget over repeated acquisition, release and heartbeat races', () => {
    const pool = new Capacity()
    const held = new Map<Reservation, Mode>()
    const kinds: Mode[] = ['async', 'sync', 'stream']
    for (let i = 0; i < 1200; i++) {
      for (const id of ['A', 'B']) pool.heartbeat(id, sample())
      const mode = kinds[i % 3]!
      const ticket = pool.reserve(mode, ready)
      if (ticket) {
        const active = [...held].filter(([entry]) => entry.id === ticket.id)
        expect(active.length).toBeLessThan(2)
        expect(active.some(([, running]) => running === mode)).toBe(false)
        held.set(ticket, mode)
      }
      if (i % 3 === 0) {
        const oldest = held.keys().next().value!
        oldest.release()
        held.delete(oldest)
      }
    }
    expect(held.size).toBe(4)
  })
})
