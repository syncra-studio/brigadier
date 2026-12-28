import { resolveSku } from './archive.mjs'
import { load, loadOptional, save } from './data.mjs'
import { priced } from './pricing.mjs'

export function auditData({ fix = false, upTo = null } = {}) {
  const products = new Set(load('products').map((p) => p.sku))
  const customers = new Map(load('customers').map((c) => [c.id, c]))
  const aliases = loadOptional('sku-aliases', {})
  const closedMonths = new Set(loadOptional('closes', []).map((c) => c.month))
  const orders = load('orders').map((o) => ({ ...o, lines: o.lines.map((l) => ({ ...l })) }))
  const returns = loadOptional('returns', []).map((r) => ({ ...r }))
  const payments = loadOptional('payments', []).map((p) => ({ ...p }))

  const orderMap = new Map(orders.map((o) => [o.id, o]))
  const inRange = (date) => !upTo || date <= upTo

  const paidByOrder = new Map()
  for (const p of payments) {
    if (p.order != null) paidByOrder.set(p.order, (paidByOrder.get(p.order) ?? 0) + p.amount)
  }
  const returnByOrder = new Map()
  for (const r of returns) {
    if (r.order != null) returnByOrder.set(r.order, (returnByOrder.get(r.order) ?? 0) + r.amount)
  }

  const issues = []
  const fixed = []
  let ordersDirty = false
  let returnsDirty = false

  for (const o of orders) {
    if (!inRange(o.date)) continue
    const closed = closedMonths.has(o.date.slice(0, 7))
    const cust = customers.get(o.customer)
    if (!cust) {
      issues.push(`Order ${o.id}: unknown customer ${o.customer}`)
    }
    if (o.due < o.date) {
      if (fix && !closed) {
        o.due = o.date
        ordersDirty = true
        fixed.push(`Order ${o.id}: set due date to ${o.date}`)
      } else {
        issues.push(`Order ${o.id}: due date ${o.due} is before order date ${o.date}${closed ? ' (closed month)' : ''}`)
      }
    }
    for (const l of o.lines) {
      if (!products.has(l.sku)) {
        let resolved = null
        try {
          const r = resolveSku(l.sku, aliases)
          if (products.has(r)) resolved = r
        } catch {}
        if (resolved && fix && !closed) {
          fixed.push(`Order ${o.id}: resolved SKU ${l.sku} -> ${resolved}`)
          l.sku = resolved
          ordersDirty = true
        } else {
          issues.push(
            `Order ${o.id}: unknown SKU ${l.sku}${resolved ? ` (alias -> ${resolved})` : ''}${closed ? ' (closed month)' : ''}`,
          )
        }
      }
    }
    if (cust && o.status !== 'cancelled') {
      const dueAmount = priced({ ...o, customer: cust }).toPay
      const paid = paidByOrder.get(o.id) ?? 0
      const ret = returnByOrder.get(o.id) ?? 0
      if (o.status === 'open' && dueAmount > 0 && paid + ret >= dueAmount) {
        if (fix && !closed) {
          o.status = 'paid'
          ordersDirty = true
          fixed.push(`Order ${o.id}: marked paid (settled by payments/returns)`)
        } else {
          issues.push(`Order ${o.id}: status is open but settled (${paid + ret} >= ${dueAmount})${closed ? ' (closed month)' : ''}`)
        }
      } else if (o.status === 'paid' && paid > 0 && paid + ret < dueAmount) {
        issues.push(`Order ${o.id}: marked paid with only ${paid + ret} of ${dueAmount} settled`)
      }
    }
  }

  for (const r of returns) {
    if (!inRange(r.date)) continue
    const closed = closedMonths.has(r.date.slice(0, 7))
    if (r.customer && !customers.has(r.customer)) {
      issues.push(`Return ${r.id}: unknown customer ${r.customer}`)
    }
    if (r.order != null && !orderMap.has(r.order)) {
      issues.push(`Return ${r.id}: references missing order ${r.order}`)
    }
    if (r.sku && !products.has(r.sku)) {
      let resolved = null
      try {
        const res = resolveSku(r.sku, aliases)
        if (products.has(res)) resolved = res
      } catch {}
      if (resolved && fix && !closed) {
        fixed.push(`Return ${r.id}: resolved SKU ${r.sku} -> ${resolved}`)
        r.sku = resolved
        returnsDirty = true
      } else {
        issues.push(`Return ${r.id}: unknown SKU ${r.sku}${closed ? ' (closed month)' : ''}`)
      }
    }
  }

  for (const p of payments) {
    if (!inRange(p.date)) continue
    if (p.customer && !customers.has(p.customer)) {
      issues.push(`Payment ${p.id}: unknown customer ${p.customer}`)
    }
    if (p.order != null && !orderMap.has(p.order)) {
      issues.push(`Payment ${p.id}: references missing order ${p.order}`)
    }
  }

  if (ordersDirty) save('orders', orders)
  if (returnsDirty) save('returns', returns)
  return { issues, fixed }
}

export function audit(...args) {
  const fix = args.includes('--fix')
  const { issues, fixed } = auditData({ fix })
  const lines = []
  for (const f of fixed) lines.push(`FIXED: ${f}`)
  for (const i of issues) lines.push(`ISSUE: ${i}`)
  if (!lines.length) lines.push('Audit clean: 0 issues.')
  if (issues.length) {
    throw new Error(lines.join('\n'))
  }
  return lines.join('\n')
}
