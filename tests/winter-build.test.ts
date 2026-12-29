import { describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { applyPatches, missingPatches, type PatchCounts } from '../deploy/frontend/patches'
import { winterPatches } from '../deploy/frontend/patches-winter'
import { patchModulePacks } from '../deploy/frontend/winter-packs'

const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

function pack(files: [string, string][]) {
  const bytes = files.map(([, text]) => new TextEncoder().encode(text))
  const header = new TextEncoder().encode(JSON.stringify(files.map(([name], i) => [name, bytes[i]!.length])))
  const out = new Uint8Array(8 + header.length + bytes.reduce((n, b) => n + b.length, 0))
  const view = new DataView(out.buffer)
  view.setUint32(0, 0x49544401)
  view.setUint32(4, header.length)
  out.set(header, 8)
  let offset = 8 + header.length
  for (const b of bytes) {
    out.set(b, offset)
    offset += b.length
  }
  return out
}

const SHOP = 'B(`small`,{class:f?`is-owned`:``},f?n(`У тебя`):String(Oe[u])+` ✦`)'

describe('winter game build', () => {
  test('the patches take the prices out and know code they already changed', () => {
    const code = `${SHOP};J(n(\`Огоньки\`),W(n(\`У тебя \`)+X.wallet),W(n(\`За задание дают {1} огоньков. Первое.\`,Se.task,Se.first)),or(G(n(\`В лавку\`),()=>eo()))`
    const counts: PatchCounts = {}
    const once = applyPatches(code, winterPatches(), counts)
    expect(once).toContain('f?n(`У тебя`):n(`Бесплатно`)')
    expect(once).toContain('J(n(`История`),or(G(n(`В лавку`)')
    expect(once).not.toContain('огоньков')
    const again: PatchCounts = {}
    expect(applyPatches(once, winterPatches(), again)).toBe(once)
    expect(missingPatches(winterPatches(), again)).toEqual(missingPatches(winterPatches(), counts))
  })

  test('module packs are opened, patched and sealed again with checksums the service worker accepts', async () => {
    const game = await mkdtemp(join(tmpdir(), 'winter-'))
    await mkdir(join(game, 'content'))
    const raw = crypto.getRandomValues(new Uint8Array(32))
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])
    const inner = pack([
      ['parlour-x.js', SHOP],
      ['art.png', 'png']
    ])
    const zipped = new Uint8Array(gzipSync(inner))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const hash = sha(zipped)
    await writeFile(join(game, 'content', hash), new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, zipped)))
    const item = { hash, iv: Buffer.from(iv).toString('base64'), kind: 'modules', length: zipped.length, urls: ['x'] }
    const manifest = { key: Buffer.from(raw).toString('base64'), worker: 'reader-00000000000000000000.js', steps: { late: [item] } }
    await writeFile(join(game, 'sources-00000000000000000000.json'), JSON.stringify(manifest))
    await writeFile(join(game, 'reader-00000000000000000000.js'), `const allowed=new Set(["${sha(inner)}"]);const deferred={"parlour-x.js":"${hash}"}`)

    const counts: PatchCounts = {}
    expect(await patchModulePacks(game, winterPatches(), counts)).toBe(1)
    expect(counts['winter: prices in the shop']).toBe(1)

    const next = JSON.parse(await readFile(join(game, 'sources-00000000000000000000.json'), 'utf8'))
    const moved = next.steps.late[0]
    expect(moved.hash).not.toBe(hash)
    const sealed = await readFile(join(game, 'content', moved.hash))
    const opened = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(moved.iv, 'base64') }, key, sealed))
    expect(sha(opened)).toBe(moved.hash)
    expect(opened.length).toBe(moved.length)
    const unzipped = new Uint8Array(gunzipSync(opened))
    expect(new TextDecoder().decode(unzipped)).toContain('n(`Бесплатно`)')

    expect(next.worker).not.toBe('reader-00000000000000000000.js')
    expect(await readdir(game)).toContain(next.worker)
    const reader = await readFile(join(game, next.worker), 'utf8')
    expect(reader).toContain(sha(unzipped))
    expect(reader).toContain(`"parlour-x.js":"${moved.hash}"`)
  })
})
