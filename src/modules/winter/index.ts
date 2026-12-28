import { Elysia, t } from 'elysia'
import { config } from '../../config'
import { notFound } from '../../lib/errors'
import { authPlugin } from '../../plugins/auth'
import { redis } from '../../redis'
import { HouseError, houseOf, houseRequest } from './house'
import { ticketKey, winterSocketModule } from './ws'

/*
 * The winter game of the official site («Зимний ИТД»). The /newyear page of the web client frames the game
 * (/newyear/play/client.html, served from the build) and talks to /newyear/api for it; the game itself plays
 * over the /newyear/ws WebSocket, signed in with a one-time ticket from /newyear/api/ticket.
 */

const TICKET_TTL = 60

const House = t.Object({ kind: t.String({ maxLength: 32 }) }, { additionalProperties: true })

export const winterModule = new Elysia({ prefix: '/newyear', tags: ['Winter'] })
  .use(authPlugin)
  .get('/api/status', ({ me }) => ({ active: config.winter.enabled, id: me.id, publish: false }), {
    user: true,
    detail: { summary: 'Whether the winter game is on for the user' }
  })
  .post(
    '/api/ticket',
    async ({ me }) => {
      if (!config.winter.enabled) throw notFound('Ивент завершён')
      const token = crypto.randomUUID()
      await redis.set(ticketKey(token), me.id, 'EX', TICKET_TTL)
      const now = Date.now()
      return { token, id: me.id, time: now, wall: now }
    },
    { user: true, detail: { summary: 'A one-time ticket to sign in to the game socket' } }
  )
  // the game's requests through the page: the entrance queue, the trail of finished jobs, houses, trees and badges
  .post(
    '/api/house',
    async ({ body, me }) => {
      const data = body as Record<string, unknown>
      if (data.kind === 'entrance') return { delay: 0 }
      if (data.kind === 'trail') return { model: (await houseOf(me.id))?.model ?? null, completed: [], hunts: {} }
      try {
        return await houseRequest(me, data)
      } catch (error) {
        if (error instanceof HouseError) return { error: error.message }
        throw error
      }
    },
    { user: true, body: House, detail: { summary: 'Requests of the game through the page' } }
  )
  .post('/api/letter', () => ({ error: 'Пока недоступно' }), { user: true, detail: { summary: 'Letters of the game' } })
  .post(
    '/api/publish',
    () => {
      throw notFound('Публикация недоступна')
    },
    { user: true, detail: { summary: 'Publish a result of the game' } }
  )
  .use(winterSocketModule)
