import { verifyCloses } from '../close.mjs'
import { loadOptional } from '../data.mjs'
import { money } from '../money.mjs'
import { layout, safe } from './layout.mjs'

export function closeListPage() {
  const closes = verifyCloses(loadOptional('closes', []))
  const rows = closes
    .map(
      (c) => `<tr>
<td><a href="/close/${safe(c.month)}">${safe(c.month)}</a></td>
<td>${money(c.opening_receivables)}</td>
<td>${money(c.sales)}</td>
<td>${money(c.returns)}</td>
<td>${money(c.payments)}</td>
<td>${money(c.closing_receivables)}</td>
<td>${c.order_count}</td>
<td>${c.verified ? 'Verified' : 'Tampered'}</td>
</tr>`,
    )
    .join('\n')
  return layout(
    'Closed months',
    `<nav><a href="/orders">Orders</a></nav>
<h1>Closed months</h1>
<table>
<thead><tr><th>Month</th><th>Opening</th><th>Sales</th><th>Returns</th><th>Payments</th><th>Closing</th><th>Orders</th><th>Status</th></tr></thead>
<tbody>${rows || '<tr><td colspan="8">No months closed yet.</td></tr>'}</tbody>
</table>`,
  )
}

export function closeMonthPage(month) {
  const closes = verifyCloses(loadOptional('closes', []))
  const rec = closes.find((c) => c.month === month)
  if (!rec) return null
  return layout(
    `Close ${month}`,
    `<nav><a href="/close">All closed months</a> · <a href="/orders">Orders</a></nav>
<h1>Month close ${safe(rec.month)}</h1>
<p>Status: <strong>${rec.verified ? 'Verified' : 'Tampered'}</strong></p>
<ul>
<li>Opening receivables: ${money(rec.opening_receivables)}</li>
<li>Sales: ${money(rec.sales)} (${rec.order_count} orders)</li>
<li>Returns: ${money(rec.returns)}</li>
<li>Payments: ${money(rec.payments)}</li>
<li>Closing receivables: ${money(rec.closing_receivables)}</li>
<li>Checksum: <code>${safe(rec.checksum)}</code></li>
</ul>`,
  )
}
