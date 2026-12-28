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
}

const rooms = new Map<string, Room>()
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
    room = { code: newCode(), kind: 'private', players: new Map(), scores: {}, nextBall: 1 }
    rooms.set(room.code, room)
  } else {
    // random: the fullest public room with a free place, so players meet
    room = [...rooms.values()]
      .filter((r) => r.kind === 'public' && r.players.size < ROOM_SIZE)
      .sort((a, b) => b.players.size - a.players.size)[0]
    if (!room) {
      room = { code: newCode(), kind: 'public', players: new Map(), scores: {}, nextBall: 1 }
      rooms.set(room.code, room)
    }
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
  sendRoom(player)
  broadcast(room, { t: 'joined', player: publicView(player), pos: player.pos }, player)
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
}

export function leave(player: Player) {
  const room = player.room
  if (!room) return
  room.players.delete(player.id)
  delete room.scores[player.id]
  player.room = null
  if (players.get(player.userId) === player) players.delete(player.userId)
  broadcast(room, { t: 'left', id: player.id })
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
  // range 50..190 by power, 290 px/s
  const { x, y, zone } = player.pos
  const dx = num(m.tx, x) - x
  const dy = num(m.ty, y) - y
  const length = Math.hypot(dx, dy)
  const reach = 50 + 140 * Math.min(1, Math.max(0, num(m.power, 0)))
  const distance = length > 1e-6 && length < 50 ? Math.max(1, length) : reach
  const [ux, uy] = length > 1e-6 ? [dx / length, dy / length] : [0, 1]
  const flight = { tx: x + ux * distance, ty: y + uy * distance, flight: distance / 290 }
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
    room.scores[player.id] = (room.scores[player.id] ?? 0) + 1
    broadcast(room, { t: 'hit', ballId, by: player.id, target: target.id, x: flight.tx, y: flight.ty })
    broadcast(room, { t: 'scores', scores: room.scores })
  }, flight.flight * 1000)
}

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
