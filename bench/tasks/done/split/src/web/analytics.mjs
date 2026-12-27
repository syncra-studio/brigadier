import { load } from '../data.mjs'
import { money } from '../money.mjs'
import { orders } from '../orders.mjs'
import { priced } from '../pricing.mjs'
import { layout, safe } from './layout.mjs'

const allRefunds = () => {
  try {
    return load('refunds')
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}

const isDay = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? '')) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d
}

export function analyticsData(params) {
  const from = params.get('from')
  const to = params.get('to')
  if (from && !isDay(from)) throw new Error('Invalid from date.')
  if (to && !isDay(to)) throw new Error('Invalid to date.')
  if (from && to && from > to) throw new Error('from must not be after to.')

  const products = new Map(load('products').map((p) => [p.sku, p]))
  const list = orders().filter((o) => o.status !== 'cancelled' && (!from || o.date >= from) && (!to || o.date <= to))
  const refundsByOrder = new Map()
  for (const r of allRefunds()) refundsByOrder.set(r.order, (refundsByOrder.get(r.order) ?? 0) + r.amount)

  let revenueP = 0
  let costP = 0
  const byProd = new Map()
  const byCust = new Map()
  const byCity = new Map()

  for (const o of list) {
    const p = priced(o)
    const netRev = p.toPay - (refundsByOrder.get(o.id) ?? 0)
    revenueP += netRev
    const c = byCust.get(o.customer.id) ?? { id: o.customer.id, name: o.customer.name, revenue: 0 }
    c.revenue += netRev
    byCust.set(o.customer.id, c)
    byCity.set(o.customer.city, (byCity.get(o.customer.city) ?? 0) + netRev)

    const lineNets = o.lines.map((l) => {
      const g = l.qty * l.price
      return g - Math.round((g * p.percent) / 100)
    })
    const diff = p.toPay - lineNets.reduce((a, b) => a + b, 0)
    if (lineNets.length && diff) lineNets[0] += diff

    o.lines.forEach((l, i) => {
      const prod = products.get(l.sku)
      costP += l.qty * (prod?.cost ?? 0)
      const entry = byProd.get(l.sku) ?? { sku: l.sku, name: prod?.name ?? l.sku, units: 0, revenue: 0 }
      entry.units += l.qty
      entry.revenue += lineNets[i]
      byProd.set(l.sku, entry)
    })
  }

  const profitP = revenueP - costP
  const margin = revenueP > 0 ? Number(((profitP / revenueP) * 100).toFixed(1)) : 0
  const top_products = [...byProd.values()]
    .sort((a, b) => b.revenue - a.revenue || a.sku.localeCompare(b.sku))
    .map((x) => ({ sku: x.sku, name: x.name, units: x.units, revenue: x.revenue / 100 }))
  const top_customers = [...byCust.values()]
    .sort((a, b) => b.revenue - a.revenue || a.id.localeCompare(b.id))
    .map((x) => ({ id: x.id, name: x.name, revenue: x.revenue / 100, share: revenueP > 0 ? Number(((x.revenue / revenueP) * 100).toFixed(1)) : 0 }))
  const by_city = [...byCity.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([city, rev]) => ({ city, revenue: rev / 100 }))

  return {
    from: from || null,
    to: to || null,
    orders: list.length,
    revenue: revenueP / 100,
    cost: costP / 100,
    profit: profitP / 100,
    margin_percent: margin,
    top_products,
    top_customers,
    by_city,
  }
}

export function analyticsPage(params) {
  const d = analyticsData(params)
  return layout(
    'Analytics',
    `<nav><a href="/orders">Orders</a></nav>
<h1>Sales Analytics</h1>
<p>Revenue: <strong>${money(Math.round(d.revenue * 100))}</strong> · Cost: <strong>${money(Math.round(d.cost * 100))}</strong> · Gross profit: <strong>${money(Math.round(d.profit * 100))}</strong> · Margin: <strong>${d.margin_percent}%</strong></p>
<h2>Top Products</h2>
<table>
<thead><tr><th>SKU</th><th>Product</th><th class="amount">Units</th><th class="amount">Revenue</th></tr></thead>
<tbody>
${d.top_products.map((p) => `<tr><td data-name="SKU">${safe(p.sku)}</td><td data-name="Product">${safe(p.name)}</td><td data-name="Units" class="amount">${p.units}</td><td data-name="Revenue" class="amount">${money(Math.round(p.revenue * 100))}</td></tr>`).join('\n')}
</tbody>
</table>
<h2>Top Customers</h2>
<table>
<thead><tr><th>Customer</th><th class="amount">Revenue</th><th class="amount">Share</th></tr></thead>
<tbody>
${d.top_customers.map((c) => `<tr><td data-name="Customer">${safe(c.name)}</td><td data-name="Revenue" class="amount">${money(Math.round(c.revenue * 100))}</td><td data-name="Share" class="amount">${c.share}%</td></tr>`).join('\n')}
</tbody>
</table>
<h2>By City</h2>
<table>
<thead><tr><th>City</th><th class="amount">Revenue</th></tr></thead>
<tbody>
${d.by_city.map((c) => `<tr><td data-name="City">${safe(c.city)}</td><td data-name="Revenue" class="amount">${money(Math.round(c.revenue * 100))}</td></tr>`).join('\n')}
</tbody>
</table>`,
  )
}
