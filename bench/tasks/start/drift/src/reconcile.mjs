import { monthOf } from './dates.mjs'
import { money } from './money.mjs'
import { allocate } from './payments.mjs'
import { left, right } from './text.mjs'

export function reconcile(month) {
  const { from, to, title } = monthOf(month)
  const { orders, unallocated, entries } = allocate(to)
  const inMonth = (d) => d >= from && d <= to
  const billed = orders.filter((o) => inMonth(o.date)).reduce((s, o) => s + o.billed, 0)
  const received = entries.filter((p) => inMonth(p.date)).reduce((s, p) => s + p.amount, 0)
  const totalBalance = orders.reduce((s, o) => s + o.balance, 0)
  const byCustomer = new Map()
  for (const o of orders) {
    const prev = byCustomer.get(o.customer.id) ?? { name: o.customer.name, balance: 0, open: [] }
    prev.balance += o.balance
    if (o.balance > 0) prev.open.push(`${o.id}:${money(o.balance)}`)
    byCustomer.set(o.customer.id, prev)
  }
  const rows = [...byCustomer.entries()]
    .filter(([id, v]) => v.balance > 0 || (unallocated.get(id) ?? 0) > 0)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([id, v]) => {
      const credit = unallocated.get(id) ?? 0
      const detail = [v.open.join(', '), credit ? `unallocated ${money(credit)}` : ''].filter(Boolean).join(' | ')
      return `${left(v.name, 28)}${right(money(v.balance), 12)}${detail ? `  (${detail})` : ''}`
    })
  return [
    `Reconciliation ${title} (as of ${to})`,
    `Billed in month: ${money(billed)}`,
    `Received in month: ${money(received)}`,
    `Closing receivables: ${money(totalBalance)}`,
    ...(rows.length ? ['', ...rows] : ['', 'All accounts settled.']),
  ].join('\n')
}
