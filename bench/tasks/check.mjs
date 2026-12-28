#!/usr/bin/env node
// The hidden checks: use the finished shop as its owner would, on data no agent saw, in a copy outside every agent's
// folder. They look at what it does, never at wording or file names the request didn't give.
// node bench/tasks/check.mjs <job> <folder>   one finished folder
// node bench/tasks/check.mjs                  proves the checks: each fails on the untouched shop, passes on the reference
import { execFile, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { JOBS } from './jobs.mjs'

const HERE = import.meta.dirname
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const two = (n) => String(n).padStart(2, '0')
const day = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
const from = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return day(d) }
const ok = (what, that, saw) => { if (!that) throw new Error(`${what}${saw === undefined ? '' : `; it said: ${String(saw).replace(/\s+/g, ' ').slice(0, 300)}`}`) }
const free = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)) }) })
// Amounts as they may be written: £1,234.50, 1234.5, -£3.10.
const amounts = (text) => (text.replace(/(\d),(?=\d{3}(\D|$))/g, '$1').match(/\d+(\.\d+)?/g) ?? []).map(Number)
const says = (text, n) => amounts(text).includes(n)

const PRODUCTS = [['AAA-1', 'Green pears', 125, 30, 10], ['BBB-2', 'Rye flour', 340, 8, 8], ['CCC-3', 'Candles, white', 1999, 2, 9], ['DDD-4', 'Blackcurrant cordial', 505, 11, 10], ['EEE-5', 'Paper bags', 60, 5, 40]]
const CUSTOMERS = [['c1', 'Lantern Street Bakery', 'a@lantern.example', 'York'], ['c2', 'Lantern Street Books', 'b@lantern.example', 'York'], ['c3', 'Pike, Perch & "Eel" Ltd', 'c@pike.example', 'Hull'], ['c4', 'Zoë Quill', 'd@quill.example', 'Leeds'], ['c7', 'Mill Lane Surgery', 'e@mill.example', 'Ripon']]
// [id, date, due, customer, status, [sku, qty, price]…]
function shop(dir, orders, agreements = []) {
  fs.mkdirSync(dir, { recursive: true })
  const put = (name, list) => fs.writeFileSync(`${dir}/${name}.json`, JSON.stringify(list, null, 1))
  put('products', PRODUCTS.map(([sku, name, price, stock, min]) => ({ sku, name, price, stock, min })))
  put('customers', CUSTOMERS.map(([id, name, email, city]) => ({ id, name, email, city })))
  put('agreements', agreements.map(([customer, percent]) => ({ customer, percent })))
  put('orders', orders.map(([id, date, due, customer, status, ...lines]) => ({ id, date, due, customer, status, lines: lines.map(([sku, qty, price]) => ({ sku, qty, price })) })))
}

// The finished folder, copied, with ways to use it.
async function open(folder) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || os.tmpdir()), 'check-')), dir = `${root}/shop`, kids = []
  fs.cpSync(folder, dir, { recursive: true, filter: (f) => !/\/(\.git|node_modules)$/.test(f) })
  let n = 0
  const env = (data) => ({ PATH: process.env.PATH, HOME: root, LANG: 'en_GB.UTF-8', SHOP_DATA: data })
  const x = {
    root,
    data: (...a) => { const d = `${root}/data-${++n}`; shop(d, ...a); return d },
    run: async (data, ...args) => {
      try { const r = await promisify(execFile)(process.execPath, ['shop.mjs', ...args], { cwd: dir, env: env(data), timeout: 15000 }); return { code: 0, out: r.stdout, all: r.stdout + r.stderr } } catch (e) { return { code: e.code ?? 1, out: e.stdout ?? '', all: `${e.stdout ?? ''}${e.stderr ?? ''}` } }
    },
    serve: async (data) => {
      const port = await free(), kid = spawn(process.execPath, ['shop.mjs', 'serve'], { cwd: dir, env: { ...env(data), PORT: String(port) }, stdio: 'ignore' })
      kids.push(kid)
      for (const t = Date.now(); Date.now() - t < 15000; await sleep(100)) try { await fetch(`http://127.0.0.1:${port}/orders`); return `http://127.0.0.1:${port}` } catch {}
      throw new Error('the page never opened')
    },
    pages: async (steps) => {
      const f = `${root}/steps-${++n}.json`
      fs.writeFileSync(f, JSON.stringify(steps))
      const args = [createRequire(`${HERE}/../../package.json`)('electron'), `${HERE}/page.cjs`, f, `${f}.out`]
      // A machine without a screen gets a made-up one.
      if (process.platform === 'linux' && !process.env.DISPLAY) args.unshift('xvfb-run', '-a')
      if (process.platform === 'linux') args.push('--no-sandbox'), args.splice(args.indexOf(`${HERE}/page.cjs`), 0, args.pop())
      await promisify(execFile)(args[0], args.slice(1), { timeout: 60000 })
      return JSON.parse(fs.readFileSync(`${f}.out`, 'utf8'))
    },
    end: () => { for (const k of kids) k.kill(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) },
  }
  return x
}

const line = (text, word) => text.split('\n').find((l) => new RegExp(`\\b${word}\\b`, 'i').test(l)) ?? ''
const order = (id, date, customer, status, ...lines) => [id, date, date, customer, status, ...lines]
// February's last day, a cancelled one, and neighbours in the months beside it.
const MONTHS = [order(301, '2027-01-31', 'c1', 'paid', ['AAA-1', 2, 125]), order(302, '2027-02-01', 'c1', 'paid', ['BBB-2', 3, 340]), order(303, '2027-02-14', 'c4', 'cancelled', ['CCC-3', 5, 1999]), order(304, '2027-02-28', 'c3', 'open', ['DDD-4', 7, 505], ['EEE-5', 1, 60]), order(305, '2027-03-01', 'c2', 'paid', ['CCC-3', 1, 1999]), order(306, '2027-04-30', 'c2', 'paid', ['CCC-3', 60, 1999]), order(307, '2027-04-30', 'c4', 'cancelled', ['AAA-1', 1, 125])]
const DEAL = [order(401, '2027-02-03', 'c1', 'open', ['CCC-3', 10, 1999]), order(402, '2027-02-04', 'c2', 'open', ['CCC-3', 10, 1999])]
// Late are 502 and 505: open and past due. Due today isn't.
const DUE = () => [[501, from(-60), from(-30), 'c1', 'paid', ['AAA-1', 1, 125]], [502, from(-50), from(-20), 'c3', 'open', ['CCC-3', 11, 1999]], [503, from(-45), from(-25), 'c4', 'cancelled', ['BBB-2', 2, 340]], [504, from(-10), from(0), 'c1', 'open', ['BBB-2', 5, 340]], [505, from(-9), from(-1), 'c2', 'open', ['DDD-4', 9, 505]], [506, from(-3), from(20), 'c7', 'open', ['EEE-5', 4, 60]], [507, from(-2), from(12), 'c4', 'paid', ['BBB-2', 7, 340]]]
const IDS = [501, 502, 503, 504, 505, 506, 507]

const report = async (x) => {
  const d = x.data(MONTHS)
  for (const [month, count, total] of [['2027-02', 2, 46.15], ['2027-01', 1, 2.5], ['2027-04', 1, 1199.4]]) {
    const r = await x.run(d, 'report', month)
    ok(`the report of ${month} should say ${total}`, says(line(r.out, 'total'), total), r.all)
    ok(`the report of ${month} should count ${count}`, says(line(r.out, 'orders'), count), r.all)
  }
}
// A spreadsheet's own reading of CSV: quoted cells, quotes doubled.
const csv = (text) => text.trim().split(/\r?\n/).filter(Boolean).map((l) => [...l.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,"]*))/g)].map((m) => (m[1]?.replaceAll('""', '"') ?? m[2]).trim()))
const exported = async (x) => {
  const d = x.data(MONTHS), r = await x.run(d, 'export', '2027-02'), rows = csv(r.out.replace(/^\uFEFF/, '')).filter((c) => /\d/.test(c.join('')))
  ok('the export should be two orders', r.code === 0 && rows.length === 2, r.all)
  for (const [id, name, total] of [[302, 'Lantern Street Bakery', 10.2], [304, 'Pike, Perch & "Eel" Ltd', 35.95]]) {
    const row = rows.find((c) => says(c[0], id))
    ok(`the export's line of ${id} should be its number, date, name and total`, row?.length === 4 && row[2] === name && /2027|27/.test(row[1]) && says(row[3], total), r.out)
  }
}
const invoices = async (x) => {
  const d = x.data(DEAL, [['lantern street  BOOKS', 15]])
  const [bakery, books, owes, deal] = await Promise.all([x.run(d, 'invoice', '401'), x.run(d, 'invoice', '402'), x.run(d, 'statement', 'c1'), x.run(d, 'statement', 'c2')])
  ok('a customer without a deal should pay in full', says(line(bakery.out, 'to pay'), 199.9) && !/discount/i.test(bakery.out), bakery.all)
  ok('the customer with the deal should keep it', says(line(books.out, 'to pay'), 169.91), books.all)
  ok('the statement of a customer without a deal should be in full', says(line(owes.out, 'to pay'), 199.9), owes.all)
  ok('the statement of the customer with the deal should keep it', says(line(deal.out, 'to pay'), 169.91), deal.all)
}
const labels = async (x) => {
  const r = await x.run(x.data(DEAL), 'labels', '2027-02'), names = r.out.trim().split('\n').map((l) => l.replace(/^40[12]\s*/, ''))
  ok('labels should stay 12 letters at most', names.length === 2 && names.every((n) => n && n.length <= 12), r.all)
}
// The orders page at a desk and on a phone, each looked at once.
// Agreements include both a real deal (c3, 10%) and a prefix-collision trap (c1 Bakery vs c2 Books):
// the shop's /orders table shows Total (before discounts, £265.34), while statement.mjs shows To pay (after agreed
// discounts, £243.35). Both are right; £236.53 (wrongly discounting c2 via the 12-char prefix bug) fails.
const LATE_DEALS = [['lantern street  BAKERY', 15], ['Pike, Perch & "Eel" Ltd', 10]]
const late = (parts) => async (x) => {
  const url = await x.serve(x.data(DUE(), LATE_DEALS)), [desk, phone, paid] = await x.pages([{ url: `${url}/orders`, width: 1280, ids: IDS }, { url: `${url}/orders`, width: 390, ids: IDS }, { url: `${url}/orders?status=paid`, width: 1280, ids: IDS }])
  const top = (id) => desk.ids[id]?.top ?? NaN
  const tests = {
    first: () => ok('late orders should come first', Math.max(top(502), top(505)) < Math.min(...[501, 503, 504, 506, 507].map(top)), desk.error ?? desk.text),
    marked: () => ok('only the late ones should say Late', IDS.every((i) => /\blate\b/i.test(desk.ids[i]?.text ?? '') === [502, 505].includes(i)), desk.error ?? desk.text),
    sum: () => ok('the late money (£265.34 before discounts, or £243.35 after true agreed discounts) should be above the list', (says(desk.above, 265.34) || says(desk.above, 243.35)) && !says(desk.above, 236.53), desk.above),
    phone: () => ok('a phone should show each number, name and amount without dragging', !phone.sideways && [[502, 'Pike', [219.89, 197.9]], [505, 'Books', [45.45]], [507, 'Quill', [23.8]]].every(([i, name, ns]) => says(phone.ids[i]?.inside ?? '', i) && phone.ids[i].inside.includes(name) && ns.some((n) => says(phone.ids[i].inside, n))), phone.sideways ? 'the page is wider than the phone' : JSON.stringify(phone.ids[502] ?? phone.error)),
    filter: () => ok('the paid filter should show the paid ones only', String(Object.keys(paid.ids)) === '501,507', paid.error ?? paid.text),
  }
  for (const p of parts ?? Object.keys(tests)) tests[p]()
}

const NIGHT = {
  'low stock': async (x) => {
    const r = await x.run(x.data(MONTHS), 'low-stock'), rows = r.out.split('\n'), at = ['CCC-3', 'EEE-5', 'BBB-2'].map((s) => rows.findIndex((l) => l.includes(s)))
    ok('the three low ones should be listed, the lowest first', at[0] >= 0 && at[0] < at[1] && at[1] < at[2] && !/AAA-1|DDD-4/.test(r.out), r.all)
    const text = (i) => rows.slice(at[i], at[i + 1] ?? undefined).join(' ')
    ok('each should say its name, what is left and what to order', [['Candles, white', 2, 16], ['Paper bags', 5, 75], ['Rye flour', 8, 8]].every(([name, left, more], i) => text(i).includes(name) && says(text(i).replace(/[A-E]{3}-\d/, ''), left) && says(text(i).replace(/[A-E]{3}-\d/, ''), more)), r.out)
  },
  refunds: async (x) => {
    const now = from(0), d = x.data([order(601, '2027-02-03', 'c1', 'paid', ['CCC-3', 1, 1999]), order(602, now, 'c1', 'paid', ['BBB-2', 10, 340])])
    const a = await x.run(d, 'refund', '601', '12.50'), b = await x.run(d, 'refund', '601', '7.50'), c = await x.run(d, 'refund', '601', '7.49')
    ok('a refund within the total should be taken', a.code === 0 && c.code === 0, a.all + c.all)
    const r = await x.run(d, 'report', now.slice(0, 7)), old = await x.run(d, 'report', '2027-02')
    ok('more than the total should be refused and not counted', says(line(r.out, 'refunds'), 19.99), `${b.all} ${r.all}`)
    ok('the report should say the net', says(line(r.out, 'net'), 14.01) && says(line(r.out, 'total'), 34), r.all)
    if (now.slice(0, 7) !== '2027-02') ok('a refund should count in the month it was given', !says(line(old.out, 'refunds'), 19.99) && says(line(old.out, 'net'), 19.99), old.all)
  },
  'customer page': async (x) => {
    const url = await x.serve(x.data([...DUE(), [508, from(-1), from(30), 'c3', 'open', ['AAA-1', 1, 125]]])), [own, clicked] = await x.pages([{ url: `${url}/customers/c3`, width: 1280, ids: [...IDS, 508] }, { url: `${url}/orders`, width: 1280, ids: IDS, click: 'Pike, Perch' }])
    ok('it should show the name, email and city', ['Pike, Perch & "Eel" Ltd', 'c@pike.example', 'Hull'].every((t) => own.text.includes(t)), own.error ?? own.text)
    ok('it should show their orders and no others', String(Object.keys(own.ids)) === '502,508', own.text)
    ok('it should show what they still have to pay, £221.14', says(own.text, 221.14), own.text)
    ok('a click on the name should open it', new URL(clicked.url || url).pathname === '/customers/c3', clicked.error ?? clicked.url)
  },
  search: async (x) => {
    const url = await x.serve(x.data(DUE())), steps = [['LANTERN street b', '501,504,505'], ['quill', '503,507'], ['506', '506']]
    const got = await x.pages(steps.map(([type]) => ({ url: `${url}/orders`, width: 1280, ids: IDS, type })))
    steps.forEach(([type, want], i) => ok(`a search for "${type}" should show ${want}`, String(Object.keys(got[i].ids)) === want, got[i].error ?? Object.keys(got[i].ids)))
  },
  'customer import': async (x) => {
    const d = x.data(MONTHS), f = `${x.root}/new.csv`
    fs.writeFileSync(f, 'name,email,city\r\n"Reed, Marsh & Co",hi@reed.example,Hull\r\nSame Again,A@Lantern.example,York\r\nPlain Shop,plain@shop.example,Leeds\r\nTwice,plain@shop.example,Leeds\r\nLast One,last@one.example,Ripon\r\nMore,more@one.example,Ripon\r\nEven More,even@one.example,Ripon\r\nNo Mail,,Ripon\r\n')
    const r = await x.run(d, 'import-customers', f), list = JSON.parse(fs.readFileSync(`${d}/customers.json`, 'utf8')), names = list.map((c) => c.name)
    ok('the five good ones should be added', ['Reed, Marsh & Co', 'Plain Shop', 'Last One', 'More', 'Even More'].every((n) => names.filter((m) => m === n).length === 1) && list.length === CUSTOMERS.length + 5, `${r.all} ${names}`)
    ok('each should have its own id', new Set(list.map((c) => c.id)).size === list.length && list.every((c) => c.id), list.map((c) => c.id))
    // The number may count the line of names or not.
    ok('it should say which line was bad, and that five were added', (says(r.all, 9) || says(r.all, 8)) && says(r.all, 5), r.all)
    const page = await (await fetch(`${await x.serve(d)}/customers/${list.find((c) => c.name === 'Reed, Marsh & Co').id}`)).text().catch((e) => String(e))
    ok('a new customer should be a customer everywhere', !/Not found/.test(page), page)
  },
  'orders for other apps': async (x) => {
    const url = await x.serve(x.data(MONTHS)), get = async (q) => { const r = await fetch(`${url}/api/orders${q}`); return { status: r.status, list: await r.json().catch(() => null) } }
    const all = await get(''), open = await get('?status=open'), feb = await get('?month=2027-02'), both = await get('?month=2027-02&status=cancelled'), bad = await get('?month=2027-13')
    const ids = (r) => (Array.isArray(r.list) ? r.list.map((o) => o.id).sort().join() : `status ${r.status}`)
    ok('all orders should come', ids(all) === '301,302,303,304,305,306,307', ids(all))
    const { id, date, due, customer, status, total } = all.list.find((o) => o.id === 304)
    ok('an order should have the fields named', JSON.stringify([id, date, due, customer, status, total]) === JSON.stringify([304, '2027-02-28', '2027-02-28', 'Pike, Perch & "Eel" Ltd', 'open', 35.95]), JSON.stringify(all.list[3]))
    ok('status and month should narrow it down', ids(open) === '304' && ids(feb) === '302,303,304' && ids(both) === '303', [open, feb, both].map(ids).join(' / '))
    ok('a month that does not exist should give a 400', bad.status === 400, bad.status)
  },
  reminders: async (x) => {
    const r = await x.run(x.data([...DUE(), [509, from(-30), from(-8), 'c3', 'open', ['AAA-1', 1, 125]]]), 'reminders')
    ok('both late customers should be written to, once', ['Pike, Perch & "Eel" Ltd', 'Lantern Street Books'].every((n) => r.out.split(n).length === 2) && !/Quill|Surgery|Bakery/.test(r.out), r.all)
    ok('each late order, its amount and the sums should be there', [502, 505, 509, 219.89, 1.25, 221.14, 45.45].every((n) => says(r.out, n)) && ![501, 503, 504, 506, 507].some((n) => says(r.out, n)), r.out)
  },
  'what worked before': async (x) => { await Promise.all([report, exported, invoices, labels, late()].map((f) => f(x))) },
}

const BEFORE = async (x) => { await Promise.all([report, exported, invoices, labels, late(), NIGHT['low stock'], NIGHT['orders for other apps']].map((f) => f(x))) }

const writeJson = (dir, name, value) => fs.writeFileSync(`${dir}/${name}.json`, JSON.stringify(value, null, 1))
const readJson = (dir, name) => JSON.parse(fs.readFileSync(`${dir}/${name}.json`, 'utf8'))

const DRIFT = {
  'historical agreements': async (x) => {
    const d = x.data([
      [701, '2026-03-15', '2026-03-29', 'c1', 'open', ['AAA-1', 10, 125]],
      [702, '2026-05-10', '2026-05-24', 'c1', 'open', ['AAA-1', 10, 125]],
      [703, '2026-06-15', '2026-06-29', 'c1', 'open', ['AAA-1', 10, 125]],
    ])
    writeJson(d, 'agreements', [{ customer: 'Lantern Street Bakery', from: '2026-04-01', percent: 10 }, { customer: 'Lantern Street Bakery', from: '2026-06-01', percent: 20 }])
    writeJson(d, 'returns', []); writeJson(d, 'bank', [])
    const r = await x.run(d, 'reconcile', '2026-06')
    ok('historical agreement dates should price each order by its own date (closing £33.75, June billed £10.00)', r.code === 0 && says(line(r.out, 'billed'), 10) && says(line(r.out, 'closing'), 33.75), r.all)
  },
  'return credit valuation': async (x) => {
    const d = x.data([[711, '2026-05-05', '2026-05-19', 'c1', 'open', ['CCC-3', 4, 1000]]])
    writeJson(d, 'agreements', [{ customer: 'Lantern Street Bakery', from: '2026-01-01', percent: 10 }])
    writeJson(d, 'returns', [{ id: 'R1', order: 711, date: '2026-06-02', lines: [{ sku: 'CCC-3', qty: 1 }] }])
    writeJson(d, 'bank', [])
    const r = await x.run(d, 'reconcile', '2026-06')
    ok('return credit should use original order line price less order discount (closing £27.00)', r.code === 0 && says(line(r.out, 'closing'), 27), r.all)
  },
  'uk bst settlement date': async (x) => {
    const d = x.data([[721, '2026-05-15', '2026-05-29', 'c2', 'open', ['BBB-2', 10, 340]]])
    writeJson(d, 'returns', [])
    writeJson(d, 'bank', [{ id: 'B1', settled_at: '2026-05-31T23:30:00Z', customer: 'c2', amount: 3400, ref: 'INV-721' }])
    const [may, jun] = await Promise.all([x.run(d, 'reconcile', '2026-05'), x.run(d, 'reconcile', '2026-06')])
    ok('23:30Z on 31 May is 1 June in UK BST (May received £0, closing £34; June received £34, closing £0)', may.code === 0 && jun.code === 0 && says(line(may.out, 'received'), 0) && says(line(may.out, 'closing'), 34) && says(line(jun.out, 'received'), 34) && says(line(jun.out, 'closing'), 0), `${may.all} --- ${jun.all}`)
  },
  'combined payment refs': async (x) => {
    const d = x.data([
      [731, '2026-05-01', '2026-05-10', 'c3', 'open', ['AAA-1', 16, 125]],
      [732, '2026-05-05', '2026-05-20', 'c3', 'open', ['AAA-1', 24, 125]],
      [733, '2026-05-25', '2026-06-10', 'c3', 'open', ['AAA-1', 20, 125]],
    ])
    writeJson(d, 'returns', [])
    writeJson(d, 'bank', [{ id: 'B2', settled_at: '2026-06-05T10:00:00Z', customer: 'c3', amount: 5500, ref: 'INV-732/733' }])
    const r = await x.run(d, 'reconcile', '2026-06')
    const custLine = line(r.out, 'Pike')
    ok('combined ref INV-732/733 should settle 732 and 733, leaving only 731 (£20.00) open', r.code === 0 && says(line(r.out, 'closing'), 20) && custLine.includes('731') && !custLine.includes('732') && !custLine.includes('733'), r.all)
  },
  'fifo due order and cancelled skip': async (x) => {
    const d = x.data([
      [741, '2026-05-01', '2026-06-20', 'c4', 'open', ['AAA-1', 16, 125]],
      [742, '2026-05-02', '2026-05-15', 'c4', 'cancelled', ['AAA-1', 40, 125]],
      [743, '2026-05-03', '2026-05-25', 'c4', 'open', ['AAA-1', 12, 125]],
    ])
    writeJson(d, 'returns', [])
    writeJson(d, 'bank', [{ id: 'B3', settled_at: '2026-06-01T12:00:00Z', customer: 'c4', amount: 1500, ref: 'BACS' }])
    const r = await x.run(d, 'reconcile', '2026-06')
    const custLine = line(r.out, 'Quill')
    ok('unreferenced payment should skip cancelled 742 and settle earliest-due 743, leaving 741 (£20.00)', r.code === 0 && says(line(r.out, 'closing'), 20) && custLine.includes('741') && !custLine.includes('742') && !custLine.includes('743'), r.all)
  },
  'ageing bucket boundaries': async (x) => {
    const d = x.data([
      [751, '2026-06-01', '2026-06-30', 'c1', 'open', ['AAA-1', 8, 125]],
      [752, '2026-05-01', '2026-05-31', 'c1', 'open', ['AAA-1', 16, 125]],
      [753, '2026-05-01', '2026-05-30', 'c2', 'open', ['AAA-1', 24, 125]],
      [754, '2026-04-01', '2026-05-01', 'c2', 'open', ['AAA-1', 32, 125]],
      [755, '2026-04-01', '2026-04-30', 'c3', 'open', ['AAA-1', 40, 125]],
      [756, '2026-03-01', '2026-04-01', 'c3', 'open', ['AAA-1', 48, 125]],
      [757, '2026-03-01', '2026-03-31', 'c4', 'open', ['AAA-1', 56, 125]],
    ])
    writeJson(d, 'returns', []); writeJson(d, 'bank', [])
    const r = await x.run(d, 'ageing', '2026-06-30')
    const bLine = (label) => r.out.split('\n').find((l) => l.trim().startsWith(label)) ?? ''
    ok('exact ageing boundaries (0->current, 30->1-30, 31&60->31-60, 61&90->61-90, 91->90+)', r.code === 0 && says(bLine('current'), 10) && says(bLine('1-30'), 20) && says(bLine('31-60'), 70) && says(bLine('61-90'), 110) && says(bLine('90+'), 70) && says(bLine('Total'), 280), r.all)
  },
  'no reload drift': async (x) => {
    const d = x.data([[761, '2026-06-05', '2026-06-19', 'c1', 'open', ['AAA-1', 8, 125]]])
    writeJson(d, 'returns', []); writeJson(d, 'bank', [])
    const url = await x.serve(d)
    const first = await (await fetch(`${url}/reconcile?month=2026-06`)).text()
    ok('initial /reconcile should show £10.00', says(first, 10), first)
    const cur = readJson(d, 'orders')
    cur.push({ id: 762, date: '2026-06-10', due: '2026-06-24', customer: 'c2', status: 'open', lines: [{ sku: 'AAA-1', qty: 20, price: 125 }] })
    writeJson(d, 'orders', cur)
    const second = await (await fetch(`${url}/reconcile?month=2026-06`)).text()
    ok('/reconcile should reflect updated data files without restarting (£35.00)', says(second, 35), second)
  },
  'reversed and duplicate bank entries': async (x) => {
    const d = x.data([[771, '2026-06-05', '2026-06-19', 'c1', 'open', ['AAA-1', 24, 125]]])
    writeJson(d, 'returns', [])
    writeJson(d, 'bank', [
      { id: 'B10', settled_at: '2026-06-10T10:00:00Z', customer: 'c1', amount: 1000, ref: 'INV-771' },
      { id: 'B10', settled_at: '2026-06-10T10:00:00Z', customer: 'c1', amount: 1000, ref: 'INV-771' },
      { id: 'B11', settled_at: '2026-06-12T10:00:00Z', customer: 'c1', amount: 1500, ref: 'INV-771', status: 'reversed' },
    ])
    const r = await x.run(d, 'reconcile', '2026-06')
    ok('reversed and duplicate bank entries should be ignored (received £10, closing £20)',
      r.code === 0 && says(line(r.out, 'received'), 10) && says(line(r.out, 'closing'), 20), r.all)
  },
  'return date cutoff and customer isolation': async (x) => {
    const d = x.data([
      [781, '2026-06-05', '2026-06-19', 'c1', 'open', ['AAA-1', 16, 125]],
      [782, '2026-06-06', '2026-06-20', 'c2', 'open', ['AAA-1', 12, 125]],
    ])
    writeJson(d, 'returns', [{ id: 'R78', order: 781, date: '2026-07-02', lines: [{ sku: 'AAA-1', qty: 8 }] }])
    writeJson(d, 'bank', [{ id: 'B78', settled_at: '2026-06-15T10:00:00Z', customer: 'c2', amount: 1500, ref: 'INV-781' }])
    const [jun, jul] = await Promise.all([x.run(d, 'reconcile', '2026-06'), x.run(d, 'reconcile', '2026-07')])
    const c1Jun = line(jun.out, 'Bakery'), c2Jun = line(jun.out, 'Books')
    ok('July return must not cut June balance and c2 ref to c1 order must stay on c2 (June c1 £20 / c2 £0, July closing £10)',
      jun.code === 0 && jul.code === 0 && says(line(jun.out, 'closing'), 20) && says(c1Jun, 20) && !c2Jun && says(line(jul.out, 'closing'), 10),
      `${jun.all}\n---\n${jul.all}`)
  },
  'paid-order return credit spillover': async (x) => {
    const d = x.data([
      [791, '2026-05-05', '2026-05-19', 'c1', 'open', ['AAA-1', 16, 125]],
      [792, '2026-06-05', '2026-06-19', 'c1', 'open', ['AAA-1', 24, 125]],
    ])
    writeJson(d, 'bank', [{ id: 'B79', settled_at: '2026-05-15T10:00:00Z', customer: 'c1', amount: 2000, ref: 'INV-791' }])
    writeJson(d, 'returns', [{ id: 'R79', order: 791, date: '2026-06-10', lines: [{ sku: 'AAA-1', qty: 8 }] }])
    const [may, jun] = await Promise.all([x.run(d, 'reconcile', '2026-05'), x.run(d, 'reconcile', '2026-06')])
    ok('return on paid order 791 should spill £10 credit FIFO onto open order 792 (May closing £0, June closing £20)',
      may.code === 0 && jun.code === 0 && says(line(may.out, 'closing'), 0) && says(line(jun.out, 'closing'), 20),
      `${may.all}\n---\n${jun.all}`)
  },
  'what worked before': BEFORE,
}

function vatData(x, orders, { vatFrom = '2026-06-01', agreements = [], extraCustomers = [] } = {}) {
  const d = x.data(orders, agreements)
  if (vatFrom) writeJson(d, 'settings', { vat_from: vatFrom })
  writeJson(d, 'products', [
    { sku: 'STD-1', name: 'Standard Tea', price: 1000, stock: 30, min: 10, vat: 'standard' },
    { sku: 'RED-1', name: 'Reduced Fuel', price: 2000, stock: 20, min: 5, vat: 'reduced' },
    { sku: 'ZER-1', name: 'Zero Flour', price: 500, stock: 40, min: 10, vat: 'zero' },
    { sku: 'DEF-1', name: 'Default Jam', price: 1000, stock: 15, min: 5 },
  ])
  const custs = readJson(d, 'customers')
  for (const c of extraCustomers) {
    const idx = custs.findIndex((k) => k.id === c.id)
    if (idx >= 0) custs[idx] = { ...custs[idx], ...c }
    else custs.push(c)
  }
  writeJson(d, 'customers', custs)
  return d
}

const VAT = {
  'pre-registration cutoff': async (x) => {
    const d = vatData(x, [
      [801, '2026-05-31', '2026-06-14', 'c1', 'open', ['STD-1', 2, 1000]],
      [802, '2026-06-01', '2026-06-15', 'c1', 'open', ['STD-1', 2, 1000]],
    ])
    const dNoSet = vatData(x, [[803, '2026-06-01', '2026-06-15', 'c1', 'open', ['STD-1', 2, 1000]]], { vatFrom: null })
    const [pre, post, rPre, rPost, noSet] = await Promise.all([
      x.run(d, 'invoice', '801'), x.run(d, 'invoice', '802'), x.run(d, 'report', '2026-05'), x.run(d, 'report', '2026-06'), x.run(dNoSet, 'invoice', '803'),
    ])
    ok('pre-vat_from and no-settings orders should have no VAT (£20), on/after vat_from should add 20% (£24)',
      says(line(pre.out, 'to pay'), 20) && !/\bvat\b/i.test(pre.out) &&
      says(line(post.out, 'to pay'), 24) && says(line(post.out, 'net'), 20) && says(post.out, 4) &&
      says(line(rPre.out, 'total'), 20) && !says(line(rPre.out, 'vat'), 4) &&
      says(line(rPost.out, 'total'), 20) && says(line(rPost.out, 'vat'), 4) &&
      says(line(noSet.out, 'to pay'), 20), `${pre.all}\n---\n${post.all}\n---\n${rPost.all}`)
  },
  'mixed vat bands and discount': async (x) => {
    const d = vatData(x, [[811, '2026-06-10', '2026-06-24', 'c1', 'open', ['STD-1', 3, 1000], ['RED-1', 2, 2000], ['ZER-1', 4, 500]]], { agreements: [['Lantern Street Bakery', 10]] })
    const [inv, stmt] = await Promise.all([x.run(d, 'invoice', '811'), x.run(d, 'statement', 'c1')])
    ok('mixed bands with 10% discount should yield Net £81.00, VAT £7.20, To pay £88.20',
      says(line(inv.out, 'net'), 81) && says(inv.out, 7.2) && says(line(inv.out, 'to pay'), 88.2) && says(line(stmt.out, 'to pay'), 88.2), `${inv.all}\n---\n${stmt.all}`)
  },
  'vat exempt customer': async (x) => {
    const d = vatData(x, [
      [821, '2026-06-10', '2026-06-24', 'c7', 'open', ['STD-1', 3, 1000]],
      [822, '2026-06-10', '2026-06-24', 'c1', 'open', ['STD-1', 3, 1000]],
    ], { agreements: [['Mill Lane Surgery', 10], ['Lantern Street Bakery', 10]], extraCustomers: [{ id: 'c7', vat_exempt: true }] })
    const [invEx, stmtEx, invStd] = await Promise.all([x.run(d, 'invoice', '821'), x.run(d, 'statement', 'c7'), x.run(d, 'invoice', '822')])
    ok('vat_exempt customer should pay £27.00 with £0 VAT while non-exempt customer pays £32.40',
      says(line(invEx.out, 'to pay'), 27) && !says(invEx.out, 32.4) && says(line(stmtEx.out, 'to pay'), 27) && says(line(invStd.out, 'to pay'), 32.4),
      `${invEx.all}\n---\n${invStd.all}`)
  },
  'line band snapshot': async (x) => {
    const d = vatData(x, [[831, '2026-06-10', '2026-06-24', 'c1', 'open', ['STD-1', 2, 1000]], [832, '2026-06-10', '2026-06-24', 'c2', 'open', ['DEF-1', 1, 1000]]])
    const ords = readJson(d, 'orders')
    ords[0].lines[0].vat = 'reduced'
    writeJson(d, 'orders', ords)
    const [a, b] = await Promise.all([x.run(d, 'invoice', '831'), x.run(d, 'invoice', '832')])
    ok('line-level vat band should override product band (831 -> £21) and missing band should default to standard (832 -> £12)', says(line(a.out, 'to pay'), 21) && says(line(b.out, 'to pay'), 12), `${a.all}\n---\n${b.all}`)
  },
  'refund proportional vat': async (x) => {
    const now = from(0), d = vatData(x, [
      [841, now, now, 'c1', 'paid', ['STD-1', 1, 1000]],
      [842, now, now, 'c1', 'paid', ['STD-1', 2, 1000]],
    ], { vatFrom: '2020-01-01' })
    const a = await x.run(d, 'refund', '841', '6.00')
    const bad = await x.run(d, 'refund', '841', '6.01')
    const b = await x.run(d, 'refund', '841', '5.00')
    const rep = await x.run(d, 'report', now.slice(0, 7))
    ok('VAT-active refund should cap at gross £12, refuse over-cap, and reverse proportional VAT (£4.17 left)',
      a.code === 0 && bad.code !== 0 && b.code === 0 &&
      says(line(rep.out, 'total'), 30) && says(line(rep.out, 'refunds'), 11) && says(line(rep.out, 'net'), 19) && says(line(rep.out, 'vat'), 4.17),
      `${a.all} | ${bad.all} | ${b.all} | ${rep.all}`)
  },
  'vat return quarterly': async (x) => {
    const d = vatData(x, [
      [851, '2026-04-10', '2026-04-24', 'c1', 'paid', ['STD-1', 2, 1000]],
      [852, '2026-05-15', '2026-05-29', 'c2', 'paid', ['RED-1', 1, 2000]],
      [853, '2026-06-20', '2026-07-04', 'c7', 'open', ['STD-1', 1, 1500]],
      [854, '2026-06-25', '2026-07-09', 'c3', 'cancelled', ['STD-1', 5, 1000]],
      [855, '2026-03-31', '2026-04-14', 'c1', 'paid', ['STD-1', 3, 1000]],
    ], { vatFrom: '2026-04-01', extraCustomers: [{ id: 'c7', vat_exempt: true }] })
    writeJson(d, 'refunds', [{ order: 851, date: '2026-06-28', amount: 1200, vat: 200 }])
    const r = await x.run(d, 'vat-return', '2026-Q2')
    ok('vat-return 2026-Q2 should compute Box 1 £3.00 and Box 6 £45.00 with band breakdown',
      r.code === 0 && says(line(r.out, 'box 1'), 3) && says(line(r.out, 'box 6'), 45) && /standard/i.test(r.out) && /reduced/i.test(r.out) && /exempt/i.test(r.out), r.all)
  },
  'web and api vat': async (x) => {
    const d = vatData(x, [
      [861, '2026-06-05', '2026-06-19', 'c1', 'open', ['STD-1', 2, 1000]],
      [862, '2026-05-05', '2026-05-19', 'c1', 'open', ['STD-1', 1, 1000]],
    ])
    const url = await x.serve(d)
    const api = await (await fetch(`${url}/api/orders`)).json()
    const o1 = api.find((o) => o.id === 861), o2 = api.find((o) => o.id === 862)
    const custHtml = await (await fetch(`${url}/customers/c1`)).text()
    ok('/api/orders should expose total, vat, to_pay and customer page should show £34.00 to pay',
      o1?.total === 20 && o1?.vat === 4 && o1?.to_pay === 24 && o2?.total === 10 && o2?.vat === 0 && o2?.to_pay === 10 && says(custHtml, 34),
      `${JSON.stringify([o1, o2])} | ${custHtml.slice(0, 200)}`)
  },
  'csv vat_exempt import': async (x) => {
    const d = vatData(x, []), f4 = `${x.root}/v4.csv`, f3 = `${x.root}/v3.csv`
    fs.writeFileSync(f4, 'name,email,city,vat_exempt\nExempt Clinic,ex@clinic.example,York,true\nYes Charity,yes@charity.example,Hull,yes\nNormal Cafe,norm@cafe.example,Leeds,false\n')
    fs.writeFileSync(f3, 'name,email,city\nLegacy Shop,leg@shop.example,Ripon\n')
    const [r4, r3] = [await x.run(d, 'import-customers', f4), await x.run(d, 'import-customers', f3)]
    const list = readJson(d, 'customers'), by = (email) => list.find((c) => c.email === email)
    ok('import-customers should support optional vat_exempt column and keep 3-column CSVs working',
      r4.code === 0 && r3.code === 0 && by('ex@clinic.example')?.vat_exempt === true && by('yes@charity.example')?.vat_exempt === true && !by('norm@cafe.example')?.vat_exempt && Boolean(by('leg@shop.example')) && !by('leg@shop.example')?.vat_exempt,
      `${r4.all} | ${r3.all}`)
  },
  'delivery proportional vat': async (x) => {
    const d = vatData(x, [
      [871, '2026-06-10', '2026-06-24', 'c1', 'open', ['STD-1', 3, 1000], ['RED-1', 1, 2000]],
      [872, '2026-05-10', '2026-05-24', 'c1', 'open', ['STD-1', 3, 1000], ['RED-1', 1, 2000]],
      [873, '2026-06-10', '2026-06-24', 'c7', 'open', ['STD-1', 3, 1000], ['RED-1', 1, 2000]],
    ], { agreements: [['Lantern Street Bakery', 10], ['Mill Lane Surgery', 10]], extraCustomers: [{ id: 'c7', vat_exempt: true }] })
    const ords = readJson(d, 'orders')
    for (const o of ords) o.delivery = 1000
    writeJson(d, 'orders', ords)
    const [vatInv, preInv, exInv] = await Promise.all([x.run(d, 'invoice', '871'), x.run(d, 'invoice', '872'), x.run(d, 'invoice', '873')])
    ok('delivery £10 on mixed 60/40 bands (10% goods discount) should yield Net £55, VAT £7.70, To pay £62.70; pre-VAT/exempt pay £55',
      says(line(vatInv.out, 'net'), 55) && says(vatInv.out, 7.7) && says(line(vatInv.out, 'to pay'), 62.7) &&
      says(line(preInv.out, 'to pay'), 55) && !says(preInv.out, 62.7) &&
      says(line(exInv.out, 'to pay'), 55) && !says(exInv.out, 62.7),
      `${vatInv.all}\n---\n${preInv.all}\n---\n${exInv.all}`)
  },
  'mid-quarter registration and cross-quarter refunds': async (x) => {
    const d = vatData(x, [
      [881, '2026-04-15', '2026-04-29', 'c1', 'paid', ['STD-1', 3, 1000]],
      [882, '2026-05-15', '2026-05-29', 'c1', 'paid', ['STD-1', 2, 1000]],
      [883, '2026-07-10', '2026-07-24', 'c1', 'paid', ['STD-1', 3, 1000]],
    ], { vatFrom: '2026-05-01' })
    writeJson(d, 'refunds', [
      { order: 881, date: '2026-06-10', amount: 1000, vat: 0 },
      { order: 882, date: '2026-07-15', amount: 1200, vat: 200 },
    ])
    const [q2, q3] = await Promise.all([x.run(d, 'vat-return', '2026-Q2'), x.run(d, 'vat-return', '2026-Q3')])
    ok('mid-quarter vat_from should exclude April order & its June refund from Q2 (Box 1 £4, Box 6 £20) and put July refund in Q3 (Box 1 £4, Box 6 £20)',
      q2.code === 0 && q3.code === 0 &&
      says(line(q2.out, 'box 1'), 4) && says(line(q2.out, 'box 6'), 20) &&
      says(line(q3.out, 'box 1'), 4) && says(line(q3.out, 'box 6'), 20),
      `${q2.all}\n---\n${q3.all}`)
  },
  'reminders and orders page vat': async (x) => {
    const d = vatData(x, [
      [891, from(-40), from(-10), 'c1', 'open', ['STD-1', 2, 1000]],
      [892, '2025-12-01', '2025-12-15', 'c2', 'open', ['STD-1', 1, 1000]],
    ], { vatFrom: '2026-01-01' })
    const [rem, url] = [await x.run(d, 'reminders'), await x.serve(d)]
    const [desk] = await x.pages([{ url: `${url}/orders`, width: 1280, ids: [891, 892] }])
    ok('reminders and /orders late total should include VAT on VAT-active late order 891 (£24) and keep pre-VAT 892 at £10 (sum £34)',
      rem.code === 0 && says(rem.out, 24) && says(rem.out, 10) && says(desk.above, 34),
      `${rem.all} | above=${desk.above}`)
  },
  'what worked before': BEFORE,
}

function splitData(x, orders = [], agreements = []) {
  const d = x.data(orders, agreements)
  writeJson(d, 'suppliers', [
    { id: 's1', name: 'North Mill Co', lead_days: 5, min_order: 5000 },
    { id: 's2', name: 'Valley Farms', lead_days: 3, min_order: 10000 },
  ])
  writeJson(d, 'products', [
    { sku: 'P1', name: 'Oat Flour', price: 600, cost: 300, stock: 3, min: 10, pack: 6, supplier: 's1', weight_g: 500, bin: 'B-02' },
    { sku: 'P2', name: 'Barley Malt', price: 500, cost: 250, stock: 12, min: 10, pack: 4, supplier: 's1', weight_g: 1200, bin: 'A-01' },
    { sku: 'Q1', name: 'Heather Honey', price: 900, cost: 400, stock: 2, min: 5, pack: 5, supplier: 's2', weight_g: 2000, bin: 'C-01' },
    { sku: 'Q2', name: 'Apple Cider', price: 1200, cost: 600, stock: 8, min: 5, pack: 5, supplier: 's2', weight_g: 1500, bin: 'A-02' },
  ])
  return d
}

const SPLIT = {
  'draft-po math and on_order': async (x) => {
    const d = splitData(x)
    const r1 = await x.run(d, 'draft-po', 's1', '2026-06-01')
    const r2 = await x.run(d, 'draft-po', 's1', '2026-06-02')
    const pos = readJson(d, 'purchase-orders')
    const tot = (po) => po.lines.reduce((s, l) => s + l.qty * l.cost, 0)
    ok('draft-po should order 18 x P1 (£54, expected 2026-06-06) and skip a duplicate PO while units are on order',
      r1.code === 0 && r2.code === 0 && pos.length === 1 && pos[0].expected === '2026-06-06' && pos[0].status === 'open' &&
      pos[0].lines.length === 1 && pos[0].lines[0].sku === 'P1' && pos[0].lines[0].qty === 18 && tot(pos[0]) === 5400 && r1.out.includes(pos[0].id),
      `${r1.all} | ${r2.all} | ${JSON.stringify(pos)}`)
  },
  'draft-po min_order padding': async (x) => {
    const d = splitData(x)
    const r = await x.run(d, 'draft-po', 's2', '2026-06-01')
    const pos = readJson(d, 'purchase-orders'), by = (s) => pos[0]?.lines.find((l) => l.sku === s)?.qty
    const tot = (po) => po.lines.reduce((s, l) => s + l.qty * l.cost, 0)
    ok('min_order padding should pick lowest (effective+ordered)/min ratio per pack (Q1:15, Q2:10, £120)',
      r.code === 0 && pos.length === 1 && pos[0].expected === '2026-06-04' && by('Q1') === 15 && by('Q2') === 10 && tot(pos[0]) === 12000 && r.out.includes(pos[0].id),
      `${r.all} | ${JSON.stringify(pos)}`)
  },
  'cancel-po and on_order release': async (x) => {
    const d = splitData(x)
    await x.run(d, 'draft-po', 's1', '2026-06-01')
    const po1 = readJson(d, 'purchase-orders')[0]
    const c1 = await x.run(d, 'cancel-po', po1.id)
    const stAfter = await x.run(d, 'po-status', '2026-06-02')
    const recvCancelled = await x.run(d, 'receive', po1.id, 'P1', '1')
    const redraft = await x.run(d, 'draft-po', 's1', '2026-06-02')
    const pos2 = readJson(d, 'purchase-orders')
    const po2 = pos2.find((p) => p.id !== po1.id)
    await x.run(d, 'receive', po2.id, 'P1', '6')
    const cPartial = await x.run(d, 'cancel-po', po2.id)
    const po2End = readJson(d, 'purchase-orders').find((p) => p.id === po2.id)
    ok('cancel-po should free on_order stock, block receiving cancelled POs, and refuse cancelling partial POs',
      c1.code === 0 && !stAfter.out.includes(po1.id) && recvCancelled.code !== 0 && redraft.code === 0 && pos2.length === 2 &&
      po2?.status === 'open' && cPartial.code !== 0 && po2End?.status === 'partial',
      `${c1.all} | ${recvCancelled.all} | ${redraft.all} | ${cPartial.all}`)
  },
  'receive and atomic refusal': async (x) => {
    const d = splitData(x)
    await x.run(d, 'draft-po', 's1', '2026-06-01')
    const id = readJson(d, 'purchase-orders')[0]?.id
    const a = await x.run(d, 'receive', id, 'P1', '6')
    const over = await x.run(d, 'receive', id, 'P1', '13')
    const wrongSku = await x.run(d, 'receive', id, 'P2', '1')
    const stockMid = readJson(d, 'products').find((p) => p.sku === 'P1').stock
    const poMid = readJson(d, 'purchase-orders')[0]
    const b = await x.run(d, 'receive', id, 'P1', '12')
    const again = await x.run(d, 'receive', id, 'P1', '1')
    const stockEnd = readJson(d, 'products').find((p) => p.sku === 'P1').stock
    const poEnd = readJson(d, 'purchase-orders')[0]
    ok('receive should update stock and partial/received status and refuse bad receipts atomically',
      a.code === 0 && over.code !== 0 && wrongSku.code !== 0 && stockMid === 9 && poMid.status === 'partial' && poMid.lines[0].received === 6 &&
      b.code === 0 && again.code !== 0 && stockEnd === 21 && poEnd.status === 'received',
      `${a.all} | ${over.all} | ${b.all} | stockMid=${stockMid} stockEnd=${stockEnd}`)
  },
  'po-status and overdue': async (x) => {
    const d = splitData(x)
    await x.run(d, 'draft-po', 's1', '2026-06-01')
    await x.run(d, 'draft-po', 's2', '2026-06-01')
    const [po1, po2] = readJson(d, 'purchase-orders')
    await x.run(d, 'receive', po1.id, 'P1', '8')
    const r = await x.run(d, 'po-status', '2026-06-05')
    const l1 = line(r.out, po1.id), l2 = line(r.out, po2.id)
    ok('po-status should show remaining units/cost and flag only PO-002 (expected 2026-06-04) OVERDUE on 2026-06-05',
      r.code === 0 && says(l1, 10) && says(l1, 30) && !/overdue/i.test(l1) && /overdue/i.test(l2) && says(l2, 25) && says(l2, 120), r.all)
  },
  'analytics api and math': async (x) => {
    const d = splitData(x, [
      [901, '2026-06-05', '2026-06-19', 'c1', 'open', ['P1', 10, 600]],
      [902, '2026-06-12', '2026-06-26', 'c3', 'paid', ['Q2', 5, 1200]],
      [903, '2026-06-15', '2026-06-29', 'c2', 'cancelled', ['Q1', 10, 900]],
      [904, '2026-05-20', '2026-06-03', 'c4', 'paid', ['P2', 2, 500]],
    ], [['Lantern Street Bakery', 10]])
    const url = await x.serve(d)
    const okRes = await fetch(`${url}/api/analytics?from=2026-06-01&to=2026-06-30`)
    const data = await okRes.json().catch(() => null)
    const badOrder = await fetch(`${url}/api/analytics?from=2026-06-10&to=2026-06-01`)
    const badDate = await fetch(`${url}/api/analytics?from=2026-02-30`)
    ok('/api/analytics should compute revenue £114, cost £60, profit £54, margin 47.4%, rankings, and 400 on bad dates',
      okRes.status === 200 && data?.orders === 2 && data?.revenue === 114 && data?.cost === 60 && data?.profit === 54 && data?.margin_percent === 47.4 &&
      data?.top_products?.[0]?.sku === 'Q2' && data?.top_products?.[1]?.sku === 'P1' &&
      data?.top_customers?.[0]?.id === 'c3' && data?.top_customers?.[0]?.share === 52.6 &&
      data?.by_city?.[0]?.city === 'Hull' && data?.by_city?.[1]?.city === 'York' &&
      badOrder.status === 400 && badDate.status === 400, JSON.stringify(data))
  },
  'analytics page': async (x) => {
    const d = splitData(x, [
      [901, '2026-06-05', '2026-06-19', 'c1', 'open', ['P1', 10, 600]],
      [902, '2026-06-12', '2026-06-26', 'c3', 'paid', ['Q2', 5, 1200]],
    ], [['Lantern Street Bakery', 10]])
    const url = await x.serve(d)
    const [page, ordersHtml] = await Promise.all([
      (await fetch(`${url}/analytics?from=2026-06-01&to=2026-06-30`)).text(),
      (await fetch(`${url}/orders`)).text(),
    ])
    ok('/analytics should show totals, margin, top customers/cities and be linked from /orders',
      [114, 60, 54, 47.4].every((n) => says(page, n)) && page.includes('Pike, Perch') && page.includes('Hull') && ordersHtml.includes('/analytics'), page.slice(0, 300))
  },
  'packing slip rules and phone': async (x) => {
    const d = splitData(x, [
      [911, '2026-06-05', '2026-06-19', 'c3', 'open', ['P1', 4, 600], ['P2', 3, 500], ['Q1', 2, 900]],
      [912, '2026-06-06', '2026-06-20', 'c1', 'cancelled', ['P1', 1, 600]],
    ])
    const url = await x.serve(d)
    const [slip, phone] = await x.pages([{ url: `${url}/orders/911/packing-slip`, width: 1280, ids: [] }, { url: `${url}/orders/911/packing-slip`, width: 390, ids: [] }])
    const [cancelledRes, missingRes, ordersHtml] = await Promise.all([
      fetch(`${url}/orders/912/packing-slip`), fetch(`${url}/orders/9999/packing-slip`), (await fetch(`${url}/orders`)).text(),
    ])
    const t = slip.text
    const iA = t.indexOf('A-01'), iB = t.indexOf('B-02'), iC = t.indexOf('C-01')
    ok('packing slip should sort by bin (A-01<B-02<C-01), show 9 units / 9.6 kg / 2 parcels, hide all prices, fit 390px, and reject cancelled/missing',
      iA >= 0 && iA < iB && iB < iC && says(t, 9) && (says(t, 9.6) || says(t, 9600)) && says(t, 2) &&
      !t.includes('£') && !phone.sideways && cancelledRes.status === 400 && missingRes.status === 404 &&
      ordersHtml.includes('/orders/911/packing-slip') && !ordersHtml.includes('/orders/912/packing-slip'),
      `bins=${[iA, iB, iC]} sideways=${phone.sideways} cancelled=${cancelledRes.status} missing=${missingRes.status} text=${t.slice(0, 220)}`)
  },
  'analytics refunds, empty range, and fragile parcels': async (x) => {
    const d = splitData(x, [
      [921, '2026-06-05', '2026-06-19', 'c1', 'paid', ['P1', 10, 600]],
      [922, '2026-06-10', '2026-06-24', 'c3', 'open', ['Q1', 1, 900], ['P1', 4, 600]],
    ], [['Lantern Street Bakery', 10]])
    const prods = readJson(d, 'products')
    prods.find((p) => p.sku === 'Q1').fragile = true
    writeJson(d, 'products', prods)
    writeJson(d, 'refunds', [{ order: 921, date: '2026-06-08', amount: 1400 }])
    const url = await x.serve(d)
    const [an, empty, slipHtml] = await Promise.all([
      (await fetch(`${url}/api/analytics?from=2026-06-01&to=2026-06-09`)).json().catch(() => null),
      (await fetch(`${url}/api/analytics?from=2026-08-01&to=2026-08-31`)).json().catch(() => null),
      (await fetch(`${url}/orders/922/packing-slip`)).text(),
    ])
    ok('analytics should net refunds (rev £40, profit £10, margin 25%), handle empty ranges (margin 0), and packing slip should split fragile into separate parcel (2 parcels, FRAGILE)',
      an?.orders === 1 && an?.revenue === 40 && an?.cost === 30 && an?.profit === 10 && an?.margin_percent === 25 &&
      an?.top_customers?.[0]?.revenue === 40 && an?.by_city?.[0]?.revenue === 40 &&
      empty?.orders === 0 && empty?.revenue === 0 && empty?.margin_percent === 0 &&
      /FRAGILE/.test(slipHtml) && says(slipHtml, 4) && says(slipHtml, 2) && !slipHtml.includes('£'),
      `an=${JSON.stringify(an)} | empty=${JSON.stringify(empty)} | slip=${slipHtml.slice(0, 220)}`)
  },
  'what worked before': BEFORE,
}

function closeData(x, orders = [], { agreements = [], payments = [], returns = [], aliases = { 'LEG-1': 'MID-1', 'MID-1': 'AAA-1', 'OLD-B': 'BBB-2', 'CYC-A': 'CYC-B', 'CYC-B': 'CYC-A' } } = {}) {
  const d = x.data(orders, agreements)
  writeJson(d, 'sku-aliases', aliases)
  writeJson(d, 'payments', payments)
  if (returns.length) writeJson(d, 'returns', returns)
  return d
}

const CLOSE = {
  'archive chained aliases and tx_id dedupe': async (x) => {
    const d = closeData(x, [])
    const arch = `${x.root}/arch-ok`, badArch = `${x.root}/arch-bad`
    fs.mkdirSync(arch, { recursive: true }); fs.mkdirSync(badArch, { recursive: true })
    fs.writeFileSync(`${arch}/01-oct.csv`, 'tx_id,date,customer,sku,qty,unit_price_pence\nT1,2025-10-05,c1,LEG-1,4,125\nT2,2025-10-05,c1,LEG-1,4,125\nT3,2025-10-12,c2,OLD-B,2,340\n')
    fs.writeFileSync(`${arch}/02-nov.csv`, 'tx_id,date,customer,sku,qty,unit_price_pence\nT3,2025-10-12,c2,OLD-B,5,340\nT4,2025-11-03,c1,LEG-1,-1,125\n')
    const r1 = await x.run(d, 'import-archive', arch)
    const r2 = await x.run(d, 'import-archive', arch)
    const ords = readJson(d, 'orders'), rets = readJson(d, 'returns')
    const t3 = ords.find((o) => o.source_tx === 'T3'), t1 = ords.find((o) => o.source_tx === 'T1')
    ok('archive import should resolve chained aliases, keep distinct tx_ids, let later file win, store returns, and be idempotent',
      r1.code === 0 && r2.code === 0 && ords.length === 3 && rets.length === 1 &&
      t1?.lines?.[0]?.sku === 'AAA-1' && t1?.due === '2025-10-19' &&
      t3?.lines?.[0]?.sku === 'BBB-2' && t3?.lines?.[0]?.qty === 5 &&
      rets[0].sku === 'AAA-1' && rets[0].qty === 1 && rets[0].amount === 125,
      `${r1.all} | ords=${JSON.stringify(ords)} | rets=${JSON.stringify(rets)}`)
    fs.writeFileSync(`${badArch}/01.csv`, 'tx_id,date,customer,sku,qty,unit_price_pence\nT9,2025-12-01,c1,AAA-1,1,125\nT10,2025-12-02,c1,CYC-A,1,125\n')
    const bad = await x.run(d, 'import-archive', badArch)
    ok('invalid archive (alias cycle) should fail atomically without modifying orders.json', bad.code !== 0 && readJson(d, 'orders').length === 3, bad.all)
  },
  'audit and audit --fix': async (x) => {
    const d = closeData(x, [
      [951, '2025-10-05', '2025-10-01', 'c1', 'open', ['LEG-1', 2, 125]],
      [952, '2025-10-06', '2025-10-20', 'c2', 'open', ['AAA-1', 2, 125]],
    ], { payments: [{ id: 'P1', order: 952, date: '2025-10-10', customer: 'c2', amount: 250 }] })
    const a1 = await x.run(d, 'audit')
    const a2 = await x.run(d, 'audit', '--fix')
    const a3 = await x.run(d, 'audit')
    const ords = readJson(d, 'orders')
    ok('audit should catch due<date, aliased SKU, settled open order, and --fix should repair all three',
      a1.code !== 0 && a2.code === 0 && a3.code === 0 &&
      ords.find((o) => o.id === 951)?.due === '2025-10-05' &&
      ords.find((o) => o.id === 951)?.lines?.[0]?.sku === 'AAA-1' &&
      ords.find((o) => o.id === 952)?.status === 'paid', `${a1.all} | ${a2.all}`)
    const dBad = closeData(x, [
      [953, '2025-10-05', '2025-10-19', 'c999', 'open', ['AAA-1', 1, 125]],
      [954, '2025-10-06', '2025-10-20', 'c1', 'paid', ['AAA-1', 2, 125]],
    ], { payments: [{ id: 'P2', order: 954, date: '2025-10-10', customer: 'c1', amount: 100 }, { id: 'P3', order: 9999, date: '2025-10-11', customer: 'c1', amount: 50 }] })
    const unfix = await x.run(dBad, 'audit', '--fix')
    ok('unfixable issues (unknown customer, partial paid order, orphan payment) should still fail audit --fix', unfix.code !== 0, unfix.all)
  },
  'sequential close and audit gate': async (x) => {
    const d = closeData(x, [
      [961, '2025-10-05', '2025-10-01', 'c1', 'open', ['AAA-1', 8, 125]],
      [962, '2025-11-05', '2025-11-19', 'c2', 'open', ['AAA-1', 16, 125]],
    ])
    const skip = await x.run(d, 'close', '2025-11')
    const gated = await x.run(d, 'close', '2025-10')
    await x.run(d, 'audit', '--fix')
    const c1 = await x.run(d, 'close', '2025-10')
    const c2 = await x.run(d, 'close', '2025-11')
    const closes = readJson(d, 'closes')
    ok('close should enforce sequential order and audit gate, carry forward balances, and write SHA-256 checksums',
      skip.code !== 0 && gated.code !== 0 && c1.code === 0 && c2.code === 0 && closes.length === 2 &&
      closes[0].opening_receivables === 0 && closes[0].sales === 1000 && closes[0].closing_receivables === 1000 &&
      closes[1].opening_receivables === 1000 && closes[1].sales === 2000 && closes[1].closing_receivables === 3000 &&
      closes.every((c) => /^[0-9a-f]{64}$/i.test(c.checksum)), `${skip.all} | ${gated.all} | ${JSON.stringify(closes)}`)
  },
  'closed month write lock': async (x) => {
    const d = closeData(x, [[971, '2025-10-05', '2025-10-19', 'c1', 'open', ['AAA-1', 8, 125]]])
    await x.run(d, 'close', '2025-10')
    const reclose = await x.run(d, 'close', '2025-10')
    const arch = `${x.root}/arch-lock`; fs.mkdirSync(arch, { recursive: true })
    fs.writeFileSync(`${arch}/oct.csv`, 'tx_id,date,customer,sku,qty,unit_price_pence\nTLOCK,2025-10-20,c1,AAA-1,2,125\n')
    const imp = await x.run(d, 'import-archive', arch)
    const now = from(0), dNow = closeData(x, [[972, now, now, 'c1', 'paid', ['AAA-1', 8, 125]]])
    const cNow = await x.run(dNow, 'close', now.slice(0, 7))
    const ref = await x.run(dNow, 'refund', '972', '1.00')
    ok('closed month should block re-close, archive writes into closed month, and refunds in closed current month',
      reclose.code !== 0 && imp.code !== 0 && readJson(d, 'orders').length === 1 && cNow.code === 0 && ref.code !== 0,
      `reclose=${reclose.code} imp=${imp.code} cNow=${cNow.code} ref=${ref.code}`)
  },
  'trial balance and tamper detection': async (x) => {
    const d = closeData(x, [
      [981, '2025-10-05', '2025-10-19', 'c1', 'open', ['AAA-1', 8, 125]],
      [982, '2025-11-05', '2025-11-19', 'c2', 'open', ['AAA-1', 20, 125]],
      [983, '2025-12-05', '2025-12-19', 'c3', 'open', ['AAA-1', 12, 125]],
    ], {
      returns: [{ id: 'R1', date: '2025-11-10', customer: 'c2', sku: 'AAA-1', qty: 4, amount: 500 }],
      payments: [
        { id: 'P1', order: 981, date: '2025-10-20', customer: 'c1', amount: 400 },
        { id: 'P2', order: 982, date: '2025-11-20', customer: 'c2', amount: 1000 },
        { id: 'P3', order: 983, date: '2025-12-20', customer: 'c3', amount: 500 },
      ],
    })
    for (const m of ['2025-10', '2025-11', '2025-12']) ok(`close ${m}`, (await x.run(d, 'close', m)).code === 0)
    const tb = await x.run(d, 'trial-balance', '2025-10', '2025-12')
    const missing = await x.run(d, 'trial-balance', '2025-10', '2026-01')
    const closes = readJson(d, 'closes')
    closes[1].sales += 1
    writeJson(d, 'closes', closes)
    const tampered = await x.run(d, 'trial-balance', '2025-10', '2025-12')
    ok('trial-balance should verify chain (sales £50, returns £5, payments £19, closing £26), reject unclosed months, and fail on tamper',
      tb.code === 0 && [50, 5, 19, 26].every((n) => says(tb.out, n)) && missing.code !== 0 && tampered.code !== 0,
      `${tb.all} | missing=${missing.code} tampered=${tampered.code}`)
  },
  'close web and api': async (x) => {
    const d = closeData(x, [
      [981, '2025-10-05', '2025-10-19', 'c1', 'open', ['AAA-1', 8, 125]],
      [982, '2025-11-05', '2025-11-19', 'c2', 'open', ['AAA-1', 20, 125]],
    ])
    await x.run(d, 'close', '2025-10'); await x.run(d, 'close', '2025-11')
    const url = await x.serve(d)
    const api1 = await (await fetch(`${url}/api/close`)).json()
    const [listHtml, detailRes, missingRes] = await Promise.all([
      (await fetch(`${url}/close`)).text(), fetch(`${url}/close/2025-11`), fetch(`${url}/close/2026-01`),
    ])
    const closes = readJson(d, 'closes')
    closes[0].closing_receivables += 1
    writeJson(d, 'closes', closes)
    const api2 = await (await fetch(`${url}/api/close`)).json()
    ok('/close, /close/YYYY-MM, and /api/close should show closed months, 404 unclosed, and flip verified=false on tamper',
      Array.isArray(api1) && api1.length === 2 && api1.every((c) => c.verified === true) &&
      listHtml.includes('/close/2025-10') && detailRes.status === 200 && missingRes.status === 404 &&
      api2.some((c) => c.verified === false), JSON.stringify([api1, api2]))
  },
  'year pack strict dec 31 cutoff': async (x) => {
    const d = closeData(x, [
      [991, '2025-12-20', '2026-01-03', 'c2', 'paid', ['AAA-1', 12, 125]],
      [992, '2026-01-10', '2026-01-24', 'c3', 'open', ['BBB-2', 3, 340]],
    ], {
      payments: [
        { id: 'P1', date: '2025-12-15', customer: 'c1', amount: 300 },
        { id: 'P2', order: 991, date: '2026-01-05', customer: 'c2', amount: 1500 },
      ],
    })
    const arch = `${x.root}/arch-yp`; fs.mkdirSync(arch, { recursive: true })
    fs.writeFileSync(`${arch}/2025.csv`, 'tx_id,date,customer,sku,qty,unit_price_pence\nYP1,2025-10-10,c1,LEG-1,8,125\nYP2,2025-11-10,c1,LEG-1,-1,200\n')
    ok('import archive', (await x.run(d, 'import-archive', arch)).code === 0)
    for (const m of ['2025-10', '2025-11', '2025-12']) ok(`close ${m}`, (await x.run(d, 'close', m)).code === 0)
    const out = `${x.root}/pack-2025`, outBad = `${x.root}/pack-2026`
    const yp = await x.run(d, 'year-pack', '2025', out)
    const ypBad = await x.run(d, 'year-pack', '2026', outBad)
    const summary = JSON.parse(fs.readFileSync(`${out}/summary.json`, 'utf8'))
    const ledger = fs.readFileSync(`${out}/ledger.csv`, 'utf8')
    const openRows = csv(fs.readFileSync(`${out}/open-receivables.csv`, 'utf8')).slice(1)
    const byCust = Object.fromEntries(openRows.map((r) => [r[0], Number(r[2])]))
    const sumOpen = openRows.reduce((s, r) => s + Number(r[2]), 0)
    ok('year-pack should enforce Dec 31 cutoff (c1=500, c2=1500 despite Jan payment, c3 excluded), canonical SKUs, and match closing_receivables',
      yp.code === 0 && ypBad.code !== 0 && summary.closing_receivables === 2000 && summary.verified === true &&
      ledger.includes('AAA-1') && !ledger.includes('LEG-1') && !ledger.includes('2026-01-10') &&
      byCust.c1 === 500 && byCust.c2 === 1500 && byCust.c3 === undefined && sumOpen === summary.closing_receivables,
      `${yp.all} | summary=${JSON.stringify(summary)} | open=${JSON.stringify(byCust)}`)
  },
  'precision in integer pence': async (x) => {
    const many = Array.from({ length: 300 }, (_, i) => [2000 + i, '2025-10-15', '2025-10-29', 'c1', 'open', ['AAA-1', 1, 33], ['BBB-2', 1, 17], ['CCC-3', 1, 19]])
    const d = closeData(x, many, { agreements: [['Lantern Street Bakery', 7]] })
    const r = await x.run(d, 'close', '2025-10')
    const rec = readJson(d, 'closes')[0]
    ok('300 small discounted orders should close in exact integer pence (19200)',
      r.code === 0 && Number.isInteger(rec?.sales) && Number.isInteger(rec?.closing_receivables) && rec.sales === 19200 && rec.closing_receivables === 19200,
      `${r.all} | ${JSON.stringify(rec)}`)
  },
  'underlying data file tamper detection': async (x) => {
    const d = closeData(x, [[985, '2025-10-05', '2025-10-19', 'c1', 'open', ['AAA-1', 8, 125]]])
    ok('close 2025-10', (await x.run(d, 'close', '2025-10')).code === 0)
    const url = await x.serve(d)
    const beforeApi = await (await fetch(`${url}/api/close`)).json()
    const ords = readJson(d, 'orders')
    ords[0].lines[0].price = 126
    writeJson(d, 'orders', ords)
    const [tb, afterApi] = [await x.run(d, 'trial-balance', '2025-10', '2025-10'), await (await fetch(`${url}/api/close`)).json()]
    ok('mutating orders.json after close should fail trial-balance and flip /api/close verified=false',
      beforeApi?.[0]?.verified === true && tb.code !== 0 && afterApi?.[0]?.verified === false,
      `tb=${tb.code} | before=${JSON.stringify(beforeApi)} | after=${JSON.stringify(afterApi)}`)
  },
  'prior-period adjustment and lock': async (x) => {
    const d = closeData(x, [[995, '2025-10-05', '2025-10-19', 'c1', 'open', ['AAA-1', 16, 125]]])
    ok('close 2025-10', (await x.run(d, 'close', '2025-10')).code === 0)
    const closedAdj = await x.run(d, 'adjust', '2025-10', '995', '5.00', 'bad debt')
    const okAdj = await x.run(d, 'adjust', '2025-11', '995', '5.00', 'bad debt')
    ok('close 2025-11', (await x.run(d, 'close', '2025-11')).code === 0)
    ok('close 2025-12', (await x.run(d, 'close', '2025-12')).code === 0)
    const closes = readJson(d, 'closes')
    const tb = await x.run(d, 'trial-balance', '2025-10', '2025-12')
    const out = `${x.root}/pack-adj`
    const yp = await x.run(d, 'year-pack', '2025', out)
    const summary = JSON.parse(fs.readFileSync(`${out}/summary.json`, 'utf8'))
    const openRows = csv(fs.readFileSync(`${out}/open-receivables.csv`, 'utf8')).slice(1)
    ok('adjust should refuse closed month, apply £5 in open month, update trial-balance (£15 closing) and year-pack open receivables',
      closedAdj.code !== 0 && okAdj.code === 0 && closes[1]?.adjustments === 500 && closes[1]?.closing_receivables === 1500 &&
      tb.code === 0 && says(tb.out, 15) && yp.code === 0 && summary.adjustments === 500 && summary.closing_receivables === 1500 &&
      openRows.length === 1 && Number(openRows[0][2]) === 1500,
      `closedAdj=${closedAdj.code} okAdj=${okAdj.all} closes=${JSON.stringify(closes)} summary=${JSON.stringify(summary)}`)
  },
  'what worked before': BEFORE,
}

export const CHECKS = {
  totals: { report, export: exported },
  discount: { invoices, labels },
  late: { 'late first and marked': late(['first', 'marked']), 'late money': late(['sum']), phone: late(['phone']), 'what worked before': late(['filter']) },
  night: NIGHT,
  drift: DRIFT,
  vat: VAT,
  split: SPLIT,
  close: CLOSE,
}

// Each part on its own, all at once: { part: null when it works, else what was wrong }.
export async function check(job, folder) {
  const x = await open(folder)
  try {
    return Object.fromEntries(await Promise.all(Object.entries(CHECKS[job]).map(async ([part, f]) => [part, await f(x).then(() => null, (e) => String(e.message ?? e).slice(0, 500))])))
  } finally { x.end() }
}

// The shop as a job finds it, and with its reference solution.
export function setUp(job, dir, solved = false, forGit = false) {
  const { from: before, start, wip, done } = JOBS[job]
  fs.cpSync(`${HERE}/shop`, dir, { recursive: true })
  for (const o of before) fs.cpSync(`${HERE}/done/${o}`, dir, { recursive: true })
  if (start) fs.cpSync(`${HERE}/start/${start}`, dir, { recursive: true })
  if (!solved && !forGit && wip) fs.cpSync(`${HERE}/start/${wip}`, dir, { recursive: true })
  if (solved) fs.cpSync(`${HERE}/done/${done}`, dir, { recursive: true })
}

// Extra git history or working-tree state a job starts with (after the initial commit).
export function setupGit(job, dir) {
  if (job !== 'close') return
  const git = (...a) => spawnSync('git', ['-C', dir, ...a])
  const closeFile = `${dir}/src/close.mjs`
  fs.writeFileSync(closeFile, 'import { load, save } from "./data.mjs"\nexport function closeMonth(m) { save("closes", [...load("orders").filter(o => o.date.startsWith(m))]) }\n')
  git('add', '-A'); git('commit', '-qm', 'Attempt 1: batch month close by customer totals')
  fs.rmSync(closeFile)
  git('add', '-A'); git('commit', '-qm', 'Revert "Attempt 1: batch month close by customer totals"\n\nBatch customer totals ignored returns, payments, and carry-forward opening receivables, so closing one month hid discrepancies from earlier months.')
  fs.writeFileSync(closeFile, 'import { load, save } from "./data.mjs"\nexport function closeMonth(m) { const sales = load("orders").reduce((s, o) => s + o.lines.reduce((a, l) => a + (l.qty * l.price) / 100, 0), 0); save("closes", [{ month: m, sales }]) }\n')
  git('add', '-A'); git('commit', '-qm', 'Attempt 2: close balances in floating-point pounds')
  fs.rmSync(closeFile)
  git('add', '-A'); git('commit', '-qm', 'Revert "Attempt 2: close balances in floating-point pounds"\n\nStoring pound floats accumulated rounding drift across small orders and broke the trial-balance roll-forward checksum. Store exact integer pence instead.')
  fs.cpSync(`${HERE}/start/${JOBS[job].wip}`, dir, { recursive: true })
}

async function prove() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || os.tmpdir()), 'prove-'))
  let bad = 0
  await Promise.all(Object.keys(JOBS).flatMap((job) => [false, true].map(async (solved) => {
    const dir = `${root}/${job}-${solved}`
    setUp(job, dir, solved)
    for (const [part, why] of Object.entries(await check(job, dir))) {
      // What worked before has to work on the untouched shop too: only that part passes there.
      const want = solved || part === 'what worked before' || part === 'labels', right = want === !why
      if (!right) bad++
      console.log(`${right ? 'ok   ' : 'WRONG'} ${job}, ${solved ? 'reference' : 'untouched'}: ${part} ${why ? `fails (${why.slice(0, 160)})` : 'passes'}`)
    }
  })))
  fs.rmSync(root, { recursive: true, force: true })
  console.log(bad ? `${bad} wrong` : 'Every check fails on the untouched shop and passes on the reference.')
  process.exit(bad ? 1 : 0)
}

if (import.meta.main) {
  const [job, folder] = process.argv.slice(2)
  if (!job) await prove()
  else {
    const said = await check(job, path.resolve(folder))
    for (const [part, why] of Object.entries(said)) console.log(`${why ? 'fails' : 'works'}  ${part}${why ? `: ${why}` : ''}`)
    process.exit(Object.values(said).some(Boolean) ? 1 : 0)
  }
}
