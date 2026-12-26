import fs from 'node:fs'
import { load, save } from './data.mjs'
import { monthOf, today } from './dates.mjs'
import { money } from './money.mjs'
import { orderBy, totalOf } from './orders.mjs'

// None were given before the first: the file isn't there yet.
const refunds = () => {
  try {
    return load('refunds')
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}

const sum = (list) => list.reduce((all, r) => all + r.amount, 0)

export function refundedIn(month) {
  const { from, to } = monthOf(month)
  return sum(refunds().filter((r) => r.date >= from && r.date <= to))
}

export function refund(id, pounds) {
  const order = orderBy(id)
  if (!/^\d+(\.\d{1,2})?$/.test(pounds ?? '') || Number(pounds) === 0) throw new Error('Give the amount in pounds, as 12.50.')
  const amount = Math.round(Number(pounds) * 100)
  const all = refunds()
  const left = totalOf(order) - sum(all.filter((r) => r.order === order.id))
  if (amount > left) throw new Error(`Only ${money(left)} of order ${order.id} can still be refunded.`)
  save('refunds', [...all, { order: order.id, date: today(), amount }])
  return `Refunded ${money(amount)} on order ${order.id}.`
}
