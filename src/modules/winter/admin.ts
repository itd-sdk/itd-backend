import { and, eq, ilike, or, sql } from 'drizzle-orm'
import { db } from '../../db/client'
import { accounts, users, winterPlayers, winterScores } from '../../db/schema'
import { redis, rk } from '../../redis'
import { readProgress } from './progress'
import { allRooms, connected, kick, players, teleport, type Outgoing, type Player } from './world'

/*
 * The game's admin panel (panel-*.js, opened from the town for staff) and the town-wide state it controls:
 * weather, a shifted clock, switches, announcements, mutes and bans, chat reports.
 * The panel sends {t: "admin", id, cmd: {do, ...}} and expects {t: "admin", id, ok, data | error}.
 */

const WEATHERS = ['clear', 'flurries', 'snow', 'blizzard']
const SWITCHES = ['entry', 'chat', 'photos']
const key = {
  state: rk('winter', 'state'),
  muted: rk('winter', 'muted'),
  banned: rk('winter', 'banned'),
  writers: rk('winter', 'writers'),
  reports: rk('winter', 'reports')
}

const state = {
  weather: null as string | null,
  // the town clock runs this many ms ahead of the server's
  shift: 0,
  off: [] as string[],
  log: [] as { at: number; by: string; text: string }[],
  muted: new Set<string>(),
  banned: new Set<string>(),
  startedAt: Date.now()
}

let loading: Promise<void> | null = null
export function loadState() {
  loading ??= (async () => {
    const [saved, muted, banned] = await Promise.all([redis.hgetall(key.state), redis.smembers(key.muted), redis.smembers(key.banned)])
    state.weather = WEATHERS.includes(saved.weather ?? '') ? saved.weather! : null
    state.shift = Number(saved.shift) || 0
    state.off = saved.off ? (JSON.parse(saved.off) as string[]) : []
    state.muted = new Set(muted)
    state.banned = new Set(banned)
  })().catch((error) => {
    loading = null
    throw error
  })
  return loading
}

const save = () => redis.hset(key.state, { weather: state.weather ?? '', shift: String(state.shift), off: JSON.stringify(state.off) })

export const townNow = () => Date.now() + state.shift
export const eventView = () => ({ now: townNow(), weather: state.weather, quests: {}, words: 0 })
export const isOff = (what: string) => state.off.includes(what)
export const isMuted = (userId: string) => state.muted.has(userId)
export const isBanned = (userId: string) => state.banned.has(userId)

function everyone(message: Outgoing) {
  for (const set of connected.values()) for (const p of set) p.send(message)
}

export function announce(text: string) {
  everyone({ t: 'announce', text })
}

export function salute() {
  everyone({ t: 'salute', city: true })
}

// ---- chat reports: the last said lines are kept so a report can quote them

type Said = { text: string; sender: { id: string; name: string; handle: string } }
const said = new Map<string, Said>()

export function rememberSpeech(speechKey: string, line: Said) {
  said.set(speechKey, line)
  if (said.size > 2000) said.delete(said.keys().next().value!)
}

/** A player reports a chat line; false when the line is gone */
export async function reportSpeech(reporter: string, speechKey: string) {
  const line = said.get(speechKey)
  if (!line || line.sender.id === reporter) return false
  const old = await redis.hget(key.reports, speechKey)
  const report = old ? JSON.parse(old) : { key: speechKey, ...line, at: Date.now(), count: 0, by: [] as string[] }
  if (!report.by.includes(reporter)) {
    report.by.push(reporter)
    report.count = report.by.length
  }
  await redis.hset(key.reports, speechKey, JSON.stringify(report))
  return true
}

// ---- views for the panel

function where(userId: string) {
  const p = players.get(userId)
  return { online: connected.has(userId), room: p?.room?.code ?? null, zone: p?.room ? p.pos.zone : null }
}

async function person(userId: string) {
  const [u] = await db
    .select({ id: users.id, name: users.displayName, handle: users.username, roles: accounts.roles })
    .from(users)
    .innerJoin(accounts, eq(accounts.id, users.id))
    .where(eq(users.id, userId))
  if (!u) throw new Error('Игрок не найден')
  return { id: u.id, name: u.name, handle: '@' + u.handle, staff: u.roles.includes('admin'), ...where(u.id) }
}

async function playerView(userId: string) {
  const base = await person(userId)
  const [row] = await db.select().from(winterPlayers).where(eq(winterPlayers.userId, userId))
  const progress = readProgress(row?.progress ?? null)
  const records = await db
    .select({ game: winterScores.game, score: winterScores.score, at: winterScores.updatedAt })
    .from(winterScores)
    .where(eq(winterScores.userId, userId))
  return {
    ...base,
    muted: isMuted(userId),
    banned: isBanned(userId),
    writer: !!(await redis.sismember(key.writers, userId)),
    records: records.map((r) => ({ ...r, id: userId, name: base.name, rank: 0, at: r.at.getTime() })),
    items: progress.items,
    inv: { glass: 0, paint: 0, glitter: 0, bauble: 0, bunny: 0, lego: 0, letter: 0, sapling: 0 },
    coins: 0,
    done: [],
    fish: progress.fish
  }
}

async function moderation() {
  const reports = Object.values(await redis.hgetall(key.reports))
    .map((r) => JSON.parse(r))
    .sort((a, b) => b.count - a.count || b.at - a.at)
    .map(({ by: _, ...r }) => r)
  const blocked = await Promise.all([...new Set([...state.muted, ...state.banned])].slice(0, 100).map((id) => person(id).catch(() => null)))
  return { reports, balls: [], blocked: blocked.filter(Boolean) }
}

function view() {
  const rooms = allRooms()
  let playing = 0
  for (const r of rooms) playing += r.players.size
  return {
    online: connected.size,
    playing,
    accounts: 0,
    roomCount: rooms.length,
    rooms: rooms.slice(0, 50).map((r) => ({
      code: r.code,
      kind: r.kind,
      players: [...r.players.values()].map((p) => ({ id: p.userId, name: p.name, zone: p.pos.zone }))
    })),
    startedAt: state.startedAt,
    totals: { baubles: 0, gifts: 0, saplings: 0 },
    off: state.off,
    log: state.log.slice(-30).reverse(),
    event: { weather: state.weather, quests: {} },
    done: {},
    shifted: state.shift !== 0
  }
}

const who = (cmd: Record<string, unknown>) => {
  if (typeof cmd.who !== 'string' || !cmd.who) throw new Error('Не указан игрок')
  return cmd.who
}

async function setFlag(set: Set<string>, redisKey: string, userId: string, on: boolean) {
  if ((await person(userId)).staff) throw new Error('Это администратор, ограничить его нельзя')
  if (on) {
    set.add(userId)
    await redis.sadd(redisKey, userId)
  } else {
    set.delete(userId)
    await redis.srem(redisKey, userId)
  }
}

function note(by: Player, text: string) {
  state.log.push({ at: Date.now(), by: by.name, text })
  if (state.log.length > 100) state.log.shift()
}

export async function runAdmin(admin: Player, cmd: Record<string, unknown>): Promise<unknown> {
  switch (cmd.do) {
    case 'view':
      return view()
    case 'me': {
      const room = admin.room
      return { helpers: 0, room: room?.code ?? null, zone: room ? admin.pos.zone : null, x: admin.pos.x, y: admin.pos.y }
    }
    case 'find': {
      const q = typeof cmd.q === 'string' ? cmd.q.trim().replace(/^@/, '').slice(0, 64) : ''
      if (!q) return []
      const like = `%${q.replace(/[%_\\]/g, (c) => '\\' + c)}%`
      const found = await db
        .select({ id: users.id, name: users.displayName, handle: users.username })
        .from(users)
        .where(or(ilike(users.username, like), ilike(users.displayName, like)))
        .orderBy(sql`${users.username} = ${q} desc`)
        .limit(20)
      return found.map((u) => ({ ...u, handle: '@' + u.handle, ...where(u.id) }))
    }
    case 'player':
      return playerView(who(cmd))
    case 'moderation':
      return moderation()
    case 'closeReport':
      if (typeof cmd.key === 'string') await redis.hdel(key.reports, cmd.key)
      return moderation()
    case 'dropRecord':
      if (typeof cmd.game === 'string') {
        await db.delete(winterScores).where(and(eq(winterScores.userId, who(cmd)), eq(winterScores.game, cmd.game)))
      }
      return moderation()
    case 'say': {
      const text = typeof cmd.text === 'string' ? cmd.text.trim().slice(0, 300) : ''
      if (!text) throw new Error('Пустое сообщение')
      announce(text)
      note(admin, `Объявление: ${text}`)
      return null
    }
    case 'weather': {
      if (cmd.state !== null && !WEATHERS.includes(cmd.state as string)) throw new Error('Нет такой погоды')
      state.weather = cmd.state as string | null
      await save()
      everyone({ t: 'event', ...eventView() })
      note(admin, `Погода: ${state.weather ?? 'по расписанию'}`)
      return null
    }
    case 'clock': {
      if (cmd.at !== null && (typeof cmd.at !== 'number' || !Number.isFinite(cmd.at))) throw new Error('Неверное время')
      state.shift = cmd.at === null ? 0 : (cmd.at as number) - Date.now()
      await save()
      everyone({ t: 'event', ...eventView() })
      note(admin, cmd.at === null ? 'Время вернулось' : `Время переведено на ${new Date(cmd.at as number).toISOString()}`)
      return null
    }
    case 'switch': {
      if (!SWITCHES.includes(cmd.what as string)) throw new Error('Нет такого переключателя')
      state.off = state.off.filter((s) => s !== cmd.what)
      if (cmd.on === false) state.off.push(cmd.what as string)
      await save()
      // closing the entry sends everyone but staff out of the game
      if (cmd.what === 'entry' && cmd.on === false) {
        for (const set of connected.values()) for (const p of set) if (!p.staff) kick(p, 'closed')
      }
      note(admin, `${cmd.what}: ${cmd.on === false ? 'выключено' : 'включено'}`)
      return null
    }
    case 'salute':
      salute()
      note(admin, 'Салют')
      return null
    case 'kick': {
      const p = players.get(who(cmd))
      if (!p) throw new Error('Игрок не в комнате')
      kick(p, 'kicked')
      return playerView(p.userId)
    }
    case 'ban': {
      const userId = who(cmd)
      await setFlag(state.banned, key.banned, userId, cmd.on === true)
      if (cmd.on === true) for (const p of connected.get(userId) ?? []) kick(p, 'banned')
      note(admin, `${cmd.on === true ? 'Закрыта' : 'Открыта'} игра: ${userId}`)
      return playerView(userId)
    }
    case 'mute': {
      const userId = who(cmd)
      await setFlag(state.muted, key.muted, userId, cmd.on === true)
      return playerView(userId)
    }
    case 'writer': {
      const userId = who(cmd)
      await (cmd.on === true ? redis.sadd(key.writers, userId) : redis.srem(key.writers, userId))
      return playerView(userId)
    }
    case 'go': {
      if (!admin.room) throw new Error('Сначала зайди в комнату')
      if (typeof cmd.zone !== 'string' || typeof cmd.x !== 'number' || typeof cmd.y !== 'number') throw new Error('Неверное место')
      if (!teleport(admin, cmd.zone, cmd.x, cmd.y)) throw new Error('Нет такого места')
      return null
    }
    default:
      throw new Error('В openitd это пока не работает')
  }
}

// ---- the salute over the town at midnight on New Year's Eve, Moscow time (the town clock, so a shifted one rehearses it)

const MOSCOW = 3 * 3600_000
let saluted = ''
setInterval(() => {
  const moscow = new Date(townNow() + MOSCOW)
  const year = String(moscow.getUTCFullYear())
  if (moscow.getUTCMonth() !== 0 || moscow.getUTCDate() !== 1 || moscow.getUTCHours() !== 0 || moscow.getUTCMinutes() > 1 || saluted === year) return
  saluted = year
  announce(`С Новым ${year} годом!`)
  salute()
}, 15_000).unref?.()
