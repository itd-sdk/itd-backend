import { clipThrow, Snowfight } from './fight'
import { freePlot, leaveHome, showLane, takePlot, type HouseInfo } from './homes'
import { Bonfire, Duets, Train } from './scenes'
import { EXITS, ZONES } from './town'

/*
 * The live part of the winter game: rooms of up to 16 players walking the town, their looks, chat and snowballs.
 * State lives in this process (one backend instance); the player's look and progress are saved by ws.ts.
 * Message formats follow the game client (connection-*.js of /newyear/play/, and its built-in solo server).
 */

export const ROOM_SIZE = 16
const CODE_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789'
const MAX_AMMO = 5

export type Pos = { x: number; y: number; dir: string; flip: boolean; moving: boolean; zone: string; busy?: boolean }
export type Outgoing = Record<string, unknown> & { t: string }

export type Player = {
  id: string
  userId: string
  account: string
  name: string
  handle: string
  look: Record<string, unknown> | null
  pos: Pos
  doing: Record<string, unknown> | null
  ammo: number
  lastScoop: number
  lastThrow: number
  room: Room | null
  staff?: boolean
  house?: HouseInfo | null
  // moved since the last broadcast
  dirty: boolean
  send: (message: Outgoing) => void
}

export type Room = {
  code: string
  kind: 'public' | 'private'
  players: Map<string, Player>
  scores: Record<string, number>
  nextBall: number
  train: Train
  fire: Bonfire
  fight: Snowfight
  duets: Duets
  // the plots of the lane: player ids by plot
  plots: (string | null)[]
}

const rooms = new Map<string, Room>()
export const allRooms = () => [...rooms.values()]
// the open sockets of each user: the game keeps one for its menu and opens another to play
export const connected = new Map<string, Set<Player>>()
// the one session of each user that is in a room
export const players = new Map<string, Player>()

export function connect(player: Player) {
  const set = connected.get(player.userId) ?? new Set()
  set.add(player)
  connected.set(player.userId, set)
}

export function disconnect(player: Player) {
  leaveHome(player)
  leave(player)
  const set = connected.get(player.userId)
  set?.delete(player)
  if (set?.size === 0) connected.delete(player.userId)
}

const publicView = (p: Player) => ({ id: p.id, name: p.name, look: p.look, itdId: p.userId })
const posView = (p: Player) => ({ id: p.id, ...p.pos })

function newCode() {
  for (;;) {
    const code = Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
    if (!rooms.has(code)) return code
  }
}

function newRoom(kind: Room['kind']) {
  const room = { code: newCode(), kind, players: new Map(), scores: {}, nextBall: 1, plots: [] } as unknown as Room
  const member = (id: string) => room.players.get(id)
  const at = (zone: string) => (id: string) => {
    const p = member(id)
    return p?.pos.zone === zone ? p.pos : undefined
  }
  room.train = new Train(Date.now(), at('plaza'), () => broadcast(room, trainView(room)))
  room.fire = new Bonfire(Date.now(), at('cape'), (log) => broadcast(room, fireView(room, log)))
  room.fight = new Snowfight({
    publish: (fight, hurt) => broadcast(room, { t: 'snowfight', fight, now: Date.now(), ...(hurt && { hurt }) }),
    error: (id, reason) => member(id)?.send({ t: 'snowfightError', reason }),
    position: (id) => member(id)?.pos,
    name: (id) => member(id)?.name ?? '',
    refill: (id) => {
      const p = member(id)
      if (!p) return
      p.ammo = MAX_AMMO
      p.send({ t: 'ammo', ammo: p.ammo })
    }
  })
  room.duets = new Duets((id, m) => member(id)?.send(m))
  rooms.set(room.code, room)
  return room
}

const trainView = (room: Room) => ({ t: 'train', train: room.train.state, now: Date.now() })
const fireView = (room: Room, log?: string) => ({ t: 'fire', fire: room.fire.state, now: Date.now(), ...(log && { log }) })

function spawn(): Pos {
  const { x, y } = ZONES.plaza!.spawn
  return { x: x + Math.round((Math.random() - 0.5) * 72), y: y + Math.round(Math.random() * 48), dir: 'down', flip: false, moving: false, zone: 'plaza' }
}

function broadcast(room: Room, message: Outgoing, except?: Player) {
  for (const p of room.players.values()) if (p !== except) p.send(message)
}

export function publicRooms() {
  return [...rooms.values()].filter((r) => r.kind === 'public' && r.players.size > 0).map((r) => ({ code: r.code, players: r.players.size }))
}

export function roomOf(userId: string) {
  return players.get(userId)?.room ?? null
}

export type JoinRequest = { mode?: unknown; code?: unknown; itdId?: unknown }

/** Puts the player into the room the request names; an error code for the client otherwise */
export function join(player: Player, request: JoinRequest): string | null {
  let room: Room | undefined
  if (request.mode === 'code' && typeof request.code === 'string') {
    room = rooms.get(request.code.toLowerCase())
    if (!room) return 'room-not-found'
  } else if (request.mode === 'friend' && typeof request.itdId === 'string') {
    room = players.get(request.itdId)?.room ?? undefined
    if (!room) return 'room-not-found'
  } else if (request.mode === 'create') {
    room = newRoom('private')
  } else {
    // random: the fullest public room with a free place, so players meet
    room = [...rooms.values()]
      .filter((r) => r.kind === 'public' && r.players.size < ROOM_SIZE)
      .sort((a, b) => b.players.size - a.players.size)[0]
    room ??= newRoom('public')
  }
  if (room === player.room) {
    sendRoom(player)
    return null
  }
  if (room.players.size >= ROOM_SIZE) return 'room-full'
  leave(player)
  // one place in the town per account: an older session in a room (another tab) is let go
  const other = players.get(player.userId)
  if (other && other !== player) {
    leave(other)
    other.send({ t: 'error', code: 'kicked' })
  }
  players.set(player.userId, player)
  player.room = room
  player.pos = spawn()
  player.ammo = 3
  player.doing = null
  room.players.set(player.id, player)
  room.scores[player.id] = 0
  takePlot(room, player)
  sendRoom(player)
  broadcast(room, { t: 'joined', player: publicView(player), pos: player.pos }, player)
  showLane(room)
  return null
}

function sendRoom(player: Player) {
  const room = player.room!
  const members = [...room.players.values()]
  player.send({
    t: 'room',
    code: room.code,
    kind: room.kind,
    players: members.map(publicView),
    positions: members.map(posView),
    scores: room.scores,
    ammo: player.ammo
  })
  player.send(trainView(room))
  player.send(fireView(room))
  if (room.fight.fight) player.send({ t: 'snowfight', fight: room.fight.fight, now: Date.now() })
}

export function leave(player: Player) {
  const room = player.room
  if (!room) return
  const now = Date.now()
  room.train.release(player.id, now)
  room.fire.release(player.id)
  room.fight.release(player.id, now)
  room.duets.leave(player.id)
  room.players.delete(player.id)
  delete room.scores[player.id]
  freePlot(room, player)
  player.room = null
  if (players.get(player.userId) === player) players.delete(player.userId)
  broadcast(room, { t: 'left', id: player.id })
  showLane(room)
  if (room.players.size === 0) rooms.delete(room.code)
}

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

/** A step of the player; a zone change goes through the nearest exit between the zones */
export function move(player: Player, m: Record<string, unknown>) {
  if (!player.room) return
  const zone = ZONES[player.pos.zone] ?? ZONES.plaza!
  const x = Math.min(zone.w, Math.max(0, num(m.x, player.pos.x)))
  const y = Math.min(zone.h, Math.max(0, num(m.y, player.pos.y)))
  const pose = {
    dir: typeof m.dir === 'string' ? m.dir.slice(0, 12) : player.pos.dir,
    flip: m.flip === true,
    ...(m.busy === true && { busy: true })
  }
  if (typeof m.zone === 'string' && m.zone !== player.pos.zone) {
    const exit = EXITS.filter((e) => e.zone === player.pos.zone && e.to === m.zone).sort(
      (a, b) =>
        Math.hypot(a.rect.x + a.rect.w / 2 - x, a.rect.y + a.rect.h / 2 - y) - Math.hypot(b.rect.x + b.rect.w / 2 - x, b.rect.y + b.rect.h / 2 - y)
    )[0]
    if (!exit) return
    player.pos = { ...pose, x: exit.at.x, y: exit.at.y, moving: false, zone: exit.to }
    player.dirty = true
    // the mover learns where it came out
    player.send({ t: 'state', positions: [posView(player)] })
    if (exit.to === 'lane') showLane(player.room, player)
    return
  }
  player.pos = { ...pose, x, y, moving: m.moving === true, zone: player.pos.zone }
  player.dirty = true
}

/** The positions of the others, for a client catching up (its tab was hidden) */
export function scene(player: Player, sequence: number) {
  if (!player.room) return
  const positions = [...player.room.players.values()].map(posView)
  player.send({ t: 'state', positions, scene: { sequence, ammo: player.ammo, sleighs: [] } })
}

export function relay(player: Player, message: Outgoing, toSelf = false) {
  if (player.room) broadcast(player.room, message, toSelf ? undefined : player)
}

// ---- snowballs (the rules of the client's solo server)

export function scoop(player: Player) {
  const now = performance.now() / 1000
  if (player.ammo < MAX_AMMO && now - player.lastScoop >= 0.4) {
    player.lastScoop = now
    player.ammo += 1
  }
  player.send({ t: 'ammo', ammo: player.ammo })
}

export function throwBall(player: Player, m: Record<string, unknown>) {
  const room = player.room
  if (!room) return
  const now = performance.now() / 1000
  const heavy = m.heavy === true
  const cost = heavy ? 2 : 1
  if (player.ammo < cost || now - player.lastThrow < 0.38) return player.send({ t: 'ammo', ammo: player.ammo })
  player.lastThrow = now
  player.ammo -= cost
  player.send({ t: 'ammo', ammo: player.ammo })
  // range 50..190 by power, 290 px/s; a rider throws from its seat on the train
  const { zone } = player.pos
  const { x, y } = (zone === 'plaza' && room.train.rider(player.id, Date.now())) || player.pos
  const dx = num(m.tx, x) - x
  const dy = num(m.ty, y) - y
  const length = Math.hypot(dx, dy)
  const reach = 50 + 140 * Math.min(1, Math.max(0, num(m.power, 0)))
  const distance = length > 1e-6 && length < 50 ? Math.max(1, length) : reach
  const [ux, uy] = length > 1e-6 ? [dx / length, dy / length] : [0, 1]
  let flight = { tx: x + ux * distance, ty: y + uy * distance, flight: distance / 290 }
  if (!heavy && room.fight.active(player.id)) flight = clipThrow({ x, y }, { x: flight.tx, y: flight.ty }, flight.flight)
  const ballId = room.nextBall++
  broadcast(room, { t: 'ball', ballId, by: player.id, x, y, ...flight, ...(heavy && { heavy }) })
  setTimeout(() => {
    if (player.room !== room) return
    const radius = heavy ? 14 : 8
    let target: Player | null = null
    let best = radius
    for (const p of room.players.values()) {
      if (p === player || p.pos.zone !== zone) continue
      const d = Math.hypot(p.pos.x - flight.tx, Math.max(0, flight.ty - p.pos.y, p.pos.y - flight.ty))
      if (d <= best) [target, best] = [p, d]
    }
    if (!target) return broadcast(room, { t: 'splash', ballId, x: flight.tx, y: flight.ty })
    room.fight.hit(player.id, target.id, Date.now())
    room.scores[player.id] = (room.scores[player.id] ?? 0) + 1
    broadcast(room, { t: 'hit', ballId, by: player.id, target: target.id, x: flight.tx, y: flight.ty })
    broadcast(room, { t: 'scores', scores: room.scores })
  }, flight.flight * 1000)
}

// ---- the shared scenes of a room

export function askTrain(player: Player, m: Record<string, unknown>) {
  const room = player.room
  if (!room) return
  // the switches and the fast pace are for everyone in openitd
  const error = room.train.ask(player.id, m, Date.now(), true)
  if (error) return player.send({ t: 'trainError', reason: error })
  if (m.action === 'leave') {
    player.pos = { ...player.pos, x: num(m.x, player.pos.x), y: num(m.y, player.pos.y) }
    player.dirty = true
  }
}

export function askFire(player: Player, m: Record<string, unknown>) {
  const room = player.room
  if (!room) return
  if (m.action === 'stand') {
    const to = room.fire.stand(player.id, { x: num(m.x, player.pos.x), y: num(m.y, player.pos.y) })
    if (to) {
      player.pos = { ...player.pos, ...to }
      player.dirty = true
    }
    return
  }
  const error = m.action === 'sit' ? room.fire.sit(player.id, num(m.seat, -1)) : m.action === 'log' ? room.fire.log(player.id, Date.now()) : 'far'
  if (error) player.send({ t: 'fireError', reason: error })
}

/** A gesture with a thing in hand (a mug, a phone, a candle, music, …), shown to the others nearby */
export function street(player: Player, m: Record<string, unknown>) {
  if (!player.room || typeof m.act !== 'string' || m.act.length > 16) return
  const { x, y, zone } = player.pos
  relay(player, { t: 'street', act: m.act, value: num(m.value, 0), id: player.id, x, y, zone })
}

export function duet(player: Player, m: Record<string, unknown>) {
  const duets = player.room?.duets
  if (!duets) return
  if (m.action === 'join') duets.join(player.id, player.name, m.id)
  else if (m.action === 'hit') duets.hit(player.id, m.round, m.value)
  else if (m.action === 'leave') duets.leave(player.id)
}

/** Out of the room, back to the game menu (an admin's kick, a ban) */
export function kick(player: Player, code: 'kicked' | 'banned' | 'closed') {
  leave(player)
  player.send({ t: 'error', code })
}

export function teleport(player: Player, zone: string, x: number, y: number) {
  const z = ZONES[zone]
  if (!player.room || !z) return false
  player.pos = { ...player.pos, zone, x: Math.min(z.w, Math.max(0, x)), y: Math.min(z.h, Math.max(0, y)), moving: false }
  player.dirty = true
  player.send({ t: 'moved', zone, x: player.pos.x, y: player.pos.y })
  if (zone === 'lane') showLane(player.room, player)
  return true
}

setInterval(() => {
  const now = Date.now()
  for (const room of rooms.values()) room.fight.tick(now)
}, 250).unref?.()

// ---- 20 times a second: who moved, to everyone else in the room

setInterval(() => {
  for (const room of rooms.values()) {
    const moved = [...room.players.values()].filter((p) => p.dirty)
    if (!moved.length) continue
    for (const p of moved) p.dirty = false
    for (const p of room.players.values()) {
      const positions = moved.filter((m) => m !== p).map(posView)
      if (positions.length) p.send({ t: 'state', positions })
    }
  }
}, 50).unref?.()
