/*
 * Shared scenes of the winter town that the game client draws from server state: the little train on the plaza,
 * the bonfire on the cape and fishing on the quay. The rules are those of the client's built-in offline server
 * (rules-*.js and game-*.js of /newyear/play/), so the client's own predictions agree with ours.
 */

type Point = { x: number; y: number }
const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

// ---- the bonfire: ten seats around the fire, logs keep it burning

type Seat = Point & { dir: string; flip: boolean }
const seat = (x: number, y: number, dir: string, flip = false): Seat => ({ x, y, dir, flip })
const FIRE_SEATS = [
  seat(338, 608, 'down'),
  seat(362, 608, 'down'),
  seat(438, 608, 'down'),
  seat(462, 608, 'down'),
  seat(322, 636, 'side'),
  seat(330, 664, 'side'),
  seat(478, 636, 'side', true),
  seat(470, 664, 'side', true),
  seat(388, 698, 'up'),
  seat(412, 698, 'up')
]
const FIRE_STAND = 40
const FIRE_LOG_EVERY = 1200
const FIRE_LOG_HEAT = 0.34
const FIRE_COOLING = 180_000

/** Where someone stands up from a seat when they asked to stand far from it */
const besideSeat = ({ x, y, dir, flip }: Seat) =>
  dir === 'side' ? { x: x + (flip ? 22 : -22), y } : { x, y: y + (dir === 'up' ? 18 : -20) }

export type FireState = { seats: (string | null)[]; heat: number; at: number }

export class Bonfire {
  state: FireState
  private threw = new Map<string, number>()
  constructor(
    now: number,
    private position: (id: string) => Point | undefined,
    private publish: (log?: string) => void
  ) {
    this.state = { seats: FIRE_SEATS.map(() => null), heat: 0, at: now }
  }
  private seatOf(id: string) {
    return FIRE_SEATS[this.state.seats.indexOf(id)]
  }
  private setSeat(index: number, id: string | null) {
    this.state = { ...this.state, seats: this.state.seats.map((s, i) => (i === index ? id : s)) }
    this.publish()
  }
  release(id: string) {
    this.threw.delete(id)
    const index = this.state.seats.indexOf(id)
    if (index >= 0) this.setSeat(index, null)
  }
  sit(id: string, index: number) {
    const target = FIRE_SEATS[index]
    const pos = this.position(id)
    if (this.seatOf(id)) return 'busy'
    if (!target || !pos || dist(pos, target) > 32) return 'far'
    if (this.state.seats[index]) return 'taken'
    this.setSeat(index, id)
  }
  stand(id: string, to: Point) {
    const from = this.seatOf(id)
    if (!from) return
    this.release(id)
    return dist(from, to) <= FIRE_STAND ? { x: to.x, y: to.y } : besideSeat(from)
  }
  log(id: string, now: number) {
    if (!this.seatOf(id)) return 'far'
    if (now - (this.threw.get(id) ?? -Infinity) < FIRE_LOG_EVERY) return 'busy'
    this.threw.set(id, now)
    const at = now + 620
    const heat = this.state.heat * Math.exp(-Math.max(0, at - this.state.at) / FIRE_COOLING)
    this.state = { ...this.state, heat: Math.min(1, heat + FIRE_LOG_HEAT), at }
    this.publish(id)
  }
}

// ---- the train: a loop around the plaza with two routes, five seats, three speeds

type Segment = { length: number; at: (u: number) => Point }
const TOP = 592
const BOTTOM = 680
const RIGHT = 1183
const ROUTE_LEFT = { short: 1073, long: 935 } as const
const RADIUS = 73
const SQUASH = 44 / RADIUS
const OFFSET = 16
const line = (x: number, y: number, dx: number, length: number): Segment => ({ length, at: (u) => ({ x: x + dx * u, y }) })
const arc = (cx: number, start: number): Segment => ({
  length: Math.PI * RADIUS,
  at(u) {
    const a = start - u / RADIUS
    return { x: cx + RADIUS * Math.cos(a), y: 636 + RADIUS * SQUASH * Math.sin(a) }
  }
})
const loop = (left: number) => [arc(RIGHT, Math.PI / 2), line(RIGHT, TOP, -1, RIGHT - left), arc(left, -Math.PI / 2), line(left, BOTTOM, 1, RIGHT - left)]
type Route = keyof typeof ROUTE_LEFT
const TRACKS: Record<Route, Segment[]> = { short: loop(ROUTE_LEFT.short), long: loop(ROUTE_LEFT.long) }
const trackLength = (route: Route) => TRACKS[route].reduce((sum, s) => sum + s.length, 0)
const PLATFORM = [899, 991]
const onPlatform = (p: Point) => p.y > 668 && p.x > PLATFORM[0]! && p.x < PLATFORM[1]!

function pointAt(route: Route, d: number) {
  const total = trackLength(route)
  let r = (((d + OFFSET) % total) + total) % total
  for (const segment of TRACKS[route]) {
    if (r <= segment.length) return segment.at(r)
    r -= segment.length
  }
  return TRACKS[route][0]!.at(0)
}

const PACES = [0.6, 1, 1.6]
const LEVER = { x: 1004, y: 708 }
const SPEED = 42
const ACCEL = 1.8
const EASE = 1.4
const HORN_EVERY = 1.2
const CAR_GAPS = [72, 142]
const HALF_CAR = 13
const ENGINE = 22
const DWELL = 12
const lapTime = (route: Route) => DWELL + trackLength(route) / SPEED + ACCEL

export type TrainState = {
  at: number
  u: number
  from: number
  pace: number
  last: Route
  route: Route
  next: Route
  seats: (string | null)[]
  horn: number
}

function travelled(route: Route, u: number) {
  const t = u - DWELL
  if (t <= 0) return 0
  const end = lapTime(route) - DWELL
  const a = SPEED / ACCEL / 2
  return t < ACCEL ? a * t * t : t > end - ACCEL ? trackLength(route) - a * (end - t) ** 2 : SPEED * (t - ACCEL / 2)
}

function progress(state: TrainState, now: number) {
  const elapsed = Math.max(0, (now - state.at) / 1000)
  const eased = Math.min(elapsed, EASE)
  let u = state.u + state.pace * elapsed + (state.from - state.pace) * (eased - (eased * eased) / (2 * EASE))
  let { last, route } = state
  if (u >= lapTime(route)) {
    u -= lapTime(route)
    last = u < lapTime(state.next) ? route : state.next
    u %= lapTime(state.next)
    route = state.next
  }
  const pace = state.pace + (state.from - state.pace) * (1 - eased / EASE)
  return { last, route, u, d: travelled(route, u), pace, docked: u < DWELL }
}

type Progress = ReturnType<typeof progress>
const behind = (p: Progress, back: number) => {
  const d = p.d - back
  return pointAt(d < 0 ? p.last : p.route, d)
}
const seatPoint = (p: Progress, index: number) =>
  index ? behind(p, CAR_GAPS[(index - 1) >> 1]! + (index % 2 ? -13 : HALF_CAR)) : behind(p, ENGINE)
const canLeave = (p: Progress, index: number) => {
  const at = seatPoint(p, index)
  return !onPlatform(at) && !onPlatform({ ...at, x: at.x + 24 }) && !onPlatform({ ...at, x: at.x - 24 })
}

export class Train {
  state: TrainState
  private asked = new Map<string, number>()
  constructor(
    now: number,
    private position: (id: string) => Point | undefined,
    private publish: () => void
  ) {
    this.state = { at: now, u: 0, from: 1, pace: 1, last: 'short', route: 'short', next: 'short', seats: Array(5).fill(null), horn: 0 }
  }
  private seatOf(id: string) {
    return this.state.seats.indexOf(id)
  }
  rider(id: string, now: number) {
    const index = this.seatOf(id)
    return index < 0 ? undefined : seatPoint(progress(this.state, now), index)
  }
  private anchor(now: number, change: Partial<TrainState>) {
    const { last, route, u, pace } = progress(this.state, now)
    this.state = { ...this.state, at: now, u, last, route, from: pace, ...change }
    this.publish()
  }
  private seated(index: number, id: string | null) {
    return this.state.seats.map((s, i) => (i === index ? id : s))
  }
  release(id: string, now: number) {
    this.asked.delete(id)
    const index = this.seatOf(id)
    if (index < 0) return
    const seats = this.seated(index, null)
    // the driver leaving slows the train down
    this.anchor(now, index ? { seats } : { seats, pace: 1 })
  }
  /** An error code for the client, or nothing when done; levers: the switches are unlocked */
  ask(id: string, m: Record<string, unknown>, now: number, levers: boolean): string | void {
    const index = this.seatOf(id)
    if (m.action === 'leave') return index < 0 ? 'far' : canLeave(progress(this.state, now), index) ? this.release(id, now) : 'moving'
    if (now - (this.asked.get(id) ?? -Infinity) < 250) return 'busy'
    this.asked.set(id, now)
    const p = progress(this.state, now)
    if (m.action === 'board') {
      const pos = this.position(id)
      const target = typeof m.seat === 'number' ? m.seat : -1
      if (index >= 0) return 'busy'
      if (!pos || !(target in this.state.seats)) return 'far'
      if (!p.docked) return 'moving'
      if (dist(pos, seatPoint(p, target)) > 47) return 'far'
      if (this.state.seats[target]) return 'taken'
      return this.anchor(now, { seats: this.seated(target, id) })
    }
    if (m.action === 'route') {
      const pos = this.position(id)
      if (index !== 0 && (!pos || dist(pos, LEVER) > 43)) return 'far'
      if (m.route !== 'short' && m.route !== 'long') return 'far'
      return levers ? this.anchor(now, { next: m.route }) : 'locked'
    }
    if (index < 0) return 'far'
    if (m.action === 'horn') return now - this.state.horn < HORN_EVERY * 1000 ? 'busy' : this.anchor(now, { horn: now })
    if (index) return 'far'
    const pace = typeof m.pace === 'number' ? PACES[m.pace] : undefined
    if (pace === undefined) return 'far'
    if (m.pace === 2 && !levers) return 'locked'
    this.anchor(now, { pace })
  }
}

// ---- fishing: cast, wait for a bite, strike within the window, hold for three seconds, land

const FISH: Record<string, [number, number]> = { Окунь: [12, 30], Ёрш: [8, 16], Щука: [40, 90], Налим: [30, 70], Плотва: [10, 25] }
const FISH_NAMES = Object.keys(FISH)
// the pier and the three ice holes of the quay
const FISHING_SPOTS = [
  { x: 1050, y: 514 },
  { x: 1100, y: 518 },
  { x: 1150, y: 514 },
  { x: 166, y: 487 },
  { x: 374, y: 499 },
  { x: 1442, y: 397 }
]
const SPOT_RADIUS = 24
const BITE_AFTER = 1240
const BITE_SPREAD = [2000, 5500]
const HOOKED_FOR = 60_000
const POST_CHANCE = 0.2
// after this many misses of the big pike it is guaranteed
const PIKE_PITY = 6

export type Catch = { kind: 'fish'; name: string; cm: number } | { kind: 'post' }
type Angler = { key: string; pos: Point & { zone: string }; send: (m: Record<string, unknown> & { t: string }) => void }
type Line = { phase: 'wait' | 'bite' | 'hooked'; catch: Catch; hookedAt: number; send: Angler['send']; timer: ReturnType<typeof setTimeout> }

export function fishing(onCatch: (key: string, c: Catch) => void, rand = Math.random) {
  const lines = new Map<string, Line>()
  const misses = new Map<string, number>()
  const isPike = (c: Catch) => c.kind === 'fish' && c.name === 'Щука' && c.cm >= 60
  const atSpot = (p: Angler['pos']) => p.zone === 'quay' && FISHING_SPOTS.some((s) => dist(s, p) <= SPOT_RADIUS)
  function roll(key: string): Catch {
    if ((misses.get(key) ?? 0) >= PIKE_PITY) return { kind: 'fish', name: 'Щука', cm: Math.round(60 + rand() * (FISH.Щука![1] - 60)) }
    if (rand() < POST_CHANCE) return { kind: 'post' }
    const name = FISH_NAMES[Math.floor(rand() * FISH_NAMES.length)]!
    const [min, max] = FISH[name]!
    return { kind: 'fish', name, cm: Math.round(min + rand() * (max - min)) }
  }
  function drop(key: string) {
    const line = lines.get(key)
    if (line) clearTimeout(line.timer)
    lines.delete(key)
    return line
  }
  return {
    cast(a: Angler) {
      if (lines.has(a.key)) return a.send({ t: 'fishMiss', reason: 'busy' })
      if (!atSpot(a.pos)) return a.send({ t: 'fishMiss', reason: 'far' })
      const wait = BITE_AFTER + BITE_SPREAD[0]! + rand() * (BITE_SPREAD[1]! - BITE_SPREAD[0]!)
      const line: Line = {
        phase: 'wait',
        catch: roll(a.key),
        hookedAt: 0,
        send: a.send,
        timer: setTimeout(() => {
          line.phase = 'bite'
          line.send({ t: 'fishBite', window: 900 })
          line.timer = setTimeout(() => {
            lines.delete(a.key)
            line.send({ t: 'fishMiss', reason: 'late' })
          }, 1500)
        }, wait)
      }
      lines.set(a.key, line)
    },
    strike(a: Angler) {
      const line = lines.get(a.key)
      if (!line || line.phase === 'hooked') return
      clearTimeout(line.timer)
      const bit = line.phase === 'bite'
      if (!bit || !atSpot(a.pos)) {
        lines.delete(a.key)
        return a.send({ t: 'fishMiss', reason: bit ? 'far' : 'early' })
      }
      line.phase = 'hooked'
      line.hookedAt = Date.now()
      line.timer = setTimeout(() => {
        lines.delete(a.key)
        a.send({ t: 'fishMiss', reason: 'late' })
      }, HOOKED_FOR)
      a.send({ t: 'fishHooked', catch: line.catch })
    },
    land(a: Angler) {
      if (!lines.has(a.key)) return a.send({ t: 'fishMiss', reason: 'cancelled' })
      if (lines.get(a.key)!.phase !== 'hooked') return
      const line = drop(a.key)!
      if (Date.now() - line.hookedAt < 3000) return a.send({ t: 'fishMiss', reason: 'early' })
      if (!atSpot(a.pos)) return a.send({ t: 'fishMiss', reason: 'far' })
      if (isPike(line.catch)) misses.delete(a.key)
      else misses.set(a.key, (misses.get(a.key) ?? 0) + 1)
      a.send({ t: 'fishCatch', catch: line.catch })
      onCatch(a.key, line.catch)
    },
    cancel(key: string) {
      drop(key)?.send({ t: 'fishMiss', reason: 'cancelled' })
    },
    forget(key: string) {
      drop(key)
      misses.delete(key)
    }
  }
}

// ---- duets: two players taking turns at the same game (the bagel toss at the fair), five throws each

const DUET_WAIT = 60_000
const DUET_PLAY = 60_000
const DUET_THROWS = 5
// where the spark sits for a throw: the client's own formula (fair-*.js)
export const duetMark = (seed: number, round: number) => ((seed + round) % 3) * 3 + (Math.floor(seed / 3 ** (round + 1)) % 3)

type DuetSide = { id: string; name: string; score: number; thrown: number }
type Duet = { game: number; part: string; seed: number; sides: DuetSide[]; turn: number; timer: ReturnType<typeof setTimeout> }
type DuetSend = (id: string, m: Record<string, unknown> & { t: string }) => void

export class Duets {
  private duets = new Set<Duet>()
  constructor(private send: DuetSend) {}

  private of(id: string) {
    for (const d of this.duets) if (d.sides.some((s) => s.id === id)) return d
  }
  private state(d: Duet, side: DuetSide, state: string, round = 0) {
    const other = d.sides.find((s) => s !== side)
    this.send(side.id, {
      t: 'duetState',
      id: d.game,
      part: d.part,
      state,
      round,
      value: state === 'play' ? d.seed : side.score,
      other: other?.score ?? 0,
      name: other?.name ?? '',
      yours: d.sides[d.turn] === side
    })
  }
  private end(d: Duet, state: string, only?: DuetSide) {
    clearTimeout(d.timer)
    this.duets.delete(d)
    for (const side of d.sides) if (!only || side === only) this.state(d, side, state)
  }

  join(id: string, name: string, game: unknown) {
    if (typeof game !== 'number' || !Number.isInteger(game)) return
    this.leave(id)
    const open = [...this.duets].find((d) => d.game === game && d.sides.length === 1)
    if (!open) {
      const d: Duet = {
        game,
        part: crypto.randomUUID().slice(0, 8),
        seed: Math.floor(Math.random() * 3 ** 6),
        sides: [{ id, name, score: 0, thrown: 0 }],
        turn: 0,
        timer: setTimeout(() => this.end(d, 'expired'), DUET_WAIT)
      }
      this.duets.add(d)
      return this.state(d, d.sides[0]!, 'waiting')
    }
    clearTimeout(open.timer)
    open.sides.push({ id, name, score: 0, thrown: 0 })
    open.timer = setTimeout(() => this.end(open, 'end'), DUET_PLAY)
    for (const side of open.sides) this.state(open, side, 'play')
  }

  hit(id: string, round: unknown, value: unknown) {
    const d = this.of(id)
    const side = d?.sides[d.turn]
    if (!d || d.sides.length < 2 || side?.id !== id || round !== side.thrown || typeof value !== 'number') return
    if (value === duetMark(d.seed, side.thrown)) side.score += 1
    side.thrown += 1
    d.turn = 1 - d.turn
    if (d.sides.every((s) => s.thrown >= DUET_THROWS)) return this.end(d, 'end')
    for (const s of d.sides) this.state(d, s, 'score', side.thrown)
  }

  leave(id: string) {
    const d = this.of(id)
    if (!d) return
    const rest = d.sides.find((s) => s.id !== id)
    if (rest && d.sides.length === 2) return this.end(d, 'left', rest)
    clearTimeout(d.timer)
    this.duets.delete(d)
  }
}
