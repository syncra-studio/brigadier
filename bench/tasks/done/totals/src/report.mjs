import { monthOf } from './dates.mjs'
import { money } from './money.mjs'
import { soldIn, totalOf } from './orders.mjs'

export function report(month) {
  const list = soldIn(month)
  return [
    monthOf(month).title,
    `Orders: ${list.length}`,
    `Total: ${money(list.reduce((sum, o) => sum + totalOf(o), 0))}`,
  ].join('\n')
}
