import fs from 'node:fs'
import path from 'node:path'

const folder = () => process.env.SHOP_DATA || path.join(import.meta.dirname, '..', 'data')
const file = (name) => path.join(folder(), `${name}.json`)

export const load = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'))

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
}
