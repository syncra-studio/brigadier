import { loadOptional } from './data.mjs'
import { ukDate } from './dates.mjs'

export function bankEntries() {
  return loadOptional('bank').map((p) => ({ ...p, date: ukDate(p.settled_at) }))
}
