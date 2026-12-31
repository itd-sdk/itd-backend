import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm'
import { Elysia } from 'elysia'
import { config } from '../../config'
import { db } from '../../db/client'
import { accounts, follows, users, winterPlayers, winterScores } from '../../db/schema'
import { errorMeta, logger } from '../../lib/logger'
import { redis, rk } from '../../redis'
import { eventView, isBanned, isMuted, isOff, loadState, rememberSpeech, reportSpeech, runAdmin } from './admin'
import { addProgress, readProgress, type Progress } from './progress'
import { furniture, gramophone, knock, loadHouse } from './homes'
import { fishing } from './scenes'
import { boardScore, minGameMs, replayGame, SCORED_GAMES } from './games'
import {
  askFire,
  askTrain,
  connect,
  connected,
  disconnect,
  duet,
  join,
  leave,
  move,
  players,
  publicRooms,
  relay,
  scene,
  scoop,
  street,
  throwBall,
  type Outgoing,
  type Player
} from './world'

/*
 * The game socket, /newyear/ws. The client sends JSON {t: ...}; the first message is
 * {t: "hello", token, look, ...} with a ticket from /newyear/api/ticket, the server answers {t: "welcome", id}.
 * Binary position frames (motion 3) are not offered: the client then sends {t: "move"} and gets {t: "state"}.
 */

type Session = {
  player: Player | null
  staff: boolean
  progress: Progress | null
  // the seed of each game the player started, and when
  seeds: Map<string, { seed: number; at: number }>
  budget: number
  budgetAt: number
  closed: boolean
}

const sessions = new Map<string, Session>()
const byPlayer = new Map<string, Session>()
// up to 40 messages a second on average, bursts of 80
const RATE = 40
const BURST = 80

export const ticketKey = (token: string) => rk('winter', 'ticket', token)
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')

async function saveProgress(userId: string, progress: Progress) {
  await db.update(winterPlayers).set({ progress, updatedAt: new Date() }).where(eq(winterPlayers.userId, userId))
}

// fishing on the quay; a catch counts toward the angler's progress here, the client doesn't report it
const sea = fishing(async (playerId, caught) => {
  const session = byPlayer.get(playerId)
  if (!session?.player || !session.progress) return
  const unlocked = addProgress(session.progress, { kind: 'catch', catch: caught })
  if (unlocked === null) return
  await saveProgress(session.player.userId, session.progress)
  session.player.send({ t: 'progress', progress: session.progress, unlocked })
})

async function friendsOf(userId: string) {
  // mutual follows
  const rows = await db
    .select({ id: users.id, name: users.displayName, handle: users.username, avatar: users.avatar })
    .from(follows)
    .innerJoin(users, eq(users.id, follows.followingId))
    .where(
      and(
        eq(follows.followerId, userId),
        sql`exists (select 1 from ${follows} f2 where f2.follower_id = ${follows.followingId} and f2.following_id = ${userId})`
      )
    )
    .limit(200)
  return rows.map((r) => {
    const room = players.get(r.id)?.room
    return { ...r, online: connected.has(r.id), room: room ? { code: room.code, players: room.players.size } : null }
  })
}

async function board(game: string, userId: string, limit: number) {
  const top = await db
    .select({ id: users.id, name: users.displayName, score: winterScores.score })
    .from(winterScores)
    .innerJoin(users, eq(users.id, winterScores.userId))
    .where(eq(winterScores.game, game))
    .orderBy(desc(winterScores.score), winterScores.updatedAt)
    .limit(limit)
  const [mine] = await db
    .select({ score: winterScores.score })
    .from(winterScores)
    .where(and(eq(winterScores.game, game), eq(winterScores.userId, userId)))
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(winterScores).where(eq(winterScores.game, game))
  let me: { rank: number; score: number } | null = null
  if (mine) {
    const [{ above }] = await db
      .select({ above: sql<number>`count(*)::int` })
      .from(winterScores)
      .where(and(eq(winterScores.game, game), gt(winterScores.score, mine.score)))
    me = { rank: above + 1, score: mine.score }
  }
  return { top: top.map((r, i) => ({ rank: i + 1, ...r, me: r.id === userId })), me, total }
}

async function hello(session: Session, m: Record<string, unknown>, send: (message: Outgoing) => void, close: () => void) {
  const userId = typeof m.token === 'string' ? await redis.getdel(ticketKey(m.token)) : null
  await loadState()
  if (!userId || !config.winter.enabled) {
    send({ t: 'error', code: config.winter.enabled ? 'unauthorized' : 'closed' })
    return close()
  }
  const [user] = await db
    .select({ id: users.id, name: users.displayName, handle: users.username, roles: accounts.roles, banned: users.isBanned })
    .from(users)
    .innerJoin(accounts, eq(accounts.id, users.id))
    .where(eq(users.id, userId))
  if (!user || user.banned || isBanned(user.id)) {
    send({ t: 'error', code: user ? 'banned' : 'unauthorized' })
    return close()
  }
  let [row] = await db.select().from(winterPlayers).where(eq(winterPlayers.userId, userId))
  if (!row) {
    ;[row] = await db.insert(winterPlayers).values({ userId, progress: readProgress(null) }).onConflictDoNothing().returning()
    row ??= (await db.select().from(winterPlayers).where(eq(winterPlayers.userId, userId)))[0]!
  }
  if (session.closed) return
  session.progress = readProgress(row.progress)
  session.staff = user.roles.includes('admin')
  const look = row.look ?? (m.look && typeof m.look === 'object' ? (m.look as Record<string, unknown>) : null)
  session.player = {
    id: crypto.randomUUID().slice(0, 8),
    userId,
    account: userId,
    name: user.name,
    handle: user.handle,
    look,
    pos: { x: 0, y: 0, dir: 'down', flip: false, moving: false, zone: 'plaza' },
    doing: null,
    ammo: 3,
    lastScoop: -Infinity,
    lastThrow: -Infinity,
    room: null,
    dirty: false,
    staff: session.staff,
    send
  }
  await loadHouse(session.player)
  if (session.closed) return
  connect(session.player)
  byPlayer.set(session.player.id, session)
  send({ t: 'welcome', id: session.player.id, itdId: userId, event: eventView(), ...(session.staff && { staff: 'all' }) })
}

async function handle(session: Session, m: Record<string, unknown>) {
  const player = session.player!
  const send = player.send
  switch (m.t) {
    case 'join': {
      if (isOff('entry') && !session.staff && !player.room) return send({ t: 'error', code: 'closed' })
      const error = join(player, (m.join ?? {}) as Record<string, unknown>)
      if (error) send({ t: 'error', code: error })
      return
    }
    case 'leave':
      return leave(player)
    case 'move':
      return move(player, m)
    case 'scene':
      return scene(player, typeof m.sequence === 'number' ? m.sequence : 0)
    case 'show':
      if (m.op === 'clock') send({ t: 'showClock', sent: typeof m.sent === 'number' ? m.sent : 0, now: Date.now() })
      return
    case 'look': {
      if (!m.look || typeof m.look !== 'object' || JSON.stringify(m.look).length > 4096) return
      player.look = m.look as Record<string, unknown>
      relay(player, { t: 'look', id: player.id, look: player.look })
      await db.update(winterPlayers).set({ look: player.look, updatedAt: new Date() }).where(eq(winterPlayers.userId, player.userId))
      return
    }
    case 'doing': {
      const doing = { screen: str(m.screen, 32) || null, pose: str(m.pose, 32) || null }
      player.doing = doing
      return relay(player, { t: 'doing', id: player.id, doing })
    }
    case 'emote':
      if (typeof m.emote === 'string') relay(player, { t: 'emote', id: player.id, emote: m.emote.slice(0, 32) })
      return
    case 'say': {
      const text = str(m.text, 200).trim()
      if (!text || !player.room) return
      if (isMuted(player.userId)) return send({ t: 'speechNotice', text: 'Чат для тебя закрыт' })
      if (isOff('chat') && !session.staff) return send({ t: 'speechNotice', text: 'Чат в городе на время выключен' })
      const key = crypto.randomUUID()
      rememberSpeech(key, { text, sender: { id: player.userId, name: player.name, handle: '@' + player.handle } })
      relay(player, { t: 'said', id: player.id, name: player.name, account: player.account, key, text, zone: player.pos.zone }, true)
      return
    }
    case 'reportSpeech':
      if (typeof m.key === 'string' && (await reportSpeech(player.userId, m.key))) {
        send({ t: 'speechNotice', text: 'Жалоба отправлена. Спасибо!' })
      }
      return
    case 'train':
      return askTrain(player, m)
    case 'fire':
      return askFire(player, m)
    case 'snowfight':
      return player.room?.fight.op(player.id, m.op, Date.now())
    case 'street':
      return street(player, m)
    case 'duet':
      return duet(player, m)
    case 'fishCast':
    case 'fishStrike':
    case 'fishLand': {
      if (!player.room) return
      const angler = { key: player.id, pos: player.pos, send }
      return m.t === 'fishCast' ? sea.cast(angler) : m.t === 'fishStrike' ? sea.strike(angler) : sea.land(angler)
    }
    case 'knock':
      return knock(player, m.id)
    case 'record':
      return gramophone(player, m)
    case 'furniture':
      return furniture(player, m)
    case 'fishCancel':
      return sea.cancel(player.id)
    case 'admin': {
      const id = typeof m.id === 'number' ? m.id : 0
      if (!session.staff) return send({ t: 'admin', id, ok: false, error: 'Нет доступа' })
      try {
        const data = await runAdmin(player, (m.cmd ?? {}) as Record<string, unknown>)
        return send({ t: 'admin', id, ok: true, data })
      } catch (error) {
        return send({ t: 'admin', id, ok: false, error: error instanceof Error ? error.message : 'Не получилось' })
      }
    }
    case 'scoop':
      return scoop(player)
    case 'throw':
      return throwBall(player, m)
    case 'presence': {
      const ids = Array.isArray(m.itdIds) ? m.itdIds.filter((id): id is string => typeof id === 'string').slice(0, 200) : []
      return send({ t: 'presence', online: ids.filter((id) => connected.has(id)) })
    }
    case 'rooms':
      return send({ t: 'rooms', rooms: publicRooms() })
    case 'itdMe':
      return send({
        t: 'itdMe',
        me: { id: player.userId, name: player.name, handle: player.handle, avatar: null, look: player.look },
        guest: false,
        progress: session.progress
      })
    case 'itdFriends':
      return send({ t: 'itdFriends', friends: await friendsOf(player.userId) })
    case 'itdNotifications':
      return send({ t: 'itdNotifications', items: [] })
    case 'invite': {
      const targets = typeof m.itdId === 'string' ? connected.get(m.itdId) : undefined
      if (!targets || !player.room) return send({ t: 'error', code: 'not-online' })
      for (const target of targets) {
        target.send({ t: 'invite', from: { id: player.userId, name: player.name }, code: player.room.code, kind: player.room.kind })
      }
      return send({ t: 'invited', itdId: m.itdId })
    }
    case 'progressAdd': {
      const unlocked = addProgress(session.progress!, m.event)
      if (unlocked === null) return send({ t: 'error', code: 'bad-request' })
      await saveProgress(player.userId, session.progress!)
      return send({ t: 'progress', progress: session.progress, unlocked })
    }
    case 'gameStart': {
      const game = str(m.game, 32)
      if (!game || !SCORED_GAMES.includes(game)) return send({ t: 'gameError', game, code: 'unknown-game' })
      const seed = crypto.getRandomValues(new Uint32Array(1))[0]!
      session.seeds.set(game, { seed, at: Date.now() })
      return send({ t: 'gameSeed', game, seed })
    }
    case 'gameSubmit': {
      const game = str(m.game, 32)
      if (!game) return
      // bad-seed makes a client that re-sends after a reconnect fall back to the board
      const started = session.seeds.get(game)
      if (!started || started.seed !== m.seed) return send({ t: 'gameError', game, code: 'bad-seed' })
      session.seeds.delete(game)
      const replay = typeof m.inputs === 'string' ? replayGame(game, started.seed, m.inputs) : null
      if (!replay) return send({ t: 'gameError', game, code: 'bad-log' })
      if (replay.score !== m.score) return send({ t: 'gameError', game, code: 'bad-score' })
      // a game cannot end sooner than its ticks take to play
      if (Date.now() - started.at < minGameMs(game, replay.ticks)) return send({ t: 'gameError', game, code: 'too-fast' })
      const score = boardScore(game, replay.score)
      await db
        .insert(winterScores)
        .values({ userId: player.userId, game, score })
        .onConflictDoUpdate({
          target: [winterScores.userId, winterScores.game],
          set: { score: sql`greatest(${winterScores.score}, excluded.score)`, updatedAt: sql`case when excluded.score > ${winterScores.score} then now() else ${winterScores.updatedAt} end` }
        })
      const { me } = await board(game, player.userId, 0)
      return send({ t: 'gameResult', game, score, rank: me?.rank ?? 0, best: me?.score ?? score })
    }
    case 'gameTop': {
      const game = str(m.game, 32)
      const limit = Math.min(50, Math.max(1, typeof m.limit === 'number' ? m.limit : 10))
      return send({ t: 'gameBoard', game, ...(await board(game, player.userId, limit)) })
    }
    case 'friendsTop': {
      const game = str(m.game, 32)
      const ids = [player.userId, ...(await friendsOf(player.userId)).map((f) => f.id)]
      const rows = await db
        .select({ id: users.id, name: users.displayName, score: winterScores.score })
        .from(winterScores)
        .innerJoin(users, eq(users.id, winterScores.userId))
        .where(and(eq(winterScores.game, game), inArray(winterScores.userId, ids)))
        .orderBy(desc(winterScores.score))
      return send({ t: 'friendsBoard', game, rows: rows.map((r, i) => ({ rank: i + 1, ...r, me: r.id === player.userId })) })
    }
    default:
      // the game's other parts (daily quests, sled races, …) have no server in openitd yet
      return
  }
}

export const winterSocketModule = new Elysia().ws('/ws', {
  idleTimeout: 60,
  maxPayloadLength: 64 * 1024,

  open(ws) {
    sessions.set(ws.id, { player: null, staff: false, progress: null, seeds: new Map(), budget: BURST, budgetAt: Date.now(), closed: false })
  },

  async message(ws, raw) {
    const session = sessions.get(ws.id)
    if (!session || session.closed) return
    const now = Date.now()
    session.budget = Math.min(BURST, session.budget + ((now - session.budgetAt) / 1000) * RATE)
    session.budgetAt = now
    if (--session.budget < 0) {
      ws.send(JSON.stringify({ t: 'error', code: 'rate-limited' }))
      return
    }
    let m: unknown = raw
    if (typeof raw === 'string') {
      try {
        m = JSON.parse(raw)
      } catch {
        return
      }
    }
    if (!m || typeof m !== 'object' || Array.isArray(m)) return
    const message = m as Record<string, unknown>
    const send = (out: Outgoing) => {
      if (!session.closed) ws.send(JSON.stringify(out))
    }
    try {
      if (message.t === 'hello') {
        if (!session.player) await hello(session, message, send, () => ws.close(4001, 'unauthorized'))
        return
      }
      if (session.player) await handle(session, message)
    } catch (error) {
      logger.warn('winter socket message failed', errorMeta(error))
    }
  },

  close(ws) {
    const session = sessions.get(ws.id)
    sessions.delete(ws.id)
    if (!session) return
    session.closed = true
    if (session.player) {
      sea.forget(session.player.id)
      byPlayer.delete(session.player.id)
      disconnect(session.player)
    }
  }
})
