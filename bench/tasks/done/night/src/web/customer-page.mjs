import { load } from '../data.mjs'
import { money } from '../money.mjs'
import { orders } from '../orders.mjs'
import { priced } from '../pricing.mjs'
import { layout, safe } from './layout.mjs'
import { head, row } from './orders-page.mjs'

export function customerPage(id) {
  const customer = load('customers').find((c) => c.id === id)
  if (!customer) return null
  const list = orders()
    .filter((o) => o.customer.id === id)
    .sort((a, b) => b.id - a.id)
  const toPay = list.filter((o) => o.status === 'open').reduce((sum, o) => sum + priced(o).toPay, 0)
  return layout(
    customer.name,
    `<nav><a href="/orders">All orders</a></nav>
<h1>${safe(customer.name)}</h1>
<p>${safe(customer.email)} · ${safe(customer.city)}</p>
<p>Still to pay: <strong>${money(toPay)}</strong></p>
<table>
${head}
<tbody>
${list.map(row).join('\n')}
</tbody>
</table>`,
  )
}
