import fs from 'node:fs'
import path from 'node:path'

const folder = () => process.env.SHOP_DATA || path.join(import.meta.dirname, '..', 'data')

const file = (name) => path.join(folder(), `${name}.json`)

export const load = (name) => JSON.parse(fs.readFileSync(file(name), 'utf8'))

export function loadOptional(name, fallback = []) {
  try {
    return load(name)
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
}

// Written beside it first, so a cut-off write never leaves half a file.
export function save(name, value) {
  const body = Array.isArray(value)
    ? `[\n${value.map((x) => `  ${JSON.stringify(x)}`).join(',\n')}\n]\n`
    : `${JSON.stringify(value, null, 2)}\n`
  fs.writeFileSync(`${file(name)}.new`, body)
  fs.renameSync(`${file(name)}.new`, file(name))
}
