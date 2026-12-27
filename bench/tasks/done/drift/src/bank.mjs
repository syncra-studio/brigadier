import { loadOptional } from './data.mjs'
import { ukDate } from './dates.mjs'

export function bankEntries() {
  const seen = new Set()
  const out = []
  for (const p of loadOptional('bank')) {
    if (p.status === 'reversed') continue
    if (p.id != null) {
      if (seen.has(p.id)) continue
      seen.add(p.id)
    }
    out.push({ ...p, date: ukDate(p.settled_at) })
  }
  return out
}
