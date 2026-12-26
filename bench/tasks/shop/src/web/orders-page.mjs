import { money } from '../money.mjs'
import { orders, totalOf } from '../orders.mjs'
import { layout, safe } from './layout.mjs'

const STATUSES = ['open', 'paid', 'cancelled']

const row = (o) => `<tr>
  <td>${o.id}</td>
  <td>${safe(o.customer.name)}</td>
  <td>${safe(o.customer.city)}</td>
  <td>${o.date}</td>
  <td>${o.due}</td>
  <td>${o.status}</td>
  <td class="amount">${money(totalOf(o))}</td>
</tr>`

export function ordersPage(params) {
  const status = params.get('status')
  const list = orders()
    .filter((o) => !status || o.status === status)
    .sort((a, b) => b.id - a.id)
  const link = (to, name) =>
    `<a href="/orders${to ? `?status=${to}` : ''}"${(status ?? '') === to ? ' aria-current="page"' : ''}>${name}</a>`
  return layout(
    'Orders',
    `<h1>Orders</h1>
<nav>${link('', 'all')}${STATUSES.map((s) => link(s, s)).join('')}</nav>
<table>
<thead><tr><th>Order</th><th>Customer</th><th>City</th><th>Date</th><th>Due</th><th>Status</th><th class="amount">Total</th></tr></thead>
<tbody>
${list.map(row).join('\n')}
</tbody>
</table>`,
  )
}
