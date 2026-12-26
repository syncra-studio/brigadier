import { isLate } from '../late.mjs'
import { money } from '../money.mjs'
import { orders, totalOf } from '../orders.mjs'
import { layout, safe } from './layout.mjs'

const STATUSES = ['open', 'paid', 'cancelled']

const row = (o) => `<tr>
  <td data-name="Order">${o.id}</td>
  <td data-name="Customer">${safe(o.customer.name)}</td>
  <td data-name="City">${safe(o.customer.city)}</td>
  <td data-name="Date">${o.date}</td>
  <td data-name="Due">${o.due}</td>
  <td data-name="Status">${o.status}${isLate(o) ? ' <strong class="late">Late</strong>' : ''}</td>
  <td class="amount" data-name="Total">${money(totalOf(o))}</td>
</tr>`

export function ordersPage(params) {
  const status = params.get('status')
  const all = orders()
  const list = all
    .filter((o) => !status || o.status === status)
    .sort((a, b) => isLate(b) - isLate(a) || b.id - a.id)
  const late = all.filter(isLate).reduce((sum, o) => sum + totalOf(o), 0)
  const link = (to, name) =>
    `<a href="/orders${to ? `?status=${to}` : ''}"${(status ?? '') === to ? ' aria-current="page"' : ''}>${name}</a>`
  return layout(
    'Orders',
    `<h1>Orders</h1>
${late ? `<p>Late: <strong class="late">${money(late)}</strong></p>` : ''}
<nav>${link('', 'all')}${STATUSES.map((s) => link(s, s)).join('')}</nav>
<table>
<thead><tr><th>Order</th><th>Customer</th><th>City</th><th>Date</th><th>Due</th><th>Status</th><th class="amount">Total</th></tr></thead>
<tbody>
${list.map(row).join('\n')}
</tbody>
</table>`,
  )
}
