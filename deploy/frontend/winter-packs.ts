/**
 * The winter game keeps most of its code in encrypted packs (content/<hash>, listed in sources-*.json): the page
 * decrypts a pack (AES-GCM, the key is in the manifest), unzips a module pack and hands it to its service worker
 * (reader-*.js), which serves the files in it in place of assets/ — but only packs whose checksums it lists.
 * To patch the game code, the build opens the module packs, patches the files in them, packs them again and puts
 * the new checksums into the manifests and the service worker.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { applyPatches, type Patch, type PatchCounts } from './patches'

const MAGIC = 0x49544401
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const base64 = (text: string) => Uint8Array.from(Buffer.from(text, 'base64'))

type Item = { hash: string; iv: string; kind: string; length: number; urls: string[] }
type Manifest = { key: string; worker?: string; steps: Record<string, Item[]> }

/** The files of a package: a magic number, the length of a JSON list of [name, size], then the files one after another */
function unpack(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  if (view.getUint32(0) !== MAGIC) throw new Error('not a package')
  const end = 8 + view.getUint32(4)
  const names = JSON.parse(new TextDecoder().decode(data.subarray(8, end))) as [string, number][]
  let offset = end
  return names.map(([name, size]) => {
    const bytes = data.subarray(offset, offset + size)
    offset += size
    return { name, bytes }
  })
}

function pack(files: { name: string; bytes: Uint8Array }[]) {
  const header = new TextEncoder().encode(JSON.stringify(files.map((f) => [f.name, f.bytes.length])))
  const out = new Uint8Array(8 + header.length + files.reduce((n, f) => n + f.bytes.length, 0))
  const view = new DataView(out.buffer)
  view.setUint32(0, MAGIC)
  view.setUint32(4, header.length)
  out.set(header, 8)
  let offset = 8 + header.length
  for (const f of files) {
    out.set(f.bytes, offset)
    offset += f.bytes.length
  }
  return out
}

/** Patches the code in the module packs of the game copied to `game`; returns how many packs changed */
export async function patchModulePacks(game: string, patches: Patch[], counts: PatchCounts) {
  const manifests = (await readdir(game)).filter((n) => /^sources-[a-f0-9]{20}\.json$/.test(n))
  // checksums to swap in the service worker: of the packs as stored, and of the unzipped packages it checks
  const swaps = new Map<string, string>()
  const done = new Map<string, Pick<Item, 'hash' | 'iv' | 'length'>>()
  for (const name of manifests) {
    const manifest = JSON.parse(await readFile(join(game, name), 'utf8')) as Manifest
    const key = await crypto.subtle.importKey('raw', base64(manifest.key), 'AES-GCM', false, ['encrypt', 'decrypt'])
    let changed = false
    for (const item of Object.values(manifest.steps).flat()) {
      const file = join(game, 'content', item.hash)
      if (item.kind !== 'modules' || !existsSync(file)) continue
      const known = done.get(manifest.key + item.hash)
      if (!known) {
        const sealed = await readFile(file)
        const zipped = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64(item.iv) }, key, sealed))
        const inner = new Uint8Array(gunzipSync(zipped))
        let touched = false
        const files = unpack(inner).map(({ name: fileName, bytes }) => {
          if (!fileName.endsWith('.js')) return { name: fileName, bytes }
          const code = new TextDecoder().decode(bytes)
          const patched = applyPatches(code, patches, counts)
          if (patched === code) return { name: fileName, bytes }
          touched = true
          return { name: fileName, bytes: new TextEncoder().encode(patched) }
        })
        if (!touched) continue
        const nextInner = pack(files)
        const nextZipped = new Uint8Array(gzipSync(nextInner, { level: 9 }))
        const hash = sha256(nextZipped)
        // a fresh nonce for the new content, the same for the same content
        const iv = Uint8Array.from(Buffer.from(hash, 'hex').subarray(0, 12))
        const nextSealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, nextZipped))
        await writeFile(join(game, 'content', hash), nextSealed)
        swaps.set(item.hash, hash)
        swaps.set(sha256(inner), sha256(nextInner))
        done.set(manifest.key + item.hash, { hash, iv: Buffer.from(iv).toString('base64'), length: nextZipped.length })
      }
      const next = done.get(manifest.key + item.hash)!
      Object.assign(item, next)
      changed = true
    }
    if (changed) await writeFile(join(game, name), JSON.stringify(manifest))
  }
  if (!swaps.size) return 0

  // the service worker under a new name: a browser that has the old one installs this one at once
  const renamed = new Map<string, string>()
  for (const reader of (await readdir(game)).filter((n) => /^reader-[a-f0-9]{20}\.js$/.test(n))) {
    let code = await readFile(join(game, reader), 'utf8')
    const original = code
    for (const [from, to] of swaps) code = code.replaceAll(from, to)
    if (code === original) continue
    const next = `reader-${sha256(new TextEncoder().encode(code)).slice(0, 20)}.js`
    await writeFile(join(game, next), code)
    renamed.set(reader, next)
  }
  for (const name of manifests) {
    const manifest = JSON.parse(await readFile(join(game, name), 'utf8')) as Manifest
    const worker = manifest.worker && renamed.get(manifest.worker)
    if (!worker) continue
    manifest.worker = worker
    await writeFile(join(game, name), JSON.stringify(manifest))
  }
  return new Set(done.values()).size
}
