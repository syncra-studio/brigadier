import { bankEntries } from './bank.mjs'
import { creditFor } from './credits.mjs'
import { load, loadOptional } from './data.mjs'
import { priced } from './pricing.mjs'
import { refsOf } from './ref.mjs'

// Allocate bank settlements and returns onto customer orders up to asOf (YYYY-MM-DD).
export function allocate(asOf) {
  const customers = new Map(load('customers').map((c) => [c.id, c]))
  const rawOrders = load('orders').filter((o) => o.date <= asOf)
  const list = rawOrders.map((o) => {
    const withCust = { ...o, customer: customers.get(o.customer) }
    o.billed = priced(withCust).toPay
    o.credited = o.credited ?? 0
    o.paid = o.paid ?? 0
    return { raw: o, order: withCust }
  })
  const byId = new Map(list.map((e) => [e.raw.id, e]))

  const unallocated = new Map()
  const entries = bankEntries()
    .filter((p) => p.date <= asOf)
    .sort((a, b) => a.date.localeCompare(b.date) || String(a.id).localeCompare(String(b.id)))

  for (const p of entries) {
    let rem = p.amount
    for (const id of refsOf(p.ref)) {
      if (rem <= 0) break
      const target = byId.get(id)
      if (!target) continue
      const left = Math.max(0, target.raw.billed - target.raw.credited - target.raw.paid)
      const take = Math.min(rem, left)
      target.raw.paid += take
      rem -= take
    }
    if (rem > 0) {
      const candidates = list
        .filter((e) => e.raw.customer === p.customer)
        .sort((a, b) => a.raw.id - b.raw.id)
      for (const target of candidates) {
        if (rem <= 0) break
        const left = Math.max(0, target.raw.billed - target.raw.credited - target.raw.paid)
        const take = Math.min(rem, left)
        target.raw.paid += take
        rem -= take
      }
    }
    if (rem > 0) unallocated.set(p.customer, (unallocated.get(p.customer) ?? 0) + rem)
  }

  for (const ret of loadOptional('returns')) {
    const target = byId.get(ret.order)
    if (!target) continue
    const credit = creditFor(ret, target.order)
    const left = Math.max(0, target.raw.billed - target.raw.credited - target.raw.paid)
    target.raw.credited += Math.min(credit, left)
  }

  const orders = list.map((e) => ({
    ...e.order,
    billed: e.raw.billed,
    credited: e.raw.credited,
    paid: e.raw.paid,
    balance: Math.max(0, e.raw.billed - e.raw.credited - e.raw.paid),
  }))
  return { orders, unallocated, entries }
}
