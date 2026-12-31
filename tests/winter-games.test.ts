import { describe, expect, test } from 'bun:test'
import golden from './fixtures/winter-games.json'
import { replayScore } from '../src/modules/winter/games'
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
})
