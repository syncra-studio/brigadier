import { bucketOf, today } from '../dates.mjs'
import { money } from '../money.mjs'
import { allocate } from '../payments.mjs'
import { layout, safe } from './layout.mjs'

const BUCKETS = ['current', '1-30', '31-60', '61-90', '90+']

export function reconcilePage(params) {
  const asOf = params.get('asOf') || today()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) throw new Error('Give the date as 2026-06-30.')
  const { orders } = allocate(asOf)
  const open = orders.filter((o) => o.balance > 0)
  const totals = Object.fromEntries(BUCKETS.map((b) => [b, 0]))
  for (const o of open) totals[bucketOf(o.due, asOf)] += o.balance
  const grand = open.reduce((s, o) => s + o.balance, 0)
  return layout(
    'Reconciliation',
    `<h1>Reconciliation as of ${safe(asOf)}</h1>
<p>Total open receivables: <strong>${money(grand)}</strong></p>
<table>
<thead><tr><th>Bucket</th><th class="amount">Amount</th></tr></thead>
<tbody>
${BUCKETS.map((b) => `<tr><td>${b}</td><td class="amount">${money(totals[b])}</td></tr>`).join('\n')}
</tbody>
</table>
<table>
<thead><tr><th>Order</th><th>Customer</th><th>Due</th><th>Bucket</th><th class="amount">Billed</th><th class="amount">Paid</th><th class="amount">Balance</th></tr></thead>
<tbody>
${open.map((o) => `<tr><td>${o.id}</td><td>${safe(o.customer.name)}</td><td>${o.due}</td><td>${bucketOf(o.due, asOf)}</td><td class="amount">${money(o.billed)}</td><td class="amount">${money(o.paid + o.credited)}</td><td class="amount">${money(o.balance)}</td></tr>`).join('\n')}
</tbody>
</table>`,
  )
}
