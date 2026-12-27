import { load, save } from './data.mjs'
import { monthOf, today } from './dates.mjs'
import { money } from './money.mjs'
import { orderBy, totalOf } from './orders.mjs'
import { priced } from './pricing.mjs'

// None were given before the first: the file isn't there yet.
export const allRefunds = () => {
  try {
    return load('refunds')
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}

const sum = (list, key = 'amount') => list.reduce((all, r) => all + (r[key] ?? 0), 0)

export function refundedIn(month) {
  const { from, to } = monthOf(month)
  return sum(allRefunds().filter((r) => r.date >= from && r.date <= to))
}

export function refundedVatIn(month) {
  const { from, to } = monthOf(month)
  return sum(allRefunds().filter((r) => r.date >= from && r.date <= to), 'vat')
}

export function refund(id, pounds) {
  const order = orderBy(id)
  if (!/^\d+(\.\d{1,2})?$/.test(pounds ?? '') || Number(pounds) === 0) throw new Error('Give the amount in pounds, as 12.50.')
  const amount = Math.round(Number(pounds) * 100)
  const p = priced(order)
  const cap = p.vatActive ? p.toPay : totalOf(order)
  const all = allRefunds()
  const left = cap - sum(all.filter((r) => r.order === order.id))
  if (amount > left) throw new Error(`Only ${money(left)} of order ${order.id} can still be refunded.`)
  const vat = p.vat > 0 && p.toPay > 0 ? Math.round((amount * p.vat) / p.toPay) : 0
  save('refunds', [...all, { order: order.id, date: today(), amount, ...(p.vatActive ? { vat } : {}) }])
  return `Refunded ${money(amount)} on order ${order.id}.`
}
