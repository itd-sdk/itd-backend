/*
 * A player's progress in the winter game and its achievements, as the game client counts them
 * (its offline mode keeps the same object in localStorage).
 */

export type Progress = {
  fish: number
  posts: number
  bestFish: { name: string; cm: number } | null
  hits: number
  items: string[]
  games: Record<string, unknown>
  achievements: string[]
}

const MAX_ITEMS = 200

export const newProgress = (): Progress => ({ fish: 0, posts: 0, bestFish: null, hits: 0, items: [], games: {}, achievements: [] })

const ACHIEVEMENTS: { id: string; earned: (p: Progress) => boolean }[] = [
  { id: 'first-fish', earned: (p) => p.fish >= 1 },
  { id: 'angler', earned: (p) => p.fish >= 25 },
  { id: 'pike', earned: (p) => p.bestFish?.name === 'Щука' && p.bestFish.cm >= 60 },
  { id: 'sniper', earned: (p) => p.hits >= 10 },
  { id: 'snow-storm', earned: (p) => p.hits >= 100 },
  { id: 'collector', earned: (p) => p.items.length >= 5 }
]

// fish of the game and their sizes, cm
const FISH: Record<string, [number, number]> = { Окунь: [12, 30], Ёрш: [8, 16], Щука: [40, 90], Налим: [30, 70], Плотва: [10, 25] }

export function readProgress(stored: unknown): Progress {
  const p = { ...newProgress(), ...(stored && typeof stored === 'object' ? stored : {}) } as Progress
  return p
}

/** Applies an event of the game ({kind: "hit" | "item" | "catch"}); returns the achievements it unlocked */
export function addProgress(p: Progress, event: unknown): string[] | null {
  if (!event || typeof event !== 'object') return null
  const e = event as { kind?: unknown; item?: unknown; catch?: unknown }
  if (e.kind === 'hit') p.hits += 1
  else if (e.kind === 'item') {
    if (typeof e.item !== 'string' || e.item.length > 64) return null
    if (!p.items.includes(e.item) && p.items.length < MAX_ITEMS) p.items.push(e.item)
  } else if (e.kind === 'catch') {
    const c = e.catch as { kind?: unknown; name?: unknown; cm?: unknown } | undefined
    if (c?.kind === 'post') p.posts += 1
    else {
      const range = typeof c?.name === 'string' ? FISH[c.name] : undefined
      if (!range || typeof c!.cm !== 'number' || c!.cm < range[0] || c!.cm > range[1]) return null
      const fish = { name: c!.name as string, cm: Math.round(c!.cm) }
      p.fish += 1
      if (!p.bestFish || fish.cm > p.bestFish.cm) p.bestFish = fish
    }
  } else return null
  const unlocked = ACHIEVEMENTS.filter((a) => !p.achievements.includes(a.id) && a.earned(p)).map((a) => a.id)
  p.achievements.push(...unlocked)
  return unlocked
}
