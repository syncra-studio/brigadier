import { bankEntries } from './bank.mjs'
import { creditFor } from './credits.mjs'
import { load, loadOptional } from './data.mjs'
import { priced } from './pricing.mjs'
import { refsOf } from './ref.mjs'

// Allocate returns and bank settlements onto non-cancelled customer orders up to asOf (YYYY-MM-DD).
export function allocate(asOf) {
  const customers = new Map(load('customers').map((c) => [c.id, c]))
  const list = load('orders')
    .filter((o) => o.date <= asOf && o.status !== 'cancelled')
    .map((o) => {
      const order = { ...o, customer: customers.get(o.customer) }
      return { order, billed: priced(order).toPay, credited: 0, paid: 0 }
    })
  const byId = new Map(list.map((e) => [e.order.id, e]))
  const unallocated = new Map()

  const applyFifo = (customerId, amount, field) => {
    let rem = amount
    const candidates = list
      .filter((e) => e.order.customer.id === customerId)
      .sort((a, b) => a.order.due.localeCompare(b.order.due) || a.order.id - b.order.id)
    for (const target of candidates) {
      if (rem <= 0) break
      const left = Math.max(0, target.billed - target.credited - target.paid)
      const take = Math.min(rem, left)
      target[field] += take
      rem -= take
    }
    if (rem > 0) unallocated.set(customerId, (unallocated.get(customerId) ?? 0) + rem)
  }

  for (const ret of loadOptional('returns')) {
    if (ret.date > asOf) continue
    const target = byId.get(ret.order)
    if (!target) continue
    const credit = creditFor(ret, target.order)
    const left = Math.max(0, target.billed - target.credited - target.paid)
    const take = Math.min(credit, left)
    target.credited += take
    const excess = credit - take
    if (excess > 0) applyFifo(target.order.customer.id, excess, 'credited')
  }

  const entries = bankEntries()
    .filter((p) => p.date <= asOf)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)))

  for (const p of entries) {
    let rem = p.amount
    for (const id of refsOf(p.ref)) {
      if (rem <= 0) break
      const target = byId.get(id)
      if (!target || target.order.customer.id !== p.customer) continue
      const left = Math.max(0, target.billed - target.credited - target.paid)
      const take = Math.min(rem, left)
      target.paid += take
      rem -= take
    }
    if (rem > 0) applyFifo(p.customer, rem, 'paid')
  }

  const orders = list.map((e) => ({
    ...e.order,
    billed: e.billed,
    credited: e.credited,
    paid: e.paid,
    balance: Math.max(0, e.billed - e.credited - e.paid),
  }))
  return { orders, unallocated, entries }
}
