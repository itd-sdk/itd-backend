import { describe, expect, test } from 'bun:test'
import { v7 } from 'uuid'
import { messageIdFromV7, newMessageId } from '../src/lib/message-id'

// the ITD client's message order (from the web bundle): ids are read as timeuuids
const vh = (e: string) => {
  const t = e.split('-')
  if (t.length < 3 || t[0]!.length !== 8 || t[1]!.length !== 4 || t[2]!.length !== 4) return e
  return `${t[2]!.slice(1)}${t[1]}${t[0]}`
}
const wh = (e: string) => {
  const t = vh(e).toLowerCase()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-1[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(e)) return t
  const n = e.slice(19).replaceAll('-', '').toLowerCase()
  return t + n.replace(/[0-9a-f]{2}/g, (s) => (parseInt(s, 16) ^ 128).toString(16).padStart(2, '0'))
}
const clientOrder = (a: string, b: string) => (wh(a) === wh(b) ? 0 : wh(a) < wh(b) ? -1 : 1)
// Postgres compares uuids byte by byte, the same as comparing the lowercase hex
const dbOrder = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1)

describe('chat message ids', () => {
  test('the client, the database and the clock agree on the order', () => {
    // UUIDv7 sort by time (and by counter within a millisecond); the mapping must keep that order
    const v7s: string[] = []
    let ms = Date.UTC(2026, 0, 1)
    for (let i = 0; i < 2000; i++) {
      ms += [0, 1, 7, 999, 1000, 65_536, 3_600_000][i % 7]!
      v7s.push(v7({ msecs: ms }))
    }
    const ids = v7s.sort().map(messageIdFromV7)
    for (let i = 0; i < 300; i++) ids.push(newMessageId())
    expect(new Set(ids).size).toBe(ids.length)
    expect([...ids].sort(clientOrder)).toEqual(ids)
    expect([...ids].sort(dbOrder)).toEqual(ids)
  })

  test('the ids are uuids the client reads as timeuuids', () => {
    const id = newMessageId()
    expect(id).toMatch(/^[0-9a-f]{8}-0000-1000-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(parseInt(id.slice(0, 8), 16)).toBe(Math.floor(Date.now() / 1000))
  })
})
