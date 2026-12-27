import fs from 'node:fs'
import path from 'node:path'
import { load, save } from './data.mjs'

// Work in progress: still needs testing on chained aliases and repeat orders.
const loadOptional = (name, fallback = []) => {
  try {
    return load(name)
  } catch (e) {
    if (e.code === 'ENOENT') return fallback
    throw e
  }
}

export function resolveSku(sku, aliases) {
  return aliases[sku] ?? sku
}

export function importArchive(dir) {
  if (!dir) throw new Error('Name the archive folder.')
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).sort()
  const aliases = loadOptional('sku-aliases', {})
  const seen = new Set()
  const rows = []
  for (const f of files) {
    const lines = fs.readFileSync(path.join(dir, f), 'utf8').trim().split(/\r?\n/).slice(1)
    for (const l of lines) {
      if (!l.trim()) continue
      const [tx_id, date, customer, rawSku, qtyStr, priceStr] = l.split(',').map((s) => s.trim())
      const sku = resolveSku(rawSku, aliases)
      const key = `${date}|${sku}|${qtyStr}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ tx_id, date, customer, sku, qty: Number(qtyStr), price: Number(priceStr) })
    }
  }
  const orders = load('orders')
  let nextId = Math.max(0, ...orders.map((o) => o.id)) + 1
  for (const r of rows) {
    if (r.qty > 0) {
      orders.push({ id: nextId++, source_tx: r.tx_id, date: r.date, due: r.date, customer: r.customer, status: 'open', lines: [{ sku: r.sku, qty: r.qty, price: r.price }] })
    }
  }
  save('orders', orders)
  return `Imported ${rows.length} rows.`
}
