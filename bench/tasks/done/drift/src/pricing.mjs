import { discountOf } from './agreements.mjs'
import { totalOf } from './orders.mjs'

export function priced(order) {
  const goods = totalOf(order)
  const percent = discountOf(order.customer, order.date)
  const discount = Math.round((goods * percent) / 100)
  return { goods, percent, discount, toPay: goods - discount }
}
