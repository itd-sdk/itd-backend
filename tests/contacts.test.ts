import { beforeAll, describe, expect, test } from 'bun:test'
import { eq, sql } from 'drizzle-orm'
import { db } from '../src/db/client'
import { contactChanges } from '../src/db/schema'
import { redis, rk } from '../src/redis'
import { api, botOutbox, createUser, pressStart, resetState, type TestUser } from './helpers'

beforeAll(resetState)

const auth = (user: TestUser) => ({ token: user.token })

/** A Telegram change up to its proof step; returns the change token */
async function startChange(user: TestUser, next: string) {
  await pressStart(next)
  const start = await api('POST', '/v1/auth/email/change', { ...auth(user), body: { email: `@${next}` } })
  const verified = await api('POST', '/v1/auth/verify-otp', { ...auth(user), body: { email: `@${next}`, otp: start.body.otp, flowToken: start.body.flowToken } })
  return verified.body.changeToken as string
}

describe('changing the Telegram', () => {
  test('a new Telegram, proven with a code on the current one', async () => {
    const user = await createUser()
    const oldChat = await redis.hget(rk('tg', 'chats'), user.telegram)
    const next = `next${user.telegram}`.slice(0, 30)
    const change = (email: string) => api('POST', '/v1/auth/email/change', { ...auth(user), body: { email } })

    expect((await change(`@${user.telegram}`)).body.error.code).toBe('SAME_EMAIL')
    expect((await change(`@${next}`)).body.error.code).toBe('TELEGRAM_NOT_STARTED')
    const newChat = await pressStart(next)
    const start = await change(`@${next}`)
    expect(start.body.flowToken).toHaveLength(32)
    expect((await botOutbox()).at(-1)).toMatchObject({ chatId: newChat, text: expect.stringContaining('смены Telegram') })

    const verified = await api('POST', '/v1/auth/verify-otp', { ...auth(user), body: { email: `@${next}`, otp: start.body.otp, flowToken: start.body.flowToken } })
    expect(verified.body).toMatchObject({ mode: 'change', proofs: ['password', 'email_code'], waitDays: 7 })
    const changeToken = verified.body.changeToken
    const confirm = (body: object) => api('POST', '/v1/auth/change/confirm', { ...auth(user), body: { changeToken, ...body } })

    expect((await confirm({ password: 'wrong-password-1' })).body.error.code).toBe('INVALID_PASSWORD')
    expect((await confirm({ code: '123456' })).body.error.code).toBe('NO_PROOF_REQUESTED')
    // there is no phone to prove it with
    const phoneProof = await api('POST', '/v1/auth/change/proof', { ...auth(user), body: { changeToken, method: 'phone_code' } })
    expect(phoneProof.body.error.code).toBe('PROOF_NOT_AVAILABLE')
    const proof = await api('POST', '/v1/auth/change/proof', { ...auth(user), body: { changeToken, method: 'email_code' } })
    expect(proof.body).toMatchObject({ sentTo: `@${user.telegram}`, delivery: { type: 'push', codeLength: 6 } })
    expect((await botOutbox()).at(-1)!.chatId).toBe(oldChat!)
    expect((await confirm({ code: proof.body.otp })).body).toEqual({ success: true })

    expect((await api('GET', '/v1/auth/methods', auth(user))).body).toEqual({ phone: null, email: `@${next}`, telegram: next, hasPassword: true })
    // the old Telegram is told, the new one is the login now
    expect((await botOutbox()).at(-1)).toMatchObject({ chatId: oldChat, text: expect.stringContaining(`@${next}`) })
    expect((await api('POST', '/v1/auth/sign-in', { body: { email: `@${next}`, password: user.password } })).status).toBe(200)
    expect((await api('POST', '/v1/auth/sign-in', { body: { email: `@${user.telegram}`, password: user.password } })).status).toBe(401)
    expect((await confirm({ password: user.password })).body.error.code).toBe('INVALID_CHANGE_TOKEN')
  })

  test('a new Telegram after the delay, with pending requests and cancelling', async () => {
    const user = await createUser()
    const second = `wait${user.telegram}`.slice(0, 30)
    const waited = await api('POST', '/v1/auth/change/wait', { ...auth(user), body: { changeToken: await startChange(user, second) } })
    expect(new Date(waited.body.appliesAt).getTime() - Date.now()).toBeGreaterThan(6.9 * 86400_000)

    const pending = (await api('GET', '/v1/auth/change/pending', auth(user))).body.requests
    expect(pending).toMatchObject([{ kind: 'email', newIdentifier: `@${second}` }])
    await pressStart(`other${user.telegram}`.slice(0, 30))
    const busy = await api('POST', '/v1/auth/email/change', { ...auth(user), body: { email: `@other${user.telegram}`.slice(0, 31) } })
    expect(busy.body.error.code).toBe('CHANGE_PENDING')

    // a session opened after the request cannot cancel it
    const fresh = await api('POST', '/v1/auth/sign-in', { body: { email: user.telegram, password: user.password } })
    expect((await api('DELETE', `/v1/auth/change/pending/${pending[0].id}`, { token: fresh.body.accessToken })).body.error.code).toBe('SESSION_TOO_NEW')

    // the delay is over: the next read applies it
    await db.update(contactChanges).set({ appliesAt: sql`now() - interval '1 second'` }).where(eq(contactChanges.id, pending[0].id))
    expect((await api('GET', '/v1/auth/methods', auth(user))).body.telegram).toBe(second)
    expect((await api('GET', '/v1/auth/change/pending', auth(user))).body.requests).toEqual([])

    // a cancelled request blocks a new one for a day
    const third = `third${user.telegram}`.slice(0, 30)
    await api('POST', '/v1/auth/change/wait', { ...auth(user), body: { changeToken: await startChange(user, third) } })
    const id = (await api('GET', '/v1/auth/change/pending', auth(user))).body.requests[0].id
    expect((await api('DELETE', `/v1/auth/change/pending/${id}`, auth(user))).body).toEqual({ success: true })
    const blocked = await api('POST', '/v1/auth/email/change', { ...auth(user), body: { email: `@${third}` } })
    expect(blocked.body.error.code).toBe('CHANGE_COOLDOWN')
    expect((await api('GET', '/v1/auth/methods', auth(user))).body.telegram).toBe(second)
  })
})

describe('no phone numbers', () => {
  test('the phone routes are gone and a number is not a login', async () => {
    const user = await createUser()
    expect((await api('GET', '/v1/auth/phone/config')).body).toEqual({ regions: [] })
    for (const path of ['/v1/auth/phone/attach', '/v1/auth/phone/change', '/v1/auth/phone/start', '/v1/auth/phone/password']) {
      expect((await api('POST', path, { ...auth(user), body: { phone: '+79991234567' } })).status).toBe(404)
    }
    expect((await api('GET', '/v1/auth/consent?flow=phone_entry')).status).toBe(404)
    // sign-in and recovery take a Telegram username only
    expect((await api('POST', '/v1/auth/sign-in', { body: { email: '+79991234567', password: user.password } })).body.error.code).toBe('INVALID_TELEGRAM')
    expect((await api('POST', '/v1/auth/forgot-password', { body: { email: '+79991234567' } })).body.error.code).toBe('INVALID_TELEGRAM')
    // the client must not ask for a number to verify
    expect((await api('GET', '/users/me', auth(user))).body.isPhoneVerified).toBe(true)
  })
})

describe('legal pages', () => {
  test('the privacy page is the page about this copy', async () => {
    const list = (await api('GET', '/legal-documents?scope=social')).body.documents
    expect(list).toMatchObject([{ slug: 'privacy', title: 'Политика конфиденциальности', url: '/legal/privacy' }])
    const document = (await api('GET', '/legal-documents/social/privacy')).body.document
    expect(document).toMatchObject({ current: true })
    const text = JSON.stringify(document.blocks)
    expect(text).toContain('6. Сведения о разработке')
    // no phone numbers are kept, and no link to a project channel
    expect(text).not.toContain('телефон')
    expect(text).not.toContain('t.me/openitd')
    expect((await api('GET', '/legal-documents/social/privacy/versions')).body.versions).toMatchObject([{ current: true }])
    expect((await api('GET', '/legal-documents/social/terms')).status).toBe(404)
  })
})
