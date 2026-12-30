import { v7 as uuidv7 } from 'uuid'

/*
 * Chat message ids. The ITD client orders messages as if their ids were UUIDv1 (Cassandra timeuuid):
 * it compares time_hi, time_mid, time_low, then clock_seq and node with the top bit of every byte
 * flipped. Postgres compares uuids byte by byte. An id sorts the same way under both when:
 *   bytes 0-3   seconds since the epoch (time_low, compared first by Postgres, last of the time by the client)
 *   bytes 4-7   00 00 10 00 (time_mid 0, version 1, time_hi 0: equal everywhere)
 *   bytes 8-15  56 bits in 7-bit bytes (the flipped top bit keeps their order): ms within the second,
 *               then the counter and random bits of a UUIDv7 made at the same time
 * drizzle/0013_chat_message_ids.sql applies the same mapping to the stored ids.
 */
export function messageIdFromV7(v7: string) {
  const b = Buffer.from(v7.replaceAll('-', ''), 'hex')
  const ms = b.readUIntBE(0, 6)
  const randA = BigInt(((b[6]! & 0x0f) << 8) | b[7]!)
  const randB = (BigInt(b[8]! & 0x3f) << 28n) | (BigInt(b.readUInt32BE(9)) >> 4n)
  const value = (BigInt(ms % 1000) << 46n) | (randA << 34n) | randB
  const out = Buffer.alloc(16)
  out.writeUInt32BE(Math.floor(ms / 1000), 0)
  out[6] = 0x10
  for (let i = 0; i < 8; i++) out[8 + i] = Number((value >> BigInt(7 * (7 - i))) & 0x7fn)
  const hex = out.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export const newMessageId = () => messageIdFromV7(uuidv7())
