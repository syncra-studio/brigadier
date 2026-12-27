import { monthOf } from './dates.mjs'
import { money } from './money.mjs'
import { ordersIn, totalOf } from './orders.mjs'

export function report(month) {
  const list = ordersIn(month)
  return [
    monthOf(month).title,
    `Orders: ${list.length}`,
    `Total: ${money(list.reduce((sum, o) => sum + totalOf(o), 0))}`,
  ].join('\n')
}
