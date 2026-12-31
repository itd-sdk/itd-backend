import { r as mulberry32 } from './vendor/boards'
import { hy, qc, u1, uv, wy, yy } from './vendor/town'

/*
 * Server-side scores of the winter mini-games. The client sends the seed it got from gameStart and its
 * input log; the server replays the game with the game's own code (vendor/, extracted from the bundle by
 * scripts/extract-winter-games.mjs) and takes the score of the replay, never the one the client claims.
 *
 * kurant, sled and tree are tick simulations replayed like boards-*.js does it: "<ticks since the
 * previous event><key><args joined by .>" joined by commas, stepped until the game is over.
 * mandarins logs "<ticks since the previous move><roof as one of qaol>" with no separators.
 */

type Def = {
  keys: Record<string, number>
  maxTicks: number
  maxLog: number
  create: (seed: number, rand: () => number) => unknown
  step: (state: unknown, event: Event | null, rand: () => number) => unknown
  isOver: (state: unknown) => boolean
  score: (state: unknown) => number
}
type Event = { tick: number; key: string; args: number[] }

const DEFS: Record<string, Def> = { kurant: u1, sled: qc, tree: uv }
export const SCORED_GAMES = [...Object.keys(DEFS), 'mandarins']

const PART = /^(\d{1,6})([a-z])(-?\d{1,6}(?:\.-?\d{1,6})*)?$/

function parseLog(log: string, keys: Record<string, number>): Event[] | null {
  if (log === '') return []
  const events: Event[] = []
  let tick = 0
  for (const part of log.split(',')) {
    const m = PART.exec(part)
    if (!m) return null
    const delta = Number(m[1])
    const key = m[2]!
    const args = m[3] === undefined ? [] : m[3].split('.').map(Number)
    if (delta < 1 || keys[key] !== args.length) return null
    tick += delta
    events.push({ tick, key, args })
  }
  return events
}

type Replay = { score: number; ticks: number }

function replayTicks(def: Def, seed: number, log: string): Replay | null {
  if (log.length > def.maxLog) return null
  const events = parseLog(log, def.keys)
  if (!events || (events.at(-1)?.tick ?? 0) > def.maxTicks) return null
  const rand = mulberry32(seed)
  const state = def.create(seed, rand)
  let tick = 0
  let next = 0
  while (!def.isOver(state)) {
    if (tick >= def.maxTicks) return null
    tick++
    const event = events[next]?.tick === tick ? events[next++]! : null
    def.step(state, event, rand)
  }
  return next < events.length ? null : { score: def.score(state), ticks: tick }
}

// mandarins has no limits of its own: a game can go on while the player keeps catching
const MANDARINS_MAX_LOG = 40_000
export const MANDARINS_MAX_TICKS = 60 * 60 * 60

function replayMandarins(seed: number, log: string): Replay | null {
  if (log.length > MANDARINS_MAX_LOG) return null
  const moves = new Map<number, number>()
  const part = /(\d{1,6})([a-z])/y
  let tick = 0
  let last = -Infinity
  while (part.lastIndex < log.length) {
    const m = part.exec(log)
    if (!m) return null
    tick += Number(m[1])
    const spot = wy.indexOf(m[2]!)
    // the client records a move at most every second tick
    if (spot < 0 || tick < 1 || tick - last < 2) return null
    moves.set(tick, spot)
    last = tick
  }
  const state = hy(seed)
  while (!state.isOver) {
    if (state.tick >= MANDARINS_MAX_TICKS) return null
    yy(state, moves.get(state.tick + 1) ?? null)
  }
  return state.tick < last ? null : { score: state.score, ticks: state.tick }
}

// the mandarins scoreboard shows four digits and the boards keep no more, though the game goes on
const SCORE_CAP: Record<string, number> = { mandarins: 9999 }

/** What a verified score is stored as */
export const boardScore = (game: string, score: number) => Math.min(score, SCORE_CAP[game] ?? Infinity)

/** The score a log earns and how long the game lasted, or null if the client's game could not have produced it */
export function replayGame(game: string, seed: number, log: string): Replay | null {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return null
  if (game === 'mandarins') return replayMandarins(seed, log)
  const def = DEFS[game]
  return def ? replayTicks(def, seed, log) : null
}

export const replayScore = (game: string, seed: number, log: string) => replayGame(game, seed, log)?.score ?? null

// the games step 60 times a second (mandarins 30) and never run ahead of the clock
const TICKS_PER_SECOND: Record<string, number> = { mandarins: 30 }

/** The shortest real time a game can take, with a margin for clocks that run a little fast */
export const minGameMs = (game: string, ticks: number) => ((ticks * 1000) / (TICKS_PER_SECOND[game] ?? 60)) * 0.9
