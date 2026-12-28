import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { addProgress, newProgress } from '../src/modules/winter/progress'
import { api, app, createUser, resetState, type TestUser } from './helpers'

beforeAll(resetState)

const root = async (method: string, path: string, user?: TestUser, body?: unknown) => {
  const res = await app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: { ...(user && { authorization: `Bearer ${user.token}` }), ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
  )
  return { status: res.status, body: (await res.json()) as any }
}

describe('winter: the page api', () => {
  test('the portal points at /newyear', async () => {
    const { body } = await api('GET', '/v1/portal')
    expect(body.active).toBe(true)
    expect(body.url).toMatch(/\/newyear$/)
  })

  test('status, ticket and house answers', async () => {
    const user = await createUser()
    expect((await root('GET', '/newyear/api/status')).status).toBe(401)
    const status = await root('GET', '/newyear/api/status', user)
    expect(status.body).toMatchObject({ active: true, id: user.id })
    const ticket = await root('POST', '/newyear/api/ticket', user)
    expect(ticket.body).toMatchObject({ id: user.id })
    expect(typeof ticket.body.token).toBe('string')
    expect((await root('POST', '/newyear/api/house', user, { kind: 'entrance', step: 0 })).body).toEqual({ delay: 0 })
    expect((await root('POST', '/newyear/api/house', user, { kind: 'trail' })).body).toMatchObject({ completed: [] })
    expect((await root('POST', '/newyear/api/house', user, { kind: 'badges', ids: [user.id] })).body).toEqual({ list: [] })
    expect(typeof (await root('POST', '/newyear/api/house', user, { kind: 'card', owner: user.id })).body.error).toBe('string')
  })
})

describe('winter: progress', () => {
  test('catches, hits and achievements', () => {
    const p = newProgress()
    expect(addProgress(p, { kind: 'catch', catch: { kind: 'fish', name: 'Щука', cm: 70 } })).toEqual(['first-fish', 'pike'])
    expect(addProgress(p, { kind: 'catch', catch: { kind: 'fish', name: 'Щука', cm: 500 } })).toBeNull()
    for (let i = 0; i < 9; i++) addProgress(p, { kind: 'hit' })
    expect(addProgress(p, { kind: 'hit' })).toEqual(['sniper'])
    expect(addProgress(p, { kind: 'nope' })).toBeNull()
    expect(p.fish).toBe(1)
  })
})

describe('winter: the game socket', () => {
  let server: ReturnType<typeof app.listen> | undefined
  let base = ''
  beforeAll(() => {
    server = app.listen({ port: 0, hostname: '127.0.0.1' })
    base = `ws://127.0.0.1:${server.server!.port}/newyear/ws`
  })
  afterAll(() => server?.stop(true))

  const waitFor = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await Bun.sleep(20)
    expect(check()).toBe(true)
  }

  async function connect(user: TestUser, token?: string) {
    token ??= (await root('POST', '/newyear/api/ticket', user)).body.token
    const socket = new WebSocket(base)
    const frames: any[] = []
    socket.addEventListener('message', (e) => frames.push(JSON.parse(String(e.data))))
    await new Promise((resolve) => socket.addEventListener('open', resolve))
    socket.send(JSON.stringify({ t: 'hello', name: 'x', look: null, itdId: null, motion: 3, token }))
    const send = (m: unknown) => socket.send(JSON.stringify(m))
    const last = (t: string) => frames.findLast((f) => f.t === t)
    return { socket, frames, send, last }
  }

  test('a used ticket is refused', async () => {
    const user = await createUser()
    const { body } = await root('POST', '/newyear/api/ticket', user)
    const first = await connect(user, body.token)
    await waitFor(() => !!first.last('welcome'))
    const second = await connect(user, body.token)
    await waitFor(() => second.last('error')?.code === 'unauthorized')
    first.socket.close()
  })

  test('two players meet, walk, talk and play', async () => {
    const [alice, bob] = [await createUser(), await createUser()]
    const a = await connect(alice)
    await waitFor(() => !!a.last('welcome'))
    a.send({ t: 'join', join: { mode: 'create' } })
    await waitFor(() => !!a.last('room'))
    const code = a.last('room').code
    expect(a.last('room').kind).toBe('private')

    const b = await connect(bob)
    await waitFor(() => !!b.last('welcome'))
    b.send({ t: 'join', join: { mode: 'code', code: 'zzzzz' } })
    await waitFor(() => b.last('error')?.code === 'room-not-found')
    b.send({ t: 'join', join: { mode: 'friend', itdId: alice.id } })
    await waitFor(() => b.last('room')?.code === code)
    expect(b.last('room').players).toHaveLength(2)
    await waitFor(() => a.last('joined')?.player.itdId === bob.id)
    const aliceId = a.last('welcome').id

    a.send({ t: 'move', x: 700, y: 600, dir: 'left', flip: false, moving: true })
    await waitFor(() => b.frames.some((f) => f.t === 'state' && f.positions.some((p: any) => p.id === aliceId && p.x === 700)))
    a.send({ t: 'move', x: 5, y: 295, dir: 'left', flip: false, moving: false, zone: 'yard' })
    await waitFor(() => a.last('state')?.positions[0]?.zone === 'yard')

    a.send({ t: 'say', text: 'привет', zone: 'yard' })
    await waitFor(() => b.last('said')?.text === 'привет')
    expect(b.last('said')).toMatchObject({ account: alice.id, zone: 'yard' })

    b.send({ t: 'presence', itdIds: [alice.id, bob.id, '00000000-0000-0000-0000-000000000000'] })
    await waitFor(() => b.last('presence')?.online.length === 2)

    a.send({ t: 'gameStart', game: 'sled' })
    await waitFor(() => !!a.last('gameSeed'))
    a.send({ t: 'gameSubmit', game: 'sled', seed: a.last('gameSeed').seed + 1, inputs: [], score: 10 })
    await waitFor(() => a.last('gameError')?.code === 'invalid')
    a.send({ t: 'gameStart', game: 'sled' })
    await waitFor(() => a.frames.filter((f) => f.t === 'gameSeed').length === 2)
    a.send({ t: 'gameSubmit', game: 'sled', seed: a.last('gameSeed').seed, inputs: [], score: 42 })
    await waitFor(() => a.last('gameResult')?.best === 42)
    b.send({ t: 'gameTop', game: 'sled' })
    await waitFor(() => !!b.last('gameBoard'))
    expect(b.last('gameBoard').top[0]).toMatchObject({ rank: 1, id: alice.id, score: 42 })

    b.send({ t: 'leave' })
    await waitFor(() => !!a.last('left'))
    a.socket.close()
    b.socket.close()
  })

  test('the menu socket stays; a second session in a room takes over', async () => {
    const user = await createUser()
    const first = await connect(user)
    await waitFor(() => !!first.last('welcome'))
    first.send({ t: 'join', join: { mode: 'random' } })
    await waitFor(() => !!first.last('room'))
    const second = await connect(user)
    await waitFor(() => !!second.last('welcome'))
    await Bun.sleep(100)
    expect(first.last('error')).toBeUndefined()
    second.send({ t: 'join', join: { mode: 'random' } })
    await waitFor(() => !!second.last('room'))
    await waitFor(() => first.last('error')?.code === 'kicked')
    first.socket.close()
    second.socket.close()
  })
})
