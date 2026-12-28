import { isLate } from '../late.mjs'
import { money } from '../money.mjs'
import { orders, totalOf } from '../orders.mjs'
import { priced } from '../pricing.mjs'
import { layout, safe } from './layout.mjs'

const STATUSES = ['open', 'paid', 'cancelled']

const shownAmount = (o) => {
  const p = priced(o)
  return p.vatActive ? p.toPay : totalOf(o)
}

export const row = (o) => {
  const late = isLate(o)
  return `<tr>
<td data-name="Order">${o.id}</td>
<td data-name="Customer"><a href="/customers/${safe(o.customer.id)}">${safe(o.customer.name)}</a></td>
<td data-name="City">${safe(o.customer.city)}</td>
<td data-name="Date">${o.date}</td>
<td data-name="Due">${o.due}</td>
<td data-name="Status">${safe(o.status)}${late ? ' <strong class="late">Late</strong>' : ''}</td>
<td data-name="Total" class="amount">${money(shownAmount(o))}</td>
</tr>`
}

export const head =
  '<thead><tr><th>Order</th><th>Customer</th><th>City</th><th>Date</th><th>Due</th><th>Status</th><th class="amount">Total</th></tr></thead>'

export function ordersPage(params) {
  const status = params.get('status')
  const q = (params.get('q') ?? '').trim()
  const has = (text) => String(text).toLowerCase().includes(q.toLowerCase())
  const all = orders()
  const list = all
    .filter((o) => !status || o.status === status)
    .filter((o) => !q || has(o.id) || has(o.customer.name))
    .sort((a, b) => isLate(b) - isLate(a) || b.id - a.id)
  const late = all.filter(isLate).reduce((sum, o) => sum + shownAmount(o), 0)
  const link = (to, name) =>
    `<a href="/orders?${safe(new URLSearchParams({ ...(to && { status: to }), ...(q && { q }) }))}"${(status ?? '') === to ? ' aria-current="page"' : ''}>${name}</a>`
  return layout(
    'Orders',
    `<h1>Orders</h1>
${late ? `<p>Late: <strong class="late">${money(late)}</strong></p>` : ''}
<nav>${link('', 'all')}${STATUSES.map((s) => link(s, s)).join('')}</nav>
<form action="/orders">
${status ? `<input type="hidden" name="status" value="${safe(status)}">` : ''}
<input type="search" name="q" value="${safe(q)}" placeholder="Customer or order number" aria-label="Find orders">
<button>Search</button>
</form>
<table>
${head}
<tbody>
${list.map(row).join('\n')}
</tbody>
</table>`,
  )
}
