import { eq } from 'drizzle-orm'
import { db } from '../../db/client'
import { winterHouses } from '../../db/schema'
import { houseOf, itemName, onHouseChange, SEATS, TOGGLES, type Layout } from './house'
import { connected, type Player, type Room } from './world'

/*
 * The live side of houses: the lane where the houses of a room's players stand (plots, knocking, the door), and the
 * inside of a house open in the parlour (who is in, the furniture someone sits on or switches, the gramophone).
 */

export type HouseInfo = { model: number; guests: boolean; code: string }
const PLOTS = 16

export async function loadHouse(player: Player) {
  const row = await houseOf(player.userId)
  player.house = row ? { model: row.model, guests: row.guests, code: row.code } : null
}

// ---- the lane: one plot per player of the room, in the order they came

export function takePlot(room: Room, player: Player) {
  const free = room.plots.indexOf(null)
  if (free >= 0) room.plots[free] = player.id
  else if (room.plots.length < PLOTS) room.plots.push(player.id)
}

export function freePlot(room: Room, player: Player) {
  const index = room.plots.indexOf(player.id)
  if (index >= 0) room.plots[index] = null
}

function plotsFor(room: Room, viewer: Player) {
  return room.plots.map((id) => {
    const p = id ? room.players.get(id) : undefined
    if (!p) return null
    if (p === viewer) return { id: p.id, guests: !!p.house?.guests }
    const house = p.house ? { model: p.house.model, guests: p.house.guests, open: p.house.guests, home: inside.get(p.userId)?.has(p) ?? false } : undefined
    return { id: p.id, ...(house && { house }) }
  })
}

/** The plots to everyone of the room walking the lane (or just to one player) */
export function showLane(room: Room, only?: Player) {
  for (const p of only ? [only] : room.players.values()) {
    if (p.pos.zone === 'lane') p.send({ t: 'lane', plots: plotsFor(room, p) })
  }
}

export function knock(player: Player, id: unknown) {
  const room = player.room
  const host = typeof id === 'string' ? room?.players.get(id) : undefined
  if (!room || !host || host === player) return
  const answer = !host.house ? 'none' : host.house.guests ? 'open' : 'shut'
  player.send({ t: 'door', id: host.id, answer })
  if (answer === 'open') for (const p of connected.get(host.userId) ?? []) p.send({ t: 'visitor', name: player.name })
}

// ---- inside a house

type Actor = { id: string; name: string }
type Home = {
  layout: Layout
  code: string
  guests: boolean
  decor: Record<string, number>
  seats: Map<string, Actor>
  music: { key: string; at: number } | null
}
// who is inside each house (by the owner's account) and the state of the house while someone is
const inside = new Map<string, Set<Player>>()
const homes = new Map<string, Home>()

function members(owner: string) {
  return inside.get(owner) ?? new Set<Player>()
}

function tell(owner: string, message: Record<string, unknown> & { t: string }) {
  for (const p of members(owner)) p.send(message)
}

function homeOf(player: Player) {
  for (const [owner, set] of inside) if (set.has(player)) return owner
}

const recordView = (owner: string, home: Home | null, state: string) => ({
  t: 'record',
  owner,
  state,
  key: home?.music?.key ?? '',
  elapsed: home?.music ? Date.now() - home.music.at : 0,
  canStop: !!home?.music
})

async function openHome(owner: string) {
  let home = homes.get(owner)
  if (home) return home
  const row = await houseOf(owner)
  if (!row) return null
  home = homes.get(owner) ?? {
    layout: row.layout as Layout,
    code: row.code,
    guests: row.guests,
    decor: { ...row.decor },
    seats: new Map(),
    music: null
  }
  homes.set(owner, home)
  return home
}

export async function listen(player: Player, owner: unknown, code: unknown) {
  if (typeof owner !== 'string') return
  const home = await openHome(owner)
  const allowed = home && (owner === player.userId || home.guests || (typeof code === 'string' && code === home.code))
  if (!home || !allowed) return player.send(recordView(owner, null, 'closed'))
  leaveHome(player)
  const set = inside.get(owner) ?? new Set()
  set.add(player)
  inside.set(owner, set)
  player.send(recordView(owner, home, 'ready'))
  const changes = [
    ...Object.entries(home.decor).map(([key, value]) => ({ key, value, elapsed: 0 })),
    ...[...home.seats].map(([key, actor]) => ({ key, value: 1, actor, elapsed: 0 }))
  ]
  player.send({ t: 'furniture', owner, changes, snapshot: true })
  if (player.room && owner === player.userId) showLane(player.room)
}

export function leaveHome(player: Player) {
  const owner = homeOf(player)
  if (!owner) return
  const home = homes.get(owner)
  const set = members(owner)
  set.delete(player)
  if (home) {
    const freed = [...home.seats].filter(([, a]) => a.id === player.id).map(([key]) => key)
    for (const key of freed) home.seats.delete(key)
    if (freed.length) tell(owner, { t: 'furniture', owner, changes: freed.map((key) => ({ key, value: 0, elapsed: 0 })) })
  }
  if (!set.size) {
    inside.delete(owner)
    homes.delete(owner)
  }
  if (player.room && owner === player.userId) showLane(player.room)
}

export async function furniture(player: Player, m: Record<string, unknown>) {
  const owner = homeOf(player)
  const home = owner ? homes.get(owner) : undefined
  if (!owner || !home) return
  const mine = [...home.seats].filter(([, a]) => a.id === player.id).map(([key]) => key)
  if (m.action === 'stand' || m.action === 'reset') {
    for (const key of mine) home.seats.delete(key)
    if (mine.length) tell(owner, { t: 'furniture', owner, changes: mine.map((key) => ({ key, value: 0, elapsed: 0 })) })
    return
  }
  if (m.action !== 'use' || typeof m.key !== 'string') return
  const key = m.key
  const name = home.layout.items.some((i) => i.k === key) ? itemName(key) : undefined
  if (!name) return
  const actor = { id: player.id, name: player.name }
  if (SEATS.has(name)) {
    const holder = home.seats.get(key)
    if (holder && holder.id !== player.id) return player.send({ t: 'furniture', owner, changes: [], occupied: true })
    const changes = mine.filter((k) => k !== key).map((k) => ({ key: k, value: 0, elapsed: 0 }))
    for (const k of mine) home.seats.delete(k)
    if (holder) changes.push({ key, value: 0, elapsed: 0 })
    else {
      home.seats.set(key, actor)
      changes.push({ key, value: 1, actor, elapsed: 0 } as never)
    }
    return tell(owner, { t: 'furniture', owner, changes })
  }
  if (TOGGLES.has(name)) {
    home.decor[key] = home.decor[key] ? 0 : 1
    tell(owner, { t: 'furniture', owner, changes: [{ key, value: home.decor[key], actor, elapsed: 0 }] })
    await db.update(winterHouses).set({ decor: home.decor }).where(eq(winterHouses.userId, owner))
    return
  }
  tell(owner, { t: 'furniture', owner, changes: [{ key, value: 1, actor, elapsed: 0 }] })
}

/** The gramophone: play a record for everyone inside, or stop it */
export function gramophone(player: Player, m: Record<string, unknown>) {
  if (m.action === 'leave') return leaveHome(player)
  if (m.action === 'listen') return listen(player, m.owner, m.code)
  const owner = homeOf(player)
  const home = owner ? homes.get(owner) : undefined
  if (!owner || !home) return
  if (m.action === 'play' && typeof m.key === 'string' && itemName(m.key) === 'Патефон' && home.layout.items.some((i) => i.k === m.key)) home.music = { key: m.key, at: Date.now() }
  else if (m.action === 'stop') home.music = null
  else return
  tell(owner, recordView(owner, home, 'ready'))
}

// a house changed through the page: what the lane shows, and the people inside see it anew
onHouseChange(async (userId) => {
  const row = await houseOf(userId)
  for (const p of connected.get(userId) ?? []) {
    p.house = row ? { model: row.model, guests: row.guests, code: row.code } : null
    if (p.room) showLane(p.room)
  }
  const home = homes.get(userId)
  if (home && row) {
    home.layout = row.layout as Layout
    home.guests = row.guests
    tell(userId, recordView(userId, home, 'refresh'))
  }
})
