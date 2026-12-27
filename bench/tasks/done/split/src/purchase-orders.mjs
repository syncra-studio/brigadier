import { load, save } from './data.mjs'
import { today } from './dates.mjs'
import { money } from './money.mjs'
import { left, right } from './text.mjs'

const isDay = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? '')) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d
}

const addDays = (dateStr, days) => {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  const two = (n) => String(n).padStart(2, '0')
  return `${dt.getUTCFullYear()}-${two(dt.getUTCMonth() + 1)}-${two(dt.getUTCDate())}`
}

const loadPos = () => {
  try {
    return load('purchase-orders')
  } catch (e) {
    if (e.code === 'ENOENT') return []
    throw e
  }
}

export function draftPo(supplierId, dateStr = today()) {
  if (!supplierId) throw new Error('Name the supplier id.')
  if (!isDay(dateStr)) throw new Error('Give the date as 2026-06-01.')
  const supplier = load('suppliers').find((s) => s.id === supplierId)
  if (!supplier) throw new Error(`There is no supplier ${supplierId}.`)
  const products = load('products').filter((p) => p.supplier === supplier.id)
  const pos = loadPos()

  const onOrder = new Map()
  for (const po of pos) {
    if (po.status !== 'open' && po.status !== 'partial') continue
    for (const l of po.lines) {
      const rem = l.qty - (l.received ?? 0)
      if (rem > 0) onOrder.set(l.sku, (onOrder.get(l.sku) ?? 0) + rem)
    }
  }

  const effective = (p) => p.stock + (onOrder.get(p.sku) ?? 0)
  const low = products.filter((p) => effective(p) <= p.min)
  if (!low.length) return `Nothing is low for ${supplier.name}.`

  const orderQty = new Map()
  for (const p of low) {
    const need = Math.max(0, 2 * p.min - effective(p))
    const pack = p.pack || 1
    const qty = Math.max(pack, Math.ceil(need / pack) * pack)
    orderQty.set(p.sku, qty)
  }

  const totalCost = () => products.reduce((s, p) => s + (orderQty.get(p.sku) ?? 0) * p.cost, 0)
  while (totalCost() < (supplier.min_order ?? 0)) {
    const pick = [...products].sort((a, b) => {
      const ra = (effective(a) + (orderQty.get(a.sku) ?? 0)) / a.min
      const rb = (effective(b) + (orderQty.get(b.sku) ?? 0)) / b.min
      return ra - rb || a.sku.localeCompare(b.sku)
    })[0]
    if (!pick) break
    orderQty.set(pick.sku, (orderQty.get(pick.sku) ?? 0) + (pick.pack || 1))
  }

  const nextNum = Math.max(0, ...pos.map((po) => Number(String(po.id).replace(/^\D+/, '')) || 0)) + 1
  const id = `PO-${String(nextNum).padStart(3, '0')}`
  const lines = products
    .filter((p) => (orderQty.get(p.sku) ?? 0) > 0)
    .sort((a, b) => a.sku.localeCompare(b.sku))
    .map((p) => ({ sku: p.sku, qty: orderQty.get(p.sku), received: 0, cost: p.cost }))

  const po = { id, supplier: supplier.id, date: dateStr, expected: addDays(dateStr, supplier.lead_days), status: 'open', lines }
  save('purchase-orders', [...pos, po])
  return [
    `${po.id} for ${supplier.name} (expected ${po.expected})`,
    ...lines.map((l) => `${left(l.sku, 10)} ${right(l.qty, 5)} x ${right(money(l.cost), 9)} = ${right(money(l.qty * l.cost), 10)}`),
    `Total: ${money(totalCost())}`,
  ].join('\n')
}

export function receive(poId, sku, qtyStr) {
  if (!/^[1-9]\d*$/.test(String(qtyStr ?? ''))) throw new Error('Give a positive whole quantity.')
  const qty = Number(qtyStr)
  const pos = loadPos()
  const po = pos.find((p) => p.id === poId)
  if (!po) throw new Error(`There is no purchase order ${poId}.`)
  if (po.status === 'received') throw new Error(`Purchase order ${poId} is already received.`)
  if (po.status === 'cancelled') throw new Error(`Purchase order ${poId} is cancelled.`)
  const line = po.lines.find((l) => l.sku === sku)
  if (!line) throw new Error(`Purchase order ${poId} has no ${sku}.`)
  const leftQty = line.qty - (line.received ?? 0)
  if (qty > leftQty) throw new Error(`Only ${leftQty} of ${sku} left to receive on ${poId}.`)
  const products = load('products')
  const prod = products.find((p) => p.sku === sku)
  if (!prod) throw new Error(`There is no product ${sku}.`)

  line.received = (line.received ?? 0) + qty
  prod.stock += qty
  po.status = po.lines.every((l) => (l.received ?? 0) >= l.qty) ? 'received' : 'partial'
  save('products', products)
  save('purchase-orders', pos)
  return `Received ${qty} x ${sku} on ${po.id} (${po.status}).`
}

export function cancelPo(poId) {
  const pos = loadPos()
  const po = pos.find((p) => p.id === poId)
  if (!po) throw new Error(`There is no purchase order ${poId}.`)
  if (po.status === 'cancelled') throw new Error(`Purchase order ${poId} is already cancelled.`)
  if (po.status !== 'open' || po.lines.some((l) => (l.received ?? 0) > 0)) {
    throw new Error(`Purchase order ${poId} cannot be cancelled after units were received.`)
  }
  po.status = 'cancelled'
  save('purchase-orders', pos)
  return `Cancelled ${po.id}.`
}

export function poStatus(asOf = today()) {
  if (!isDay(asOf)) throw new Error('Give the date as 2026-06-01.')
  const suppliers = new Map(load('suppliers').map((s) => [s.id, s.name]))
  const open = loadPos().filter((po) => po.status === 'open' || po.status === 'partial')
  if (!open.length) return 'No open purchase orders.'
  return open
    .map((po) => {
      const remUnits = po.lines.reduce((s, l) => s + (l.qty - (l.received ?? 0)), 0)
      const remCost = po.lines.reduce((s, l) => s + (l.qty - (l.received ?? 0)) * l.cost, 0)
      const flag = po.expected < asOf ? ' OVERDUE' : ''
      return `${left(po.id, 8)} ${left(suppliers.get(po.supplier) ?? po.supplier, 26)} expected ${po.expected}  ${right(remUnits, 4)} units  ${right(money(remCost), 10)}${flag}`
    })
    .join('\n')
}
