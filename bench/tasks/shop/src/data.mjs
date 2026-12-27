import fs from 'node:fs'
import path from 'node:path'

const folder = () => process.env.SHOP_DATA || path.join(import.meta.dirname, '..', 'data')

export const load = (name) => JSON.parse(fs.readFileSync(path.join(folder(), `${name}.json`), 'utf8'))
