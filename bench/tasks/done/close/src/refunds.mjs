import { load, loadOptional, save } from './data.mjs'
import { monthOf, today } from './dates.mjs'
import { money } from './money.mjs'
import { orderBy, totalOf } from './orders.mjs'

const refunds = () => loadOptional('refunds', [])
const sum = (list) => list.reduce((all, r) => all + r.amount, 0)

export function refundedIn(month) {
  const { from, to } = monthOf(month)
  return sum(refunds().filter((r) => r.date >= from && r.date <= to))
}

export function refund(id, pounds) {
  const order = orderBy(id)
  if (!/^\d+(\.\d{1,2})?$/.test(pounds ?? '') || Number(pounds) === 0) {
    throw new Error('Give the amount in pounds, as 12.50.')
  }
  const now = today()
  const nowMonth = now.slice(0, 7)
  if (loadOptional('closes', []).some((c) => c.month === nowMonth)) {
    throw new Error(`Month ${nowMonth} is closed; refunds cannot be recorded in it.`)
  }
  const amount = Math.round(Number(pounds) * 100)
  const all = refunds()
  const left = totalOf(order) - sum(all.filter((r) => r.order === order.id))
  if (amount > left) throw new Error(`Only ${money(left)} of order ${order.id} can still be refunded.`)
  save('refunds', [...all, { order: order.id, date: now, amount }])
  return `Refunded ${money(amount)} on order ${order.id}.`
}
