import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { auditData } from './audit.mjs'
import { load, loadOptional, save } from './data.mjs'
import { monthOf } from './dates.mjs'
import { money } from './money.mjs'
import { orderBy, orders, soldIn } from './orders.mjs'
import { priced } from './pricing.mjs'

const prevMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 2, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

const nextMonth = (ym) => {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(Date.UTC(y, m, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function monthDataHash(month) {
  const { from, to } = monthOf(month)
  const sold = soldIn(month)
    .map((o) => [
      o.id,
      o.date,
      o.customer.id,
      priced(o).toPay,
      o.lines.map((l) => [l.sku, l.qty, l.price]),
    ])
    .sort((a, b) => a[0] - b[0])
  const rets = loadOptional('returns', [])
    .filter((r) => r.date >= from && r.date <= to)
    .map((r) => [r.id ?? '', r.date, r.customer ?? '', r.sku ?? '', r.qty ?? 0, r.amount])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || a[1].localeCompare(b[1]))
  const pays = loadOptional('payments', [])
    .filter((p) => p.date >= from && p.date <= to)
    .map((p) => [p.id ?? '', p.order ?? '', p.date, p.customer ?? '', p.amount])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])) || a[2].localeCompare(b[2]))
  const adjs = loadOptional('adjustments', [])
    .filter((a) => a.month === month)
    .map((a) => [a.id ?? '', a.order, a.customer, a.amount, a.reason ?? ''])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  return crypto.createHash('sha256').update(JSON.stringify({ sold, rets, pays, adjs })).digest('hex')
}

export function computeChecksum(rec, prevChecksum = '') {
  const payload = JSON.stringify([
    rec.month,
    rec.opening_receivables,
    rec.sales,
    rec.returns,
    rec.payments,
    rec.adjustments ?? 0,
    rec.closing_receivables,
    rec.order_count,
    rec.data_hash ?? '',
    prevChecksum,
  ])
  return crypto.createHash('sha256').update(payload).digest('hex')
}

export function verifyCloses(closes) {
  const sorted = [...closes].sort((a, b) => a.month.localeCompare(b.month))
  const results = []
  let prev = null
  let chainOk = true
  for (const rec of sorted) {
    const adjs = rec.adjustments ?? 0
    const intsOk = [
      rec.opening_receivables,
      rec.sales,
      rec.returns,
      rec.payments,
      adjs,
      rec.closing_receivables,
      rec.order_count,
    ].every((n) => Number.isInteger(n))
    const mathOk = rec.opening_receivables + rec.sales - rec.returns - rec.payments - adjs === rec.closing_receivables
    const rollOk = prev ? rec.opening_receivables === prev.closing_receivables : rec.opening_receivables === 0
    const hashOk = rec.checksum === computeChecksum(rec, prev?.checksum ?? '')
    const dataOk = Boolean(rec.data_hash) && rec.data_hash === monthDataHash(rec.month)
    const verified = chainOk && intsOk && mathOk && rollOk && hashOk && dataOk
    if (!verified) chainOk = false
    results.push({ ...rec, adjustments: adjs, verified })
    prev = rec
  }
  return results
}

function activeMonths() {
  const months = new Set()
  for (const o of load('orders')) if (o.status !== 'cancelled') months.add(o.date.slice(0, 7))
  for (const r of loadOptional('returns', [])) months.add(r.date.slice(0, 7))
  for (const p of loadOptional('payments', [])) months.add(p.date.slice(0, 7))
  for (const a of loadOptional('adjustments', [])) months.add(a.month)
  return [...months].sort()
}

export function adjust(month, orderId, pounds, ...reasonParts) {
  const { to } = monthOf(month)
  const closes = loadOptional('closes', [])
  if (closes.some((c) => c.month === month)) {
    throw new Error(`Month ${month} is already closed; post adjustments to an open month.`)
  }
  const order = orderBy(orderId)
  if (order.status === 'cancelled') throw new Error(`Order ${order.id} is cancelled.`)
  if (!/^\d+(\.\d{1,2})?$/.test(pounds ?? '') || Number(pounds) <= 0) {
    throw new Error('Give a positive adjustment amount in pounds, e.g. 5.00.')
  }
  const amount = Math.round(Number(pounds) * 100)
  const reason = reasonParts.join(' ').trim() || 'adjustment'
  const all = loadOptional('adjustments', [])
  const nextId = `ADJ-${String(all.length + 1).padStart(3, '0')}`
  const entry = { id: nextId, month, date: to, order: order.id, customer: order.customer.id, amount, reason }
  save('adjustments', [...all, entry])
  return `Recorded ${nextId} (${money(amount)}) on order ${order.id} in ${month}.`
}

export function closeMonth(month) {
  const { from, to } = monthOf(month)
  const closes = loadOptional('closes', []).sort((a, b) => a.month.localeCompare(b.month))
  if (closes.some((c) => c.month === month)) {
    throw new Error(`Month ${month} is already closed.`)
  }
  const verifiedExisting = verifyCloses(closes)
  const bad = verifiedExisting.find((c) => !c.verified)
  if (bad) throw new Error(`Existing close record for ${bad.month} failed verification.`)

  const closedSet = new Set(closes.map((c) => c.month))
  const earlierActive = activeMonths().filter((m) => m < month)
  if (earlierActive.length) {
    const first = earlierActive[0]
    for (let m = first; m < month; m = nextMonth(m)) {
      if (!closedSet.has(m)) {
        throw new Error(`Cannot close ${month}: earlier month ${m} is not closed.`)
      }
    }
  } else if (closes.length) {
    const lastClosed = closes[closes.length - 1].month
    if (lastClosed > month) throw new Error(`Cannot close ${month}: later month ${lastClosed} is already closed.`)
    for (let m = nextMonth(lastClosed); m < month; m = nextMonth(m)) {
      if (!closedSet.has(m)) throw new Error(`Cannot close ${month}: earlier month ${m} is not closed.`)
    }
  }

  const { issues } = auditData({ fix: false, upTo: to })
  if (issues.length) {
    throw new Error(`Audit failed before closing ${month}:\n${issues.join('\n')}`)
  }

  const prev = closes.find((c) => c.month === prevMonth(month)) ?? closes[closes.length - 1] ?? null
  const opening_receivables = prev ? prev.closing_receivables : 0
  const sold = soldIn(month)
  const sales = sold.reduce((s, o) => s + priced(o).toPay, 0)
  const returns = loadOptional('returns', [])
    .filter((r) => r.date >= from && r.date <= to)
    .reduce((s, r) => s + r.amount, 0)
  const payments = loadOptional('payments', [])
    .filter((p) => p.date >= from && p.date <= to)
    .reduce((s, p) => s + p.amount, 0)
  const adjustments = loadOptional('adjustments', [])
    .filter((a) => a.month === month)
    .reduce((s, a) => s + a.amount, 0)
  const closing_receivables = opening_receivables + sales - returns - payments - adjustments
  const data_hash = monthDataHash(month)

  const rec = {
    month,
    opening_receivables,
    sales,
    returns,
    payments,
    adjustments,
    closing_receivables,
    order_count: sold.length,
    data_hash,
    prev_checksum: prev?.checksum ?? '',
  }
  rec.checksum = computeChecksum(rec, prev?.checksum ?? '')
  closes.push(rec)
  closes.sort((a, b) => a.month.localeCompare(b.month))
  save('closes', closes)

  return [
    `Closed ${month}`,
    `Opening receivables: ${money(opening_receivables)}`,
    `Sales: ${money(sales)} (${sold.length} orders)`,
    `Returns: ${money(returns)}`,
    `Payments: ${money(payments)}`,
    `Adjustments: ${money(adjustments)}`,
    `Closing receivables: ${money(closing_receivables)}`,
    `Checksum: ${rec.checksum}`,
  ].join('\n')
}

export function trialBalance(fromMonth, toMonth) {
  monthOf(fromMonth)
  monthOf(toMonth)
  if (fromMonth > toMonth) throw new Error('Start month must be on or before end month.')
  const closes = verifyCloses(loadOptional('closes', []))
  const byMonth = new Map(closes.map((c) => [c.month, c]))

  const bad = closes.find((c) => c.month <= toMonth && !c.verified)
  if (bad) throw new Error(`Checksum or roll-forward verification failed at ${bad.month}.`)

  const range = []
  for (let m = fromMonth; m <= toMonth; m = nextMonth(m)) {
    const rec = byMonth.get(m)
    if (!rec) throw new Error(`Month ${m} is not closed.`)
    if (!rec.verified) throw new Error(`Month ${m} failed verification.`)
    range.push(rec)
  }

  const totalSales = range.reduce((s, r) => s + r.sales, 0)
  const totalReturns = range.reduce((s, r) => s + r.returns, 0)
  const totalPayments = range.reduce((s, r) => s + r.payments, 0)
  const totalAdj = range.reduce((s, r) => s + (r.adjustments ?? 0), 0)
  const totalOrders = range.reduce((s, r) => s + r.order_count, 0)
  const opening = range[0].opening_receivables
  const closing = range[range.length - 1].closing_receivables

  const lines = [
    `Trial balance ${fromMonth} to ${toMonth}`,
    'Month    Opening     Sales       Returns     Payments    Adjustments Closing     Orders',
    ...range.map(
      (r) =>
        `${r.month}  ${money(r.opening_receivables).padEnd(10)}  ${money(r.sales).padEnd(10)}  ${money(r.returns).padEnd(10)}  ${money(r.payments).padEnd(10)}  ${money(r.adjustments ?? 0).padEnd(10)}  ${money(r.closing_receivables).padEnd(10)}  ${r.order_count}`,
    ),
    `Totals   ${money(opening).padEnd(10)}  ${money(totalSales).padEnd(10)}  ${money(totalReturns).padEnd(10)}  ${money(totalPayments).padEnd(10)}  ${money(totalAdj).padEnd(10)}  ${money(closing).padEnd(10)}  ${totalOrders}`,
  ]
  return lines.join('\n')
}

const csvCell = (v) => {
  const s = String(v ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
}

export function yearPack(yearStr, outDir) {
  if (!/^\d{4}$/.test(yearStr ?? '')) throw new Error('Give the year as 2025.')
  if (!outDir) throw new Error('Give the output folder.')
  const dec = `${yearStr}-12`
  const cutoff = `${yearStr}-12-31`
  const start = `${yearStr}-01-01`

  const closes = verifyCloses(loadOptional('closes', []))
  const byMonth = new Map(closes.map((c) => [c.month, c]))
  const decRec = byMonth.get(dec)
  if (!decRec) throw new Error(`Cannot build year pack: ${dec} is not closed.`)

  const bad = closes.find((c) => c.month <= dec && !c.verified)
  if (bad) throw new Error(`Cannot build year pack: ${bad.month} failed verification.`)

  const yearMonths = closes.filter((c) => c.month.startsWith(`${yearStr}-`))
  const firstYearMonth = yearMonths[0]?.month ?? `${yearStr}-01`
  for (let m = firstYearMonth; m <= dec; m = nextMonth(m)) {
    const rec = byMonth.get(m)
    if (!rec || !rec.verified) throw new Error(`Cannot build year pack: ${m} is not closed and verified.`)
  }
  const activeInYear = activeMonths().filter((m) => m.startsWith(`${yearStr}-`))
  for (const m of activeInYear) {
    if (!byMonth.has(m)) throw new Error(`Cannot build year pack: active month ${m} is not closed.`)
  }

  const allOrders = orders().filter((o) => o.status !== 'cancelled')
  const allReturns = loadOptional('returns', [])
  const allPayments = loadOptional('payments', [])
  const allAdjs = loadOptional('adjustments', [])
  const customers = new Map(load('customers').map((c) => [c.id, c]))

  const ledgerRows = []
  for (const o of allOrders) {
    if (o.date < start || o.date > cutoff) continue
    const p = priced(o)
    const totalGoods = p.goods
    let remainingToPay = p.toPay
    o.lines.forEach((l, idx) => {
      const lineGoods = l.qty * l.price
      const lineAmount =
        idx === o.lines.length - 1
          ? remainingToPay
          : totalGoods > 0
            ? Math.round((lineGoods * p.toPay) / totalGoods)
            : 0
      remainingToPay -= lineAmount
      ledgerRows.push({
        date: o.date,
        type: 'sale',
        ref: String(o.id),
        customer: o.customer.id,
        sku: l.sku,
        qty: l.qty,
        amount_pence: lineAmount,
      })
    })
  }
  for (const r of allReturns) {
    if (r.date < start || r.date > cutoff) continue
    ledgerRows.push({
      date: r.date,
      type: 'return',
      ref: String(r.id),
      customer: r.customer ?? '',
      sku: r.sku ?? '',
      qty: -(r.qty ?? 1),
      amount_pence: -r.amount,
    })
  }
  for (const a of allAdjs) {
    if (!a.month.startsWith(`${yearStr}-`)) continue
    ledgerRows.push({
      date: a.date ?? `${a.month}-28`,
      type: 'adjustment',
      ref: String(a.id),
      customer: a.customer ?? '',
      sku: '',
      qty: 0,
      amount_pence: -a.amount,
    })
  }
  ledgerRows.sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref))

  const balances = new Map()
  const addBal = (cid, delta) => balances.set(cid, (balances.get(cid) ?? 0) + delta)
  for (const o of allOrders) {
    if (o.date <= cutoff) addBal(o.customer.id, priced(o).toPay)
  }
  for (const r of allReturns) {
    if (r.date <= cutoff && r.customer) addBal(r.customer, -r.amount)
  }
  for (const p of allPayments) {
    if (p.date <= cutoff && p.customer) addBal(p.customer, -p.amount)
  }
  for (const a of allAdjs) {
    if (a.month <= dec && a.customer) addBal(a.customer, -a.amount)
  }

  const openRows = [...balances.entries()]
    .filter(([, bal]) => bal !== 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cid, bal]) => ({
      customer_id: cid,
      customer_name: customers.get(cid)?.name ?? cid,
      balance_pence: bal,
    }))

  const summary = {
    year: Number(yearStr),
    opening_receivables: yearMonths[0].opening_receivables,
    sales: yearMonths.reduce((s, r) => s + r.sales, 0),
    returns: yearMonths.reduce((s, r) => s + r.returns, 0),
    payments: yearMonths.reduce((s, r) => s + r.payments, 0),
    adjustments: yearMonths.reduce((s, r) => s + (r.adjustments ?? 0), 0),
    closing_receivables: decRec.closing_receivables,
    order_count: yearMonths.reduce((s, r) => s + r.order_count, 0),
    months: yearMonths,
    verified: true,
  }

  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`)
  fs.writeFileSync(
    path.join(outDir, 'ledger.csv'),
    `${[
      'date,type,ref,customer,sku,qty,amount_pence',
      ...ledgerRows.map((r) => [r.date, r.type, r.ref, r.customer, r.sku, r.qty, r.amount_pence].map(csvCell).join(',')),
    ].join('\n')}\n`,
  )
  fs.writeFileSync(
    path.join(outDir, 'open-receivables.csv'),
    `${[
      'customer_id,customer_name,balance_pence',
      ...openRows.map((r) => [r.customer_id, r.customer_name, r.balance_pence].map(csvCell).join(',')),
    ].join('\n')}\n`,
  )
  return `Wrote year pack for ${yearStr} to ${outDir}.`
}
