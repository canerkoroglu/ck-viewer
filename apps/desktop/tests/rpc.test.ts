import { describe, expect, it } from 'vitest'
import { RpcPeer, RpcError, type Endpoint } from '@shared/rpc'

function pair(): [Endpoint, Endpoint] {
  const a: ((m: unknown) => void)[] = []
  const b: ((m: unknown) => void)[] = []
  const clone = (m: unknown) => structuredClone(m)
  return [
    { post: (m) => queueMicrotask(() => b.forEach((cb) => cb(clone(m)))), listen: (cb) => void a.push(cb) },
    { post: (m) => queueMicrotask(() => a.forEach((cb) => cb(clone(m)))), listen: (cb) => void b.push(cb) }
  ]
}

describe('RpcPeer', () => {
  it('round-trips calls, typed errors, and events', async () => {
    const [ea, eb] = pair()
    const server = new RpcPeer(eb, {
      add: (p: unknown) => (p as { a: number; b: number }).a + (p as { a: number; b: number }).b,
      fail: () => {
        throw new RpcError('CONFLICT', 'nope')
      }
    })
    const client = new RpcPeer(ea)
    expect(await client.call('add', { a: 2, b: 3 })).toBe(5)
    await expect(client.call('fail')).rejects.toMatchObject({ code: 'CONFLICT', message: 'nope' })
    await expect(client.call('missing')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const got: unknown[] = []
    client.on('tick', (p) => got.push(p))
    server.emit('tick', { n: 1 })
    await new Promise((r) => setTimeout(r, 5))
    expect(got).toEqual([{ n: 1 }])
  })

  it('validates params before the handler and aborts on cancel', async () => {
    const [ea, eb] = pair()
    let aborted = false
    new RpcPeer(
      eb,
      {
        slow: (_p: unknown, ctx: { signal: AbortSignal }) =>
          new Promise((resolve) => {
            ctx.signal.addEventListener('abort', () => {
              aborted = true
              resolve(null)
            })
          })
      },
      {
        validate: (m, p) => {
          if (m === 'slow' && (p as { ok?: boolean }).ok !== true) throw new RpcError('VALIDATION', 'bad')
          return p
        }
      }
    )
    const client = new RpcPeer(ea)
    await expect(client.call('slow', { ok: false })).rejects.toMatchObject({ code: 'VALIDATION' })
    const ac = new AbortController()
    const p = client.call('slow', { ok: true }, { signal: ac.signal })
    setTimeout(() => ac.abort(), 5)
    await expect(p).rejects.toMatchObject({ code: 'CANCELLED' })
    await new Promise((r) => setTimeout(r, 5))
    expect(aborted).toBe(true)
  })
})
