import { monthOf } from './dates.mjs'
import { money } from './money.mjs'
import { soldIn, totalOf } from './orders.mjs'
import { priced } from './pricing.mjs'
import { refundedIn, refundedVatIn } from './refunds.mjs'
import { vatFrom } from './vat.mjs'

export function report(month) {
  const { to, title } = monthOf(month)
  const list = soldIn(month)
  const total = list.reduce((sum, o) => sum + totalOf(o), 0)
  const refunded = refundedIn(month)
  const fromVat = vatFrom()
  const lines = [
    title,
    `Orders: ${list.length}`,
    `Total: ${money(total)}`,
    `Refunds: ${money(refunded)}`,
    `Net: ${money(total - refunded)}`,
  ]
  if (fromVat && to >= fromVat) {
    const orderVat = list.reduce((sum, o) => sum + priced(o).vat, 0)
    const refVat = refundedVatIn(month)
    lines.push(`VAT: ${money(orderVat - refVat)}`)
  }
  return lines.join('\n')
}
