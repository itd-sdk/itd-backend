import { describe, expect, test } from 'bun:test'
import golden from './fixtures/winter-games.json'
import { boardScore, minGameMs, replayGame, replayScore } from '../src/modules/winter/games'
import { hy, Sy, yy } from '../src/modules/winter/games/vendor/town'
import { bestKurantLog } from './helpers'

describe('winter mini-game replays', () => {
  // logs played by the games' own bots (with random mistakes) and scored by the original bundle in Chromium
  test('the same scores as the game itself', () => {
    expect(golden.length).toBe(48)
    for (const g of golden) expect([g.game, g.seed, replayScore(g.game, g.seed, g.log)]).toEqual([g.game, g.seed, g.score])
  })

  test('the best kurant log', () => {
    expect(replayScore('kurant', 123456, bestKurantLog(123456))).toBe(19640)
    expect(replayScore('kurant', 1, bestKurantLog(1))).toBe(19540)
    // a game played by hand: the same notes, the midnight strike a tick early (95 instead of 100, x5 x4)
    const byHand =
      '170d,2u,142d,2u,142d,2u,142d,2u,70d,1u,71d,2u,62d,2u,30d,2u,30d,2u,62d,2u,62d,2u,62d,2u,62d,2u,30d,2u,30d,2u,62d,2u,62d,138u,54d,2u,62d,2u,62d,2u,30d,2u,30d,2u,62d,2u,54d,2u,26d,2u,26d,2u,26d,2u,26d,2u,54d,2u,26d,2u,26d,2u,26d,2u,26d,1u,55d,2u,54d,2u,23d,2u,23d,2u,23d,2u,23d,2u,48d,2u,23d,2u,23d,2u,48d,2u,23d,2u,23d,2u,23d,2u,23d,2u,23d,2u,22d,2u'
    expect(replayScore('kurant', 823746184, byHand)).toBe(19440)
    expect(replayScore('kurant', 823746184, bestKurantLog(823746184))).toBe(19540)
  })

  test('logs the client could not have sent', () => {
    const log = bestKurantLog(1)
    expect(replayScore('kurant', 1, log.replace(/^170d/, '0d'))).toBeNull() // two events on one tick
    expect(replayScore('kurant', 1, log.replace(/^170d/, '170x'))).toBeNull() // an unknown key
    expect(replayScore('kurant', 1, log.replace(/^170d/, '170d5'))).toBeNull() // arguments the key has none of
    expect(replayScore('kurant', 1, `${log},1d`)).toBe(19_520) // a stray press before the end costs 20
    expect(replayScore('kurant', 1, `${log},20d`)).toBeNull() // a press after the end
    expect(replayScore('kurant', 1, `${log},${'1d,1u,'.repeat(3000)}1d`)).toBeNull() // too long
    expect(replayScore('kurant', 1, '')).toBe(0) // a game with no presses at all is a real game
    expect(replayScore('kurant', 2 ** 32, log)).toBeNull()
    expect(replayScore('snowballs', 1, log)).toBeNull()
    // the wrong seed gives other bells: the presses no longer hit them all
    expect(replayScore('kurant', 2, log)).toBeLessThan(19540)

    const mandarins = golden.find((g) => g.game === 'mandarins' && g.log.length > 4)!
    expect(replayScore('mandarins', mandarins.seed, mandarins.log)).toBe(mandarins.score)
    expect(replayScore('mandarins', 1, '1a1q')).toBeNull() // moves on neighbouring ticks
    expect(replayScore('mandarins', 1, '0a')).toBeNull()
    expect(replayScore('mandarins', 1, '5z')).toBeNull()
    expect(replayScore('mandarins', 1, '999999a')).toBeNull() // a move after the game is over
  })
  test('a long mandarins game is accepted and kept as 9999', () => {
    // catch everything but icicles until the score passes the four digits of the scoreboard
    const seed = 12345
    const s: any = hy(seed)
    const moves: { tick: number; spot: number }[] = []
    let last = -Infinity
    while (!s.isOver && s.score < 10_050) {
      let spot: number | null = null
      const next = [...s.items].sort((a: any, b: any) => b.step - a.step)[0]
      if (next) {
        const want = next.kind === 'icicle' ? (next.roof === s.hero ? (next.roof + 1) % 4 : s.hero) : next.roof
        if (want !== s.hero && s.tick + 1 - last >= 2) {
          spot = want
          moves.push({ tick: s.tick + 1, spot: want })
          last = s.tick + 1
        }
      }
      yy(s, spot)
    }
    const score = replayScore('mandarins', seed, Sy(moves))!
    expect(score).toBeGreaterThan(9999)
    expect(boardScore('mandarins', score)).toBe(9999)
    expect(boardScore('kurant', 19_640)).toBe(19_640)
  })
  test('how long a game takes at the least', () => {
    expect(replayGame('kurant', 1, bestKurantLog(1))).toEqual({ score: 19_540, ticks: 2628 })
    expect(minGameMs('kurant', 2628)).toBeCloseTo(43_800 * 0.9)
    expect(minGameMs('mandarins', 300)).toBeCloseTo(10_000 * 0.9) // 30 ticks a second
  })
})
