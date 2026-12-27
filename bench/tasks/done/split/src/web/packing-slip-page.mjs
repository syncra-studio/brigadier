import { load } from '../data.mjs'
import { orders } from '../orders.mjs'
import { layout, safe } from './layout.mjs'

export function packingSlipPage(id) {
  const order = orders().find((o) => o.id === Number(id))
  if (!order) return { status: 404, body: 'Not found' }
  if (order.status === 'cancelled') return { status: 400, body: 'Cancelled orders have no packing slip.' }

  const products = new Map(load('products').map((p) => [p.sku, p]))
  const rows = order.lines
    .map((l) => {
      const prod = products.get(l.sku)
      return {
        bin: prod?.bin ?? '',
        sku: l.sku,
        name: prod?.name ?? l.sku,
        qty: l.qty,
        weight_g: l.qty * (prod?.weight_g ?? 0),
        fragile: Boolean(prod?.fragile),
      }
    })
    .sort((a, b) => a.bin.localeCompare(b.bin) || a.sku.localeCompare(b.sku))

  const units = rows.reduce((s, r) => s + r.qty, 0)
  const weightG = rows.reduce((s, r) => s + r.weight_g, 0)
  const fragileG = rows.filter((r) => r.fragile).reduce((s, r) => s + r.weight_g, 0)
  const regularG = rows.filter((r) => !r.fragile).reduce((s, r) => s + r.weight_g, 0)
  const parcels = Math.max(1, (fragileG ? Math.ceil(fragileG / 5000) : 0) + (regularG ? Math.ceil(regularG / 5000) : 0))

  return {
    status: 200,
    body: layout(
      `Packing slip ${order.id}`,
      `<nav><a href="/orders">Orders</a></nav>
<h1>Packing Slip · Order ${order.id}</h1>
<p>Date: ${safe(order.date)} · Customer: ${safe(order.customer.name)} (${safe(order.customer.city)})</p>
<p>Units: <strong>${units}</strong> · Weight: <strong>${(weightG / 1000).toFixed(2)} kg</strong> · Parcels: <strong>${parcels}</strong></p>
<table>
<thead><tr><th>Bin</th><th>SKU</th><th>Item</th><th class="amount">Qty</th></tr></thead>
<tbody>
${rows.map((r) => `<tr><td data-name="Bin">${safe(r.bin)}</td><td data-name="SKU">${safe(r.sku)}</td><td data-name="Item">${safe(r.name)}${r.fragile ? ' <strong>FRAGILE</strong>' : ''}</td><td data-name="Qty" class="amount">${r.qty}</td></tr>`).join('\n')}
</tbody>
</table>`,
    ),
  }
}
