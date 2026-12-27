import { bucketOf, today } from './dates.mjs'
import { money } from './money.mjs'
import { allocate } from './payments.mjs'
import { left, right } from './text.mjs'

const BUCKETS = ['current', '1-30', '31-60', '61-90', '90+']

export function ageing(asOf = today()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error('Give the date as 2026-06-30.')
  const { orders } = allocate(asOf)
  const totals = Object.fromEntries(BUCKETS.map((b) => [b, 0]))
  const byCustomer = new Map()
  for (const o of orders) {
    if (o.balance <= 0) continue
    const b = bucketOf(o.due, asOf)
    totals[b] += o.balance
    const c = byCustomer.get(o.customer.id) ?? { name: o.customer.name, buckets: Object.fromEntries(BUCKETS.map((k) => [k, 0])), total: 0 }
    c.buckets[b] += o.balance
    c.total += o.balance
    byCustomer.set(o.customer.id, c)
  }
  const lines = [
    `Receivables ageing as of ${asOf}`,
    ...BUCKETS.map((b) => `${left(b, 12)}${right(money(totals[b]), 12)}`),
    `${left('Total', 12)}${right(money(Object.values(totals).reduce((a, b) => a + b, 0)), 12)}`,
  ]
  if (byCustomer.size) {
    lines.push('')
    for (const [, c] of [...byCustomer.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const parts = BUCKETS.filter((b) => c.buckets[b] > 0).map((b) => `${b}: ${money(c.buckets[b])}`).join(', ')
      lines.push(`${left(c.name, 28)}${right(money(c.total), 12)}  (${parts})`)
    }
  }
  return lines.join('\n')
}
