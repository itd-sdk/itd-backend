/*
 * The elimination snowball fight at the snow fort on the hill. The client (pylon-*.js and the fight overlay in
 * game-*.js) draws {phase, at, fighters, gifts} and shrinks the circle itself from the fight's start; the rules of
 * who loses a life are ours: a snowball from another fighter, or a cold spell outside the circle.
 */

type Point = { x: number; y: number }

const CENTER = { zone: 'hill', x: 880, y: 652 }
const SQUASH = 0.84
// circle radius by milliseconds into the fight
const RADIUS: [number, number][] = [
  [0, 142],
  [12_000, 142],
  [32_000, 92],
  [42_000, 92],
  [60_000, 46],
  [70_000, 46],
  [85_000, 0]
]
const WALLS = [
  { x: 790, y: 576, w: 180, h: 9 },
  { x: 790, y: 708, w: 180, h: 9 },
  { x: 818 - 14, y: 656 - 6, w: 28, h: 7 },
  { x: 942 - 14, y: 656 - 6, w: 28, h: 7 }
]
const GATHER = 20_000
const COUNT = 3_000
const OVER = 15_000
const MAX_FIGHTERS = 8
const LIVES = 3
const JOIN_REACH = 200
// a fighter just hurt can't be hurt again while it flashes
const SHIELD = 1_100
const COLD_EVERY = 2_000
const GIFT_EVERY = 6_000
const GIFT_REACH = 24
const GIFTS = ['heart', 'tea', 'snow'] as const

export function radiusAt(ms: number) {
  const i = RADIUS.findIndex(([t]) => t > ms)
  if (i < 0) return RADIUS.at(-1)![1]
  if (i === 0) return RADIUS[0]![1]
  const [t0, r0] = RADIUS[i - 1]!
  const [t1, r1] = RADIUS[i]!
  return r0 + ((r1 - r0) * (ms - t0)) / (t1 - t0)
}

const fromCenter = (p: Point) => Math.hypot(p.x - CENTER.x, (p.y - CENTER.y) / SQUASH)
const inWall = (p: Point) => WALLS.some((w) => p.x >= w.x && p.x <= w.x + w.w && p.y >= w.y && p.y <= w.y + w.h)

/** Where a fighter's light snowball stops: the fort walls catch it (heavy ones fly over) */
export function clipThrow(from: Point, to: Point, flight: number) {
  const length = Math.hypot(to.x - from.x, to.y - from.y)
  for (let d = 20; d < length; d += 3) {
    const p = { x: from.x + ((to.x - from.x) * d) / length, y: from.y + ((to.y - from.y) * d) / length }
    if (inWall(p)) return { tx: p.x, ty: p.y, flight: d / 290 }
  }
  return { tx: to.x, ty: to.y, flight }
}

type Fighter = { id: string; name: string; lives: number; place: number }
type Gift = { id: number; kind: (typeof GIFTS)[number]; x: number; y: number }
export type Fight = { phase: 'gather' | 'count' | 'fight' | 'over'; at: number; fighters: Fighter[]; gifts: Gift[] }

type Hooks = {
  publish: (fight: Fight | null, hurt?: { id: string; by?: string }) => void
  error: (id: string, reason: string) => void
  position: (id: string) => (Point & { zone: string }) | undefined
  name: (id: string) => string
  refill: (id: string) => void
}

export class Snowfight {
  fight: Fight | null = null
  private hurtAt = new Map<string, number>()
  private coldAt = new Map<string, number>()
  private giftAt = 0
  private nextGift = 1
  constructor(private hooks: Hooks) {}

  private fighter(id: string) {
    return this.fight?.fighters.find((f) => f.id === id)
  }
  /** Still standing in a fight that is on */
  active(id: string) {
    const f = this.fighter(id)
    return !!f && !f.place && (this.fight!.phase === 'count' || this.fight!.phase === 'fight')
  }

  op(id: string, op: unknown, now: number) {
    if (op === 'join') return this.join(id, now)
    if (op === 'leave') return this.release(id, now)
    if (op === 'start' && this.fight?.phase === 'gather' && this.fighter(id)) this.begin(now)
  }

  private join(id: string, now: number) {
    const pos = this.hooks.position(id)
    if (!pos || pos.zone !== CENTER.zone || fromCenter(pos) > JOIN_REACH) return this.hooks.error(id, 'far')
    if (this.fight?.phase === 'count' || this.fight?.phase === 'fight') return this.hooks.error(id, this.fighter(id) ? 'busy' : 'running')
    if (!this.fight || this.fight.phase === 'over') this.fight = { phase: 'gather', at: now + GATHER, fighters: [], gifts: [] }
    if (this.fighter(id)) return
    if (this.fight.fighters.length >= MAX_FIGHTERS) return this.hooks.error(id, 'full')
    this.fight.fighters.push({ id, name: this.hooks.name(id), lives: LIVES, place: 0 })
    this.hooks.publish(this.fight)
  }

  release(id: string, now: number) {
    const fight = this.fight
    const f = this.fighter(id)
    if (!fight || !f) return
    if (fight.phase === 'gather' || fight.phase === 'over') {
      fight.fighters = fight.fighters.filter((x) => x !== f)
      if (!fight.fighters.length) this.fight = null
      return this.hooks.publish(this.fight)
    }
    if (!f.place) this.knockOut(f, now)
  }

  private begin(now: number) {
    const fight = this.fight!
    if (fight.fighters.length < 2) {
      // nobody came to fight
      this.fight = null
      return this.hooks.publish(null)
    }
    fight.phase = 'count'
    fight.at = now + COUNT
    this.hooks.publish(fight)
  }

  private knockOut(f: Fighter, now: number, hurt?: { id: string; by?: string }) {
    const fight = this.fight!
    f.lives = 0
    f.place = fight.fighters.filter((x) => !x.place).length
    const standing = fight.fighters.filter((x) => !x.place)
    if (standing.length <= 1) {
      for (const s of standing) s.place = 1
      fight.phase = 'over'
      fight.at = now
      fight.gifts = []
    }
    this.hooks.publish(fight, hurt)
  }

  private hurt(id: string, now: number, by?: string) {
    const f = this.fighter(id)
    if (!f || f.place || now - (this.hurtAt.get(id) ?? -Infinity) < SHIELD) return
    this.hurtAt.set(id, now)
    const hurt = { id, ...(by && { by }) }
    if (f.lives <= 1) return this.knockOut(f, now, hurt)
    f.lives -= 1
    this.hooks.publish(this.fight, hurt)
  }

  /** A snowball landed on a player; true when it counted in the fight */
  hit(by: string, target: string, now: number) {
    if (this.fight?.phase !== 'fight' || !this.active(by) || !this.active(target)) return false
    this.hurt(target, now, by)
    return true
  }

  tick(now: number) {
    const fight = this.fight
    if (!fight) return
    if (fight.phase === 'gather' && now >= fight.at) return this.begin(now)
    if (fight.phase === 'count' && now >= fight.at) {
      fight.phase = 'fight'
      fight.at = now
      this.giftAt = now
      this.coldAt.clear()
      return this.hooks.publish(fight)
    }
    if (fight.phase === 'over' && now - fight.at >= OVER) {
      this.fight = null
      return this.hooks.publish(null)
    }
    if (fight.phase !== 'fight') return
    const radius = radiusAt(now - fight.at)
    for (const f of fight.fighters.filter((x) => !x.place)) {
      const pos = this.hooks.position(f.id)
      if (!pos || pos.zone !== CENTER.zone) {
        this.knockOut(f, now)
        if (this.fight?.phase !== 'fight') return
        continue
      }
      if (fromCenter(pos) <= radius) {
        this.coldAt.delete(f.id)
      } else if (!this.coldAt.has(f.id)) {
        this.coldAt.set(f.id, now)
      } else if (now - this.coldAt.get(f.id)! >= COLD_EVERY) {
        this.coldAt.set(f.id, now)
        this.hurt(f.id, now)
        if (this.fight?.phase !== 'fight') return
      }
      const gift = fight.gifts.find((g) => Math.hypot(g.x - pos.x, g.y - pos.y) < GIFT_REACH)
      if (gift) {
        fight.gifts = fight.gifts.filter((g) => g !== gift)
        if (gift.kind === 'snow') this.hooks.refill(f.id)
        else f.lives = Math.min(LIVES, f.lives + 1)
        this.hooks.publish(fight)
      }
    }
    if (now - this.giftAt >= GIFT_EVERY && fight.gifts.length < 3 && radius > 30) {
      this.giftAt = now
      const a = Math.random() * Math.PI * 2
      const r = Math.sqrt(Math.random()) * radius * 0.7
      const spot = { x: Math.round(CENTER.x + Math.cos(a) * r), y: Math.round(CENTER.y + Math.sin(a) * r * SQUASH) }
      if (!inWall(spot)) {
        fight.gifts.push({ id: this.nextGift++, kind: GIFTS[Math.floor(Math.random() * GIFTS.length)]!, ...spot })
        this.hooks.publish(fight)
      }
    }
  }
}
