#!/usr/bin/env node
// Published @talajs packages are released in lockstep (Changesets "fixed" mode). Check that:
// - every published package has the same version;
// - every @talajs dependency or peer dependency of a published package is another published
//   package, and its range includes the version released alongside;
// - the Prisma packages of @talajs/db have one exact version, because it uses private parts of
//   the Prisma client (`ownLoader` in packages/db/src/db.ts).
// Run by `pnpm lint` and before publishing. Catches an adapter released against an older API.
import { readFileSync } from 'node:fs'

const published = ['contracts', 'db', 'api', 'auth', 'mcp', 'usdc', 'wompi', 'dte-sv', 'admin']
const read = (dir) => JSON.parse(readFileSync(`packages/${dir}/package.json`, 'utf8'))
const pkgs = Object.fromEntries(published.map((dir) => [read(dir).name, read(dir)]))
const problems = []

const versions = new Set(Object.values(pkgs).map((p) => p.version))
if (versions.size > 1) {
  problems.push(
    `versions differ: ${Object.values(pkgs)
      .map((p) => `${p.name}@${p.version}`)
      .join(', ')}`,
  )
}

const parse = (v) => v.split('-')[0].split('.').map(Number)
/** Whether `version` satisfies `range` (exact, ^, ~, or workspace:*, ^, ~). */
function satisfies(range, version) {
  const spec = range.startsWith('workspace:') ? range.slice('workspace:'.length) : range
  if (spec === '*' || spec === '^' || spec === '~') return true
  const op = spec[0] === '^' || spec[0] === '~' ? spec[0] : ''
  const [a = 0, b = 0, c = 0] = parse(spec.slice(op.length))
  const [x = 0, y = 0, z = 0] = parse(version)
  const atLeast = x > a || (x === a && (y > b || (y === b && z >= c)))
  if (!op) return x === a && y === b && z === c
  if (op === '~') return atLeast && x === a && y === b
  // Caret: below 1.0 the minor is the breaking part.
  return atLeast && (a > 0 ? x === a : b > 0 ? x === 0 && y === b : x === 0 && y === 0 && z === c)
}

for (const pkg of Object.values(pkgs)) {
  for (const field of ['dependencies', 'peerDependencies']) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (!name.startsWith('@talajs/')) continue
      const target = pkgs[name]
      if (!target) {
        problems.push(`${pkg.name}: ${field} has ${name}, which isn't published`)
        continue
      }
      if (!satisfies(range, target.version)) {
        problems.push(`${pkg.name}: ${field} ${name}@${range} excludes ${target.version}`)
      }
    }
  }
}

const db = read('db')
const prisma = ['@prisma/client', '@prisma/adapter-pg', '@prisma/adapter-neon', 'prisma'].map(
  (name) => ({ name, version: db.dependencies?.[name] ?? db.devDependencies?.[name] ?? 'none' }),
)
const isExact = ({ version }) => /^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version)
for (const { name, version } of prisma.filter((p) => !isExact(p))) {
  problems.push(`${db.name}: ${name} must have an exact version, not ${version}`)
}
if (new Set(prisma.filter(isExact).map((p) => p.version)).size > 1) {
  problems.push(
    `${db.name}: Prisma versions differ: ${prisma.map((p) => `${p.name}@${p.version}`).join(', ')}`,
  )
}

if (problems.length) {
  for (const p of problems) console.error(p)
  process.exit(1)
}
