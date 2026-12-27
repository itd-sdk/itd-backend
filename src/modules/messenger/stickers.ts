import { eq } from 'drizzle-orm'
import { Elysia, t } from 'elysia'
import { db } from '../../db/client'
import { userStickerPacks } from '../../db/schema'
import { notFound } from '../../lib/errors'
import { authPlugin } from '../../plugins/auth'

/*
 * Chat stickers. The web client ships the catalog itself (names, emoji and /assets/stickers pictures); the server
 * lists the packs, remembers which ones a user added and checks the sticker of a message
 * ({type: "sticker", sticker_id} entity, text "<emoji> Стикер").
 */
type Pack = { id: string; name: string; stickerIds: string[]; defaultInstalled: boolean }

export const STICKER_PACKS: Pack[] = [
  {
    id: 'chechik',
    name: 'Чечик',
    stickerIds: Array.from({ length: 61 }, (_, i) => `chechik/${String(i + 1).padStart(2, '0')}`),
    defaultInstalled: true
  }
]

const STICKER_IDS = new Set(STICKER_PACKS.flatMap((p) => p.stickerIds))
export const isKnownSticker = (id: unknown): id is string => typeof id === 'string' && STICKER_IDS.has(id)

async function installedPackIds(userId: string) {
  const rows = await db.select().from(userStickerPacks).where(eq(userStickerPacks.userId, userId))
  const choice = new Map(rows.map((r) => [r.packId, r.installed]))
  return STICKER_PACKS.filter((p) => choice.get(p.id) ?? p.defaultInstalled).map((p) => p.id)
}

async function setInstalled(userId: string, packId: string, installed: boolean) {
  if (!STICKER_PACKS.some((p) => p.id === packId)) throw notFound('Набор не найден', 'NOT_FOUND')
  await db
    .insert(userStickerPacks)
    .values({ userId, packId, installed })
    .onConflictDoUpdate({ target: [userStickerPacks.userId, userStickerPacks.packId], set: { installed, updatedAt: new Date() } })
  return { success: true }
}

const PackParams = t.Object({ id: t.String({ maxLength: 64 }) })

// mounted inside the /v1/messenger group
export const stickersModule = new Elysia({ tags: ['Messenger'] })
  .use(authPlugin)
  // openitd has no subscription: stickers are on for everyone
  .get('/stickers/status', () => ({ enabled: true }), { user: true, detail: { summary: 'Whether stickers are available' } })
  .get(
    '/stickers/packs',
    async ({ me }) => ({
      enabled: true,
      packs: STICKER_PACKS.map(({ id, name, stickerIds }) => ({ id, name, stickerIds })),
      installedPackIds: await installedPackIds(me.id)
    }),
    { user: true, detail: { summary: 'Sticker packs and the ones the user added' } }
  )
  .put('/stickers/packs/:id', ({ me, params }) => setInstalled(me.id, params.id, true), {
    user: true,
    params: PackParams,
    detail: { summary: 'Add a sticker pack' }
  })
  .delete('/stickers/packs/:id', ({ me, params }) => setInstalled(me.id, params.id, false), {
    user: true,
    params: PackParams,
    detail: { summary: 'Remove a sticker pack' }
  })
