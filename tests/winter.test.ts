import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { radiusAt, Snowfight } from '../src/modules/winter/fight'
import { addProgress, newProgress } from '../src/modules/winter/progress'
import { Bonfire, duetMark, Duets, fishing, Train } from '../src/modules/winter/scenes'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/client'
import { accounts } from '../src/db/schema'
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

  test('staff: the welcome, the panel, announcements, mutes and reports', async () => {
    const [boss, carol] = [await createUser(), await createUser()]
    await db.update(accounts).set({ roles: ['user', 'admin'] }).where(eq(accounts.id, boss.id))
    const a = await connect(boss)
    const c = await connect(carol)
    await waitFor(() => !!a.last('welcome') && !!c.last('welcome'))
    expect(a.last('welcome')).toMatchObject({ staff: 'all', event: { weather: null, quests: {}, words: 0 } })
    expect(typeof a.last('welcome').event.now).toBe('number')
    expect(c.last('welcome').staff).toBeUndefined()

    c.send({ t: 'admin', id: 1, cmd: { do: 'view' } })
    await waitFor(() => c.last('admin')?.id === 1)
    expect(c.last('admin').ok).toBe(false)

    a.send({ t: 'join', join: { mode: 'create' } })
    await waitFor(() => !!a.last('room') && !!a.last('train') && !!a.last('fire'))
    c.send({ t: 'join', join: { mode: 'code', code: a.last('room').code } })
    await waitFor(() => !!c.last('room'))

    a.send({ t: 'admin', id: 2, cmd: { do: 'view' } })
    await waitFor(() => a.last('admin')?.id === 2)
    expect(a.last('admin').data).toMatchObject({ playing: 2, rooms: [{ code: a.last('room').code }] })
    a.send({ t: 'admin', id: 3, cmd: { do: 'find', q: carol.username } })
    await waitFor(() => a.last('admin')?.id === 3)
    expect(a.last('admin').data[0]).toMatchObject({ id: carol.id, online: true })

    a.send({ t: 'admin', id: 4, cmd: { do: 'say', text: 'Всем привет' } })
    await waitFor(() => c.last('announce')?.text === 'Всем привет')
    a.send({ t: 'admin', id: 5, cmd: { do: 'weather', state: 'blizzard' } })
    await waitFor(() => c.last('event')?.weather === 'blizzard')

    c.send({ t: 'say', text: 'плохое слово' })
    await waitFor(() => !!a.last('said'))
    a.send({ t: 'reportSpeech', key: a.last('said').key })
    await waitFor(() => !!a.last('speechNotice'))
    a.send({ t: 'admin', id: 6, cmd: { do: 'moderation' } })
    await waitFor(() => a.last('admin')?.id === 6)
    expect(a.last('admin').data.reports[0]).toMatchObject({ text: 'плохое слово', count: 1, sender: { id: carol.id } })

    a.send({ t: 'admin', id: 7, cmd: { do: 'mute', who: carol.id, on: true } })
    await waitFor(() => a.last('admin')?.id === 7)
    expect(a.last('admin').data).toMatchObject({ muted: true, room: a.last('room').code })
    c.send({ t: 'say', text: 'ещё' })
    await waitFor(() => c.last('speechNotice')?.text === 'Чат для тебя закрыт')

    a.send({ t: 'admin', id: 8, cmd: { do: 'kick', who: carol.id } })
    await waitFor(() => c.last('error')?.code === 'kicked')
    a.send({ t: 'admin', id: 9, cmd: { do: 'weather', state: null } })
    a.send({ t: 'admin', id: 10, cmd: { do: 'mute', who: carol.id, on: false } })
    await waitFor(() => a.last('admin')?.id === 10)
    a.socket.close()
    c.socket.close()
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

describe('winter: shared scenes', () => {
  test('the train boards while docked, takes the driver, honks and lets riders off', () => {
    const at = new Map<string, { x: number; y: number }>()
    let published = 0
    const train = new Train(0, (id) => at.get(id), () => published++)
    const seat0 = train.rider('nobody', 0)
    expect(seat0).toBeUndefined()
    at.set('a', { x: 0, y: 0 })
    expect(train.ask('a', { action: 'board', seat: 0 }, 0, true)).toBe('far')
    // the engine stands at the platform while docked: board from right next to it
    const probe = new Train(0, () => ({ x: 0, y: 0 }), () => {})
    probe.state.seats[0] = 'p'
    at.set('a', probe.rider('p', 0)!)
    expect(train.ask('a', { action: 'board', seat: 0 }, 1000, true)).toBeUndefined()
    expect(train.state.seats[0]).toBe('a')
    expect(train.ask('a', { action: 'pace', pace: 2 }, 2000, false)).toBe('locked')
    expect(train.ask('a', { action: 'pace', pace: 2 }, 3000, true)).toBeUndefined()
    expect(train.ask('a', { action: 'horn' }, 4000, true)).toBeUndefined()
    at.set('b', probe.rider('p', 0)!)
    expect(train.ask('b', { action: 'board', seat: 0 }, 5000, true)).toBe('taken')
    expect(train.ask('a', { action: 'leave', x: 0, y: 0 }, 30_000, true)).toBeUndefined()
    expect(train.state.seats[0]).toBeNull()
    expect(published).toBeGreaterThan(3)
  })

  test('the bonfire: seats, logs and standing up', () => {
    const at = new Map<string, { x: number; y: number }>([['a', { x: 340, y: 610 }]])
    const logs: (string | undefined)[] = []
    const fire = new Bonfire(0, (id) => at.get(id), (log) => logs.push(log))
    expect(fire.log('a', 0)).toBe('far')
    expect(fire.sit('a', 9)).toBe('far')
    expect(fire.sit('a', 0)).toBeUndefined()
    expect(fire.sit('a', 1)).toBe('busy')
    expect(fire.log('a', 1000)).toBeUndefined()
    expect(fire.log('a', 1500)).toBe('busy')
    expect(fire.state.heat).toBeCloseTo(0.34)
    expect(logs.at(-1)).toBe('a')
    expect(fire.stand('a', { x: 900, y: 900 })).toEqual({ x: 338, y: 588 })
    expect(fire.state.seats.every((s) => s === null)).toBe(true)
  })

  test('the snowball fight: gather, count, fight, the last one standing wins', () => {
    const at = new Map<string, { x: number; y: number; zone: string }>([
      ['a', { x: 880, y: 650, zone: 'hill' }],
      ['b', { x: 900, y: 660, zone: 'hill' }],
      ['c', { x: 100, y: 100, zone: 'plaza' }]
    ])
    const errors: string[] = []
    const fight = new Snowfight({
      publish: () => {},
      error: (id, reason) => errors.push(`${id}:${reason}`),
      position: (id) => at.get(id),
      name: (id) => id.toUpperCase(),
      refill: () => {}
    })
    fight.op('c', 'join', 0)
    expect(errors).toEqual(['c:far'])
    fight.op('a', 'join', 0)
    fight.op('b', 'join', 0)
    expect(fight.fight).toMatchObject({ phase: 'gather', fighters: [{ id: 'a', name: 'A', lives: 3 }, { id: 'b' }] })
    fight.op('a', 'start', 100)
    expect(fight.fight!.phase).toBe('count')
    fight.tick(3200)
    expect(fight.fight!.phase).toBe('fight')
    expect(fight.hit('c', 'a', 3300)).toBe(false)
    expect(fight.hit('a', 'b', 3300)).toBe(true)
    // the hurt one flashes a moment and can't be hit again yet
    fight.hit('a', 'b', 3400)
    expect(fight.fight!.fighters[1]!.lives).toBe(2)
    fight.hit('a', 'b', 5000)
    fight.hit('a', 'b', 7000)
    expect(fight.fight).toMatchObject({ phase: 'over', fighters: [{ id: 'a', place: 1 }, { id: 'b', place: 2, lives: 0 }] })
    expect(radiusAt(0)).toBe(142)
    expect(radiusAt(85_000)).toBe(0)
  })

  test('a duet takes turns and counts the bagels on the nose', () => {
    const got: Record<string, any[]> = { a: [], b: [] }
    const duets = new Duets((id, m) => got[id]!.push(m))
    duets.join('a', 'A', 5)
    expect(got.a!.at(-1)).toMatchObject({ t: 'duetState', state: 'waiting', id: 5 })
    duets.join('b', 'B', 5)
    const play = got.a!.at(-1)
    expect(play).toMatchObject({ state: 'play', name: 'B', yours: true })
    expect(got.b!.at(-1)).toMatchObject({ state: 'play', name: 'A', yours: false, value: play.value })
    const seed = play.value
    duets.hit('b', 0, 0)
    expect(got.b!.at(-1).state).toBe('play')
    for (let round = 0; round < 5; round++) {
      duets.hit('a', round, duetMark(seed, round))
      duets.hit('b', round, -1)
    }
    expect(got.a!.at(-1)).toMatchObject({ state: 'end', value: 5, other: 0 })
    expect(got.b!.at(-1)).toMatchObject({ state: 'end', value: 0, other: 5 })
  })

  test('fishing: cast at a spot, strike at the bite, land after a while', async () => {
    const caught: unknown[] = []
    const sea = fishing((_, c) => caught.push(c), () => 0)
    const sent: any[] = []
    const angler = { key: 'a', pos: { x: 1050, y: 514, zone: 'quay' }, send: (m: any) => sent.push(m) }
    sea.cast({ ...angler, pos: { x: 0, y: 0, zone: 'quay' } })
    expect(sent.at(-1)).toEqual({ t: 'fishMiss', reason: 'far' })
    sea.cast(angler)
    sea.strike(angler)
    expect(sent.at(-1)).toEqual({ t: 'fishMiss', reason: 'early' })
    sea.cast(angler)
    while (sent.at(-1)?.t !== 'fishBite') await Bun.sleep(50)
    sea.strike(angler)
    expect(sent.at(-1)).toEqual({ t: 'fishHooked', catch: { kind: 'post' } })
    sea.land(angler)
    expect(sent.at(-1)).toEqual({ t: 'fishMiss', reason: 'early' })
    sea.forget('a')
    expect(caught).toEqual([])
  }, 10_000)
})
