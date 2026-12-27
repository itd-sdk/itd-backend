import { Elysia, t } from 'elysia'
import { config } from '../../config'

export const portalModule = new Elysia({ tags: ['Platform'] })
  // the «Ивент» tab of the web client: an active portal opens its url, otherwise «Нет активного ивента»
  // the winter game: the client opens /newyear when url is exactly its origin + "/newyear" (PUBLIC_URL must be the
  // site's address); visits and badges turn on invitations to houses and the tree badges at usernames
  .get(
    '/v1/portal',
    () =>
      config.winter.enabled
        ? { active: true, title: config.winter.title, url: `${config.publicUrl}/newyear`, visits: false, badges: false }
        : { active: config.portal.active && !!config.portal.url, title: config.portal.title, url: config.portal.url },
    {
      response: t.Object({
        active: t.Boolean(),
        title: t.String(),
        url: t.String(),
        visits: t.Optional(t.Boolean()),
        badges: t.Optional(t.Boolean())
      })
    }
  )
  // seasonal events of the official site (Alice AI, Halloween): the client asks whether one runs; openitd has none
  .get('/v1/event/status', () => ({ enabled: false }), { response: t.Object({ enabled: t.Boolean() }) })
  // the client checks the НУКСТА subscription after sign-in; openitd has no subscription (its features are open to all)
  .get('/v1/subscription/', () => ({ active: false }), { response: t.Object({ active: t.Boolean() }) })
