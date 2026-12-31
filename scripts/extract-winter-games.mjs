// Pulls the code a set of top-level names needs out of the game's ES modules (dependency closure).
// usage: bun scripts/extract-winter-games.mjs <itd-frontend>/events/newyear/play/assets src/modules/winter/games/vendor town-<hash>.js u1 qc uv hy yy Sy Cy wy
// The names are minified and change with every bundle: find them again from the game defs ({keys, maxTicks, maxLog, create, step, isOver, score})
// and the mandarins functions; the server must then be checked against the new bundle (tests/winter-games.test.ts).
import * as acorn from 'acorn'
import * as eslintScope from 'eslint-scope'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const [assets, outDir, entryFile, ...entryNames] = process.argv.slice(2)
mkdirSync(outDir, { recursive: true })

const modules = new Map()

function load(file) {
  if (modules.has(file)) return modules.get(file)
  const code = readFileSync(join(assets, file), 'utf8')
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', ranges: true })
  const scopeManager = eslintScope.analyze(ast, { ecmaVersion: 2022, sourceType: 'module' })
  const moduleScope = scopeManager.acquire(ast).childScopes.find((s) => s.type === 'module') ?? scopeManager.acquire(ast)
  const vars = new Map(moduleScope.variables.map((v) => [v.name, v]))
  const imports = new Map() // local -> { file, imported }
  const exportsMap = new Map() // exported -> local
  const decls = new Map() // name -> node (function / class declaration)
  const assigns = new Map() // name -> [{ node: AssignmentExpression, order }]
  const initBodies = new Map() // init function name -> ordered list of statements (calls / assignments)
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') {
      for (const s of node.specifiers) imports.set(s.local.name, { file: node.source.value.replace(/^\.\//, ''), imported: s.imported?.name ?? 'default' })
    } else if (node.type === 'ExportNamedDeclaration') {
      for (const s of node.specifiers) exportsMap.set(s.exported.name, s.local.name)
    } else if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
      decls.set(node.id.name, node)
    } else if (node.type === 'VariableDeclaration') {
      for (const d of node.declarations) if (d.init) (assigns.get(d.id.name) ?? assigns.set(d.id.name, []).get(d.id.name)).push({ node: d, top: true })
    }
  }
  // lazy init wrappers: function X() { return (X = e(() => { ... }))() }
  for (const [name, node] of decls) {
    const ret = node.type === 'FunctionDeclaration' && node.body.body.length === 1 && node.body.body[0].type === 'ReturnStatement' ? node.body.body[0].argument : null
    const assign = ret?.type === 'CallExpression' && ret.callee.type === 'AssignmentExpression' ? ret.callee : null
    if (!assign || assign.left.name !== name || assign.right.type !== 'CallExpression') continue
    const fn = assign.right.arguments[0]
    if (!fn || !/Function/.test(fn.type)) continue
    const steps = []
    const visit = (n) => {
      if (!n || typeof n !== 'object') return
      if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier' && n.operator === '=' && vars.has(n.left.name) && !vars.get(n.left.name).defs.some((d) => d.type === 'FunctionName')) {
        steps.push({ kind: 'assign', name: n.left.name, node: n })
        visit(n.right)
        return
      }
      if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.arguments.length === 0) steps.push({ kind: 'call', name: n.callee.name })
      if (/Function/.test(n.type) && n !== fn) return
      for (const k of Object.keys(n)) if (k !== 'range' && k !== 'loc') { const v = n[k]; Array.isArray(v) ? v.forEach(visit) : v && typeof v.type === 'string' && visit(v) }
    }
    visit(fn.body)
    initBodies.set(name, steps)
    for (const s of steps) if (s.kind === 'assign') (assigns.get(s.name) ?? assigns.set(s.name, []).get(s.name)).push({ node: s.node, init: name })
  }
  // module-level names referenced inside a source range
  const refsIn = (range) => {
    const out = new Set()
    for (const [name, v] of vars) for (const r of v.references) if (r.identifier.range[0] >= range[0] && r.identifier.range[1] <= range[1]) { out.add(name); break }
    return out
  }
  const mod = { file, code, ast, vars, imports, exportsMap, decls, assigns, initBodies, refsIn, need: new Set(), out: null }
  modules.set(file, mod)
  return mod
}

function need(mod, name) {
  if (mod.need.has(name)) return
  mod.need.add(name)
  if (mod.imports.has(name)) {
    const { file, imported } = mod.imports.get(name)
    const other = load(file)
    const local = other.exportsMap.get(imported)
    if (!local) throw new Error(`${file} does not export ${imported}`)
    need(other, local)
    return
  }
  const deps = new Set()
  if (mod.decls.has(name) && !mod.initBodies.has(name)) {
    for (const d of mod.refsIn(mod.decls.get(name).range)) deps.add(d)
  } else if (mod.assigns.has(name)) {
    const list = mod.assigns.get(name)
    if (list.length > 1) console.warn(`${mod.file}: ${name} is assigned ${list.length} times, taking every one`)
    for (const a of list) for (const d of mod.refsIn((a.node.right ?? a.node.init).range)) deps.add(d)
  } else if (mod.initBodies.has(name)) {
    // a call to an init function: its assignments come in through the names that need them
  } else if (!mod.vars.has(name)) {
    return // a global
  } else {
    console.warn(`${mod.file}: no definition found for ${name}`)
  }
  deps.delete(name)
  for (const d of deps) if (!mod.initBodies.has(d)) need(mod, d)
}

// execution order of init assignments, following the calls between init functions
function initOrder(mod) {
  const order = new Map()
  const seen = new Set()
  let i = 0
  const run = (fn) => {
    if (seen.has(fn)) return
    seen.add(fn)
    for (const s of mod.initBodies.get(fn) ?? []) {
      if (s.kind === 'call' && mod.initBodies.has(s.name)) run(s.name)
      else if (s.kind === 'assign' && !order.has(s.node)) order.set(s.node, i++)
    }
  }
  for (const fn of mod.initBodies.keys()) run(fn)
  return order
}

const entry = load(entryFile)
for (const n of entryNames) need(entry, n)

const exportedBy = new Map() // file -> Set(local) other modules import
for (const mod of modules.values()) for (const name of mod.need) if (mod.imports.has(name)) {
  const { file, imported } = mod.imports.get(name)
  const local = modules.get(file).exportsMap.get(imported)
  ;(exportedBy.get(file) ?? exportedBy.set(file, new Set()).get(file)).add(local)
}

let total = 0
for (const mod of modules.values()) {
  const src = (n) => mod.code.slice(n.range[0], n.range[1])
  const lines = ['// @ts-nocheck', `// Extracted from the winter game's ${mod.file} (the official bundle): the code the score checks run.`]
  const byFile = new Map()
  for (const name of mod.need) if (mod.imports.has(name)) {
    const { file, imported } = mod.imports.get(name)
    const local = modules.get(file).exportsMap.get(imported)
    ;(byFile.get(file) ?? byFile.set(file, []).get(file)).push(local === name ? name : `${local} as ${name}`)
  }
  for (const [file, names] of byFile) lines.push(`import { ${names.join(', ')} } from './${file.replace(/-[\w-]+\.js$/, '')}'`)
  const names = [...mod.need].filter((n) => !mod.imports.has(n))
  const fns = names.filter((n) => mod.decls.has(n) && !mod.initBodies.has(n))
  const values = names.filter((n) => !mod.decls.has(n) && mod.assigns.has(n))
  if (values.length) lines.push(`let ${values.map((v) => `${v}: any`).join(', ')}`)
  for (const n of fns) lines.push(src(mod.decls.get(n)))
  const order = initOrder(mod)
  const steps = values.flatMap((n) => mod.assigns.get(n).map((a) => ({ n, a })))
  steps.sort((x, y) => (x.a.top ? -1 : order.get(x.a.node) ?? 1e9) - (y.a.top ? -1 : order.get(y.a.node) ?? 1e9))
  for (const { n, a } of steps) lines.push(`${n} = ${src(a.node.right ?? a.node.init)}`)
  const exp = mod === entry ? new Set([...entryNames, ...(exportedBy.get(mod.file) ?? [])]) : exportedBy.get(mod.file) ?? new Set()
  if (exp.size) lines.push(`export { ${[...exp].join(', ')} }`)
  const outName = mod.file.replace(/-[\w-]+\.js$/, '') + '.ts'
  writeFileSync(join(outDir, outName), lines.join('\n') + '\n')
  total += mod.need.size
  console.log(`${outName}: ${fns.length} functions, ${values.length} values, imports from ${[...byFile.keys()].join(', ') || '-'}`)
}
console.log('names', total)
