import { monthOf } from './dates.mjs'
import { money } from './money.mjs'
import { soldIn, totalOf } from './orders.mjs'
import { refundedIn } from './refunds.mjs'

export function report(month) {
  const list = soldIn(month)
  const total = list.reduce((sum, o) => sum + totalOf(o), 0)
  const refunded = refundedIn(month)
  return [
    monthOf(month).title,
    `Orders: ${list.length}`,
    `Total: ${money(total)}`,
    `Refunds: ${money(refunded)}`,
    `Net: ${money(total - refunded)}`,
  ].join('\n')
}
