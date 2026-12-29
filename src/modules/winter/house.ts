import { and, eq, inArray } from 'drizzle-orm'
import { db } from '../../db/client'
import { users, winterHouses, winterPlayers } from '../../db/schema'

/*
 * Houses on the lane behind the yard (parlour-*.js of the game). A player moves into one of three models, arranges
 * the furniture on a 17x11 grid and may open the door to guests. The layout rules are the client's (rules-*.js):
 * the server checks a layout the same way before saving it. In openitd there are no lights to pay with: the house,
 * everything in the shop and the small things of the fair are free (the build takes the prices out of the game).
 */

const MODELS = 3

type Item = { k: string; x: number; y: number; r: number; top?: boolean }
export type Layout = { wall: number; floor: number; items: Item[] }

// ---- the catalogue: 17 kinds of furniture in 4 sets, and 18 small things
const NAMES: Record<string, string> = { fir: 'Ёлка', table: 'Стол', seat: 'Табурет', lamp: 'Лампа', mat: 'Ковёр', fire: 'Печь' }
const KINDS = ['Лампа', 'Обои', 'Пол', 'Ковёр', 'Кресла', 'Полка', 'Диван', 'Камин', 'Подушка', 'Фикус', 'Часы', 'Снежный шар', 'Сундук', 'Комод', 'Лошадка', 'Патефон', 'Стол']
const SETS = 4
const PRODUCTS = KINDS.length * SETS
const SMALL = ['Кружка', 'Пряник', 'Поезд', 'Ваза', 'Свеча', 'Вешалка', 'Самовар', 'Фонарь', 'Гирлянда', 'Городок', 'Соляная лампа', 'Тапочки', 'Снегирь', 'Звёзды', 'Вымпел', 'Узор на ковёр', 'Открытка', 'Телевизор']
// the kind of a product: ids below 64 go by rows of 8 per set, the tables come last
const kindOf = (id: number) => (id < 64 ? Math.floor(id / 32) * 8 + (id % 8) : Math.floor(id / SETS))
const WALLPAPER = 1
const FLOOR = 2
const ARMCHAIRS = 4

const LIGHTS = new Set(['Лампа', 'Свеча', 'Печь', 'Камин', 'Фонарь'])
const ON_TOP = new Set(['Кружка', 'Поезд', 'Лампа', 'Пряник', 'Ваза', 'Свеча', 'Самовар', 'Фонарь', 'Городок', 'Соляная лампа', 'Открытка', 'Телевизор', 'Снежный шар', 'Патефон'])
const ON_WALL = new Set(['Часы', 'Гирлянда', 'Вымпел', 'Звёзды'])
// furniture that switches between two states, and seats someone can take
export const TOGGLES = new Set(['Лампа', 'Соляная лампа', 'Свеча', 'Фонарь', 'Гирлянда', 'Городок', 'Звёзды', 'Телевизор', 'Вешалка'])
export const SEATS = new Set(['Табурет', 'Кресла', 'Диван'])

export function itemName(k: string): string | undefined {
  if (/^p\d+(:2)?$/.test(k)) {
    const id = Number(k.slice(1).split(':')[0])
    return id < PRODUCTS ? KINDS[kindOf(id)] : undefined
  }
  if (/^s:\d+$/.test(k)) return SMALL[Number(k.slice(2))]
  return NAMES[k]
}

// everything small is given at once: in the game it came from the fair
const PRIZES = SMALL.map((_, i) => i)

/** The keys of the things a house may hold (rules Oe) */
function ownedKeys(stock: number[], prizes: number[]) {
  const keys = STARTING.map(([k]) => k)
  for (const id of stock) {
    const kind = kindOf(id)
    if (kind !== WALLPAPER && kind !== FLOOR) keys.push('p' + id, ...(kind === ARMCHAIRS ? ['p' + id + ':2'] : []))
  }
  for (const n of prizes) keys.push('s:' + n)
  return keys
}

const STARTING: [string, number, number][] = [
  ['fir', 8, 3],
  ['table', 12, 6],
  ['mat', 6, 5],
  ['seat', 3, 6],
  ['lamp', 4, 2],
  ['fire', 2, 3]
]

/** The furniture a new house of the model starts with */
export function startingLayout(model: number): Layout {
  const spots =
    model === 1
      ? [
          [13, 3],
          [5, 6],
          [10, 6],
          [12, 7],
          [3, 2],
          [6, 2]
        ]
      : model === 2
        ? [
            [3, 3],
            [9, 5],
            [5, 7],
            [13, 7],
            [7, 2],
            [13, 3]
          ]
        : STARTING.map(([, x, y]) => [x, y])
  return {
    wall: -model,
    floor: model === 1 ? -1 : 0,
    items: STARTING.map(([k], i) => ({ k, x: spots[i]![0]!, y: spots[i]![1]!, r: 0 }))
  }
}

// ---- the grid: cells x 1..15, y 2..9 inside the walls; 161 is the door

const cell = ({ x, y }: { x: number; y: number }) => y * 17 + x
const at = (c: number) => ({ x: c % 17, y: Math.floor(c / 17) })
const inside = ({ x, y }: { x: number; y: number }) => x >= 1 && x <= 15 && y >= 2 && y <= 9
const around = (c: number) => [c - 17, c + 1, c + 17, c - 1].filter((n) => inside(at(n)))
const DOOR = 161

function kind(item: Item) {
  if (item.top) return 'tray'
  const name = itemName(item.k)!
  if (name === 'Ковёр' || name === 'Узор на ковёр') return 'rug'
  if (name === 'Полка') return item.y === 2 ? 'wall' : 'base'
  return ON_WALL.has(name) ? 'wall' : 'base'
}
const isSurface = (item: Item) => !item.top && (item.k === 'seat' || itemName(item.k) === 'Стол' || itemName(item.k) === 'Комод')

function footprint({ x, y, k, r }: Item) {
  const long = k === 'fir' || itemName(k) === 'Стол' || itemName(k) === 'Диван'
  if (!long) return [{ x, y }]
  return k !== 'fir' && r >= 2
    ? [
        { x, y: y - 1 },
        { x, y },
        { x, y: y + 1 }
      ]
    : [
        { x: x - 1, y },
        { x, y },
        { x: x + 1, y }
      ]
}

function reachable(blocked: Set<number>) {
  const seen = new Set([DOOR])
  for (const c of seen) for (const n of around(c)) if (!blocked.has(n)) seen.add(n)
  return seen
}

/** Why the client would refuse this layout (its own words), or '' when it is fine */
export function checkLayout(layout: unknown, stock: number[] = [], prizes: number[] = PRIZES): string {
  const owned = new Set(ownedKeys(stock, prizes))
  const l = layout as Layout
  const walls = [-1, -2, 0, ...stock.filter((id) => kindOf(id) === WALLPAPER)]
  const floors = [-1, 0, ...stock.filter((id) => kindOf(id) === FLOOR)]
  if (!l || typeof l !== 'object' || !Array.isArray(l.items) || !walls.includes(l.wall) || !floors.includes(l.floor)) {
    return 'Эта отделка пока недоступна'
  }
  if (l.items.length > 32) return 'В доме уже 32 предмета. Убери что-нибудь в кладовку'
  const base = new Set<number>()
  const taken = new Set<string>()
  const surfaces = new Set<number>()
  const tops: Item[] = []
  let lights = 0
  for (const item of l.items) {
    if (!item || typeof item.k !== 'string' || !owned.delete(item.k)) return 'Этого предмета нет в кладовке'
    if (![item.x, item.y, item.r].every(Number.isInteger) || item.r < -1 || item.r > 3) return 'Проверь положение предмета'
    if (LIGHTS.has(itemName(item.k)!) && ++lights > 4) return 'В комнате можно поставить не больше четырёх светильников'
    if ((item.top !== undefined && typeof item.top !== 'boolean') || (item.top && !ON_TOP.has(itemName(item.k)!))) {
      return 'Эту вещь нельзя поставить сверху'
    }
    if (item.top) tops.push(item)
    if (isSurface(item)) surfaces.add(cell(item))
    if (itemName(item.k) === 'Часы' && item.y !== 2) return 'Часы можно повесить только на стену'
    const type = kind(item)
    for (const spot of footprint(item)) {
      if (!inside(spot)) return 'Подвинь чуть дальше от стены'
      const key = type + cell(spot)
      if (taken.has(key)) return type === 'tray' ? 'Сверху уже стоит другая вещь' : 'Здесь занято'
      taken.add(key)
      if (type === 'base') base.add(cell(spot))
    }
  }
  if (tops.some((t) => !surfaces.has(cell(t)))) return 'Выбери стол, комод или табурет'
  if (owned.has('fir') || owned.has('table')) return 'Ёлка и стол должны остаться в доме'
  if (base.has(DOOR)) return 'Оставь вход свободным'
  const open = reachable(base)
  for (const item of l.items) {
    if ((item.k === 'fir' || item.k === 'table') && !footprint(item).some((s) => around(cell(s)).some((n) => open.has(n)))) {
      return item.k === 'fir' ? 'Оставь проход к ёлке' : 'Оставь проход к столу'
    }
  }
  return ''
}

const clean = (l: Layout): Layout => ({
  wall: l.wall,
  floor: l.floor,
  items: l.items.map(({ k, x, y, r, top }) => ({ k, x, y, r, ...(top && { top }) }))
})

// ---- the house api (/newyear/api/house)

type Me = { id: string }
type HouseRow = typeof winterHouses.$inferSelect

export class HouseError extends Error {}

async function owner(userId: string) {
  const [u] = await db
    .select({ name: users.displayName, look: winterPlayers.look })
    .from(users)
    .leftJoin(winterPlayers, eq(winterPlayers.userId, users.id))
    .where(eq(users.id, userId))
  return u
}

export async function houseOf(userId: string) {
  const [row] = await db.select().from(winterHouses).where(eq(winterHouses.userId, userId))
  return row ?? null
}

const common = (row: HouseRow | null) => ({
  model: row?.model ?? null,
  layout: row?.layout ?? null,
  revision: row?.revision ?? 0,
  visible: row?.visible ?? true,
  guests: row?.guests ?? false,
  decor: row?.decor ?? {},
  acceptOffers: false,
  tree: [],
  shelf: [],
  parcels: []
})

async function ownView(me: Me) {
  const [row, who] = await Promise.all([houseOf(me.id), owner(me.id)])
  return {
    ...common(row),
    own: true,
    owner: me.id,
    name: who?.name ?? '',
    look: who?.look ?? null,
    code: row?.code ?? null,
    wallet: 0,
    stock: row?.stock ?? [],
    prizes: PRIZES,
    wishes: [],
    balls: [],
    history: [],
    completed: [],
    secret: false,
    fairPaid: false,
    at: Date.now()
  }
}

async function guestView(me: Me, ownerId?: unknown, code?: unknown) {
  let row: HouseRow | null = null
  if (typeof code === 'string' && /^[a-f0-9]{36}$/.test(code)) {
    ;[row = null] = await db.select().from(winterHouses).where(eq(winterHouses.code, code))
  } else if (typeof ownerId === 'string' && /^[0-9a-f-]{36}$/i.test(ownerId)) {
    row = await houseOf(ownerId)
    // without the link, only a house open to guests lets them in
    if (row && !row.guests && row.userId !== me.id) throw new HouseError('Этот дом закрыт для гостей')
  }
  if (!row) throw new HouseError('Этот дом закрыт: хозяин ещё не переехал')
  if (row.userId === me.id) return ownView(me)
  const who = await owner(row.userId)
  return { ...common(row), own: false, owner: row.userId, name: who?.name ?? '', look: who?.look ?? null }
}

/** The answer to a house request of the page; HouseError for a refusal the player should read */
export async function houseRequest(me: Me, body: Record<string, unknown>): Promise<unknown> {
  switch (body.kind) {
    case 'view':
      return body.owner || body.code ? guestView(me, body.owner, body.code) : ownView(me)
    case 'moveIn': {
      const model = body.model
      if (typeof model !== 'number' || !Number.isInteger(model) || model < 0 || model >= MODELS) throw new HouseError('Такого дома нет')
      if (await houseOf(me.id)) throw new HouseError('У тебя уже есть дом')
      const code = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString('hex')
      await db.insert(winterHouses).values({ userId: me.id, model, layout: startingLayout(model), code }).onConflictDoNothing()
      changed(me.id)
      return { kind: 'moveIn', model }
    }
    case 'layout':
    case 'buy': {
      const row = await houseOf(me.id)
      if (!row) throw new HouseError('Сначала купи дом')
      if (body.revision !== row.revision) throw new HouseError('Дом изменился. Открой его заново')
      // the shop gives a thing away together with the layout it was tried in
      const item = body.item
      let stock = row.stock
      if (body.kind === 'buy') {
        if (typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item >= PRODUCTS) throw new HouseError('Такой вещи нет в лавке')
        if (stock.includes(item)) throw new HouseError('Это уже есть в кладовке')
        stock = [...stock, item]
      }
      const problem = checkLayout(body.layout, stock)
      if (problem) throw new HouseError(problem)
      await db
        .update(winterHouses)
        .set({ layout: clean(body.layout as Layout), stock, revision: row.revision + 1, updatedAt: new Date() })
        .where(and(eq(winterHouses.userId, me.id), eq(winterHouses.revision, row.revision)))
      changed(me.id)
      return { kind: body.kind, revision: row.revision + 1, ...(body.kind === 'buy' && { item }) }
    }
    case 'privacy': {
      const row = await houseOf(me.id)
      if (!row) throw new HouseError('Сначала купи дом')
      const visible = body.visible !== false
      const guests = body.guests === true
      await db.update(winterHouses).set({ visible, guests, updatedAt: new Date() }).where(eq(winterHouses.userId, me.id))
      changed(me.id)
      return { kind: 'privacy', visible, guests }
    }
    case 'card': {
      // the tree card a profile links to: /newyear?card=<user>
      const ownerId = typeof body.owner === 'string' ? body.owner : ''
      const row = /^[0-9a-f-]{36}$/i.test(ownerId) ? await houseOf(ownerId) : null
      if (!row || !row.visible) throw new HouseError('Ёлка скрыта')
      const who = await owner(row.userId)
      return { owner: row.userId, name: who?.name ?? '', look: who?.look ?? null, ...common(row) }
    }
    case 'badges': {
      // which of these people have a tree to show next to their name
      const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)).slice(0, 100) : []
      if (!ids.length) return { list: [] }
      const rows = await db
        .select({ id: winterHouses.userId })
        .from(winterHouses)
        .where(and(inArray(winterHouses.userId, ids), eq(winterHouses.visible, true)))
      return { list: rows.map((r) => r.id) }
    }
    default:
      throw new HouseError('В openitd это пока не работает')
  }
}

// the game socket keeps what it shows of each house in step with the page api
const listeners = new Set<(userId: string) => void>()
export const onHouseChange = (listener: (userId: string) => void) => listeners.add(listener)
const changed = (userId: string) => listeners.forEach((l) => l(userId))
