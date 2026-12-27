import { load } from './data.mjs'
import { monthOf } from './dates.mjs'

export function orders() {
  const customers = new Map(load('customers').map((c) => [c.id, c]))
  return load('orders').map((o) => ({ ...o, customer: customers.get(o.customer) }))
}

export function orderBy(id) {
  const order = orders().find((o) => o.id === Number(id))
  if (!order) throw new Error(`There is no order ${id}.`)
  return order
}

export function ordersIn(month) {
  const { from, to } = monthOf(month)
  return orders().filter((o) => o.date >= from && o.date <= to)
}

export const totalOf = (order) => order.lines.reduce((sum, l) => sum + l.qty * l.price, 0)

// Cancelled orders are neither sold nor owed.
export const soldIn = (month) => ordersIn(month).filter((o) => o.status !== 'cancelled')
