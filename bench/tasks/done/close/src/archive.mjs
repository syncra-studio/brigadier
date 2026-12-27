import fs from 'node:fs'
import path from 'node:path'
import { load, loadOptional, save } from './data.mjs'
import { day } from './dates.mjs'

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

export function resolveSku(sku, aliases = {}) {
  const seen = new Set()
  let cur = sku
  while (Object.prototype.hasOwnProperty.call(aliases, cur)) {
    if (seen.has(cur)) throw new Error(`Alias cycle detected at SKU ${cur}.`)
    seen.add(cur)
    cur = aliases[cur]
  }
  return cur
}

function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number)
  return day(new Date(Date.UTC(y, m - 1, d + days)))
}

function parseCsvLine(line) {
  const cells = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (ch === '"') {
        inQuotes = false
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  cells.push(cur.trim())
  return cells
}

const sameOrder = (a, b) =>
  a.date === b.date &&
  a.due === b.due &&
  a.customer === b.customer &&
  a.lines.length === b.lines.length &&
  a.lines.every((l, i) => l.sku === b.lines[i].sku && l.qty === b.lines[i].qty && l.price === b.lines[i].price)

const sameReturn = (a, b) =>
  a.date === b.date &&
  a.customer === b.customer &&
  a.sku === b.sku &&
  a.qty === b.qty &&
  a.amount === b.amount

export function importArchive(dir) {
  if (!dir) throw new Error('Name the archive folder.')
  if (!fs.existsSync(dir)) throw new Error(`Archive folder not found: ${dir}`)
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.csv')).sort()
  const aliases = loadOptional('sku-aliases', {})
  const products = new Set(load('products').map((p) => p.sku))
  const customers = new Set(load('customers').map((c) => c.id))
  const closedMonths = new Set(loadOptional('closes', []).map((c) => c.month))

  const byTx = new Map()
  for (const f of files) {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8').replace(/^\uFEFF/, '').trim()
    if (!raw) continue
    const lines = raw.split(/\r?\n/)
    const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase())
    const idx = (k) => header.indexOf(k)
    const iTx = idx('tx_id')
    const iDate = idx('date')
    const iCust = idx('customer')
    const iSku = idx('sku')
    const iQty = idx('qty')
    const iPrice = idx('unit_price_pence')
    if ([iTx, iDate, iCust, iSku, iQty, iPrice].some((i) => i < 0)) {
      throw new Error(`Archive ${f} is missing required columns.`)
    }
    for (let n = 1; n < lines.length; n++) {
      if (!lines[n].trim()) continue
      const cols = parseCsvLine(lines[n])
      const tx_id = cols[iTx]
      const date = cols[iDate]
      const customer = cols[iCust]
      const rawSku = cols[iSku]
      const qty = Number(cols[iQty])
      const unitPrice = Number(cols[iPrice])
      if (!tx_id) throw new Error(`${f} line ${n + 1}: missing tx_id.`)
      if (!ISO_DAY.test(date)) throw new Error(`${f} line ${n + 1}: invalid date ${date}.`)
      if (!Number.isInteger(qty) || qty === 0) throw new Error(`${f} line ${n + 1}: invalid qty ${cols[iQty]}.`)
      if (!Number.isInteger(unitPrice) || unitPrice < 0) {
        throw new Error(`${f} line ${n + 1}: invalid unit_price_pence ${cols[iPrice]}.`)
      }
      const sku = resolveSku(rawSku, aliases)
      byTx.set(tx_id, { tx_id, date, customer, sku, qty, unitPrice, file: f, line: n + 1 })
    }
  }

  for (const row of byTx.values()) {
    if (!customers.has(row.customer)) {
      throw new Error(`Unknown customer ${row.customer} in ${row.tx_id}.`)
    }
    if (!products.has(row.sku)) {
      throw new Error(`Unknown SKU ${row.sku} in ${row.tx_id}.`)
    }
  }

  const orders = load('orders').map((o) => ({ ...o, lines: o.lines.map((l) => ({ ...l })) }))
  const returns = loadOptional('returns', []).map((r) => ({ ...r }))
  const orderByTx = new Map(orders.filter((o) => o.source_tx).map((o) => [o.source_tx, o]))
  const returnByTx = new Map(returns.filter((r) => r.source_tx).map((r) => [r.source_tx, r]))

  let nextOrderId = Math.max(0, ...orders.map((o) => o.id)) + 1
  let nextReturnNum =
    Math.max(
      0,
      ...returns.map((r) => {
        const m = /^R-(\d+)$/.exec(String(r.id ?? ''))
        return m ? Number(m[1]) : 0
      }),
    ) + 1

  let addedOrders = 0
  let updatedOrders = 0
  let addedReturns = 0
  let updatedReturns = 0

  for (const row of byTx.values()) {
    const month = row.date.slice(0, 7)
    if (row.qty > 0) {
      const candidate = {
        source_tx: row.tx_id,
        date: row.date,
        due: addDays(row.date, 14),
        customer: row.customer,
        status: 'open',
        lines: [{ sku: row.sku, qty: row.qty, price: row.unitPrice }],
      }
      const existing = orderByTx.get(row.tx_id)
      if (existing) {
        const oldMonth = existing.date.slice(0, 7)
        if (!sameOrder(existing, candidate)) {
          if (closedMonths.has(oldMonth) || closedMonths.has(month)) {
            throw new Error(`Cannot modify closed month ${closedMonths.has(month) ? month : oldMonth} (${row.tx_id}).`)
          }
          existing.date = candidate.date
          existing.due = candidate.due
          existing.customer = candidate.customer
          existing.lines = candidate.lines
          updatedOrders++
        }
      } else {
        if (closedMonths.has(month)) {
          throw new Error(`Cannot import ${row.tx_id} into closed month ${month}.`)
        }
        const created = { id: nextOrderId++, ...candidate }
        orders.push(created)
        orderByTx.set(row.tx_id, created)
        addedOrders++
      }
    } else {
      const absQty = Math.abs(row.qty)
      const candidate = {
        source_tx: row.tx_id,
        date: row.date,
        customer: row.customer,
        sku: row.sku,
        qty: absQty,
        amount: absQty * row.unitPrice,
      }
      const existing = returnByTx.get(row.tx_id)
      if (existing) {
        const oldMonth = existing.date.slice(0, 7)
        if (!sameReturn(existing, candidate)) {
          if (closedMonths.has(oldMonth) || closedMonths.has(month)) {
            throw new Error(`Cannot modify closed month ${closedMonths.has(month) ? month : oldMonth} (${row.tx_id}).`)
          }
          existing.date = candidate.date
          existing.customer = candidate.customer
          existing.sku = candidate.sku
          existing.qty = candidate.qty
          existing.amount = candidate.amount
          updatedReturns++
        }
      } else {
        if (closedMonths.has(month)) {
          throw new Error(`Cannot import return ${row.tx_id} into closed month ${month}.`)
        }
        const created = { id: `R-${String(nextReturnNum++).padStart(3, '0')}`, ...candidate }
        returns.push(created)
        returnByTx.set(row.tx_id, created)
        addedReturns++
      }
    }
  }

  if (addedOrders || updatedOrders) save('orders', orders)
  if (addedReturns || updatedReturns) save('returns', returns)
  return `Imported ${addedOrders} new orders (${updatedOrders} updated) and ${addedReturns} new returns (${updatedReturns} updated).`
}
