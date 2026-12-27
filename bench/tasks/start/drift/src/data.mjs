import fs from 'node:fs'
import path from 'node:path'

const folder = () => process.env.SHOP_DATA || path.join(import.meta.dirname, '..', 'data')
const file = (name) => path.join(folder(), `${name}.json`)
const cache = new Map()

export function load(name) {
  const f = file(name)
  if (!cache.has(f)) cache.set(f, JSON.parse(fs.readFileSync(f, 'utf8')))
  return cache.get(f)
}

export function loadOptional(name) {
  try {
    return load(name)
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}

// Written beside it first, so a cut-off write never leaves half a file.
export function save(name, list) {
  const f = file(name)
  fs.writeFileSync(`${f}.new`, `[\n${list.map((x) => `  ${JSON.stringify(x)}`).join(',\n')}\n]\n`)
  fs.renameSync(`${f}.new`, f)
  cache.set(f, list)
}
