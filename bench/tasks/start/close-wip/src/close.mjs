import { load, save } from './data.mjs'
import { monthOf } from './dates.mjs'
import { soldIn } from './orders.mjs'
import { priced } from './pricing.mjs'

// TODO: add sequential check, audit gate, carry-forward, returns/payments, SHA-256 checksum, locks, trial-balance, year-pack.
export function closeMonth(month) {
  monthOf(month)
  const list = soldIn(month)
  const sales = list.reduce((s, o) => s + priced(o).toPay, 0)
  let closes = []
  try { closes = load('closes') } catch {}
  closes.push({ month, sales, order_count: list.length })
  save('closes', closes)
  return `Closed ${month}.`
}
