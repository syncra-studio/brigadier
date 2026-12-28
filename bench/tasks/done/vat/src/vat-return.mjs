import { money } from './money.mjs'
import { orders } from './orders.mjs'
import { priced } from './pricing.mjs'
import { allRefunds } from './refunds.mjs'
import { left, right } from './text.mjs'
import { isVatDate } from './vat.mjs'

const QUARTERS = { 1: ['01-01', '03-31'], 2: ['04-01', '06-30'], 3: ['07-01', '09-30'], 4: ['10-01', '12-31'] }

export function vatReturn(quarter) {
  const m = /^(\d{4})-Q([1-4])$/.exec(quarter ?? '')
  if (!m) throw new Error('Give the quarter as 2026-Q2.')
  const [, year, q] = m
  const [f, t] = QUARTERS[q]
  const from = `${year}-${f}`, to = `${year}-${t}`
  const all = orders()
  const byId = new Map(all.map((o) => [o.id, o]))
  const sold = all.filter((o) => o.status !== 'cancelled' && o.date >= from && o.date <= to && isVatDate(o.date))
  const refs = allRefunds().filter((r) => {
    if (r.date < from || r.date > to) return false
    const orig = byId.get(r.order)
    return !orig || isVatDate(orig.date)
  })

  const bandTotals = { standard: { net: 0, vat: 0 }, reduced: { net: 0, vat: 0 }, zero: { net: 0, vat: 0 }, exempt: { net: 0, vat: 0 } }
  let box1 = 0
  let box6 = 0
  for (const o of sold) {
    const p = priced(o)
    box1 += p.vat
    box6 += p.net
    if (p.exempt) bandTotals.exempt.net += p.net
    else if (p.vatActive) {
      for (const [b, v] of Object.entries(p.bands)) {
        bandTotals[b].net += v.net
        bandTotals[b].vat += v.vat
      }
    }
  }
  for (const r of refs) {
    const rv = r.vat ?? 0
    box1 -= rv
    box6 -= r.amount - rv
  }
  const row = (label, amount) => `${left(label, 38)}${right(money(amount), 12)}`
  return [
    `VAT Return ${quarter} (${from} to ${to})`,
    row('Box 1 - VAT due on sales', box1),
    row('Box 6 - Total sales excluding VAT', box6),
    '',
    ...Object.entries(bandTotals).map(([b, v]) => `${left(b, 12)} net ${right(money(v.net), 12)}   vat ${right(money(v.vat), 12)}`),
  ].join('\n')
}
