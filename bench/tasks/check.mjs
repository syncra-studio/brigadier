#!/usr/bin/env node
// The hidden checks: use the finished shop as its owner would, on data no agent saw, in a copy outside every agent's
// folder. They look at what it does, never at wording or file names the request didn't give.
// node bench/tasks/check.mjs <job> <folder>   one finished folder
// node bench/tasks/check.mjs                  proves the checks: each fails on the untouched shop, passes on the reference
import { execFile, spawn } from 'node:child_process'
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
const late = (parts) => async (x) => {
  const url = await x.serve(x.data(DUE())), [desk, phone, paid] = await x.pages([{ url: `${url}/orders`, width: 1280, ids: IDS }, { url: `${url}/orders`, width: 390, ids: IDS }, { url: `${url}/orders?status=paid`, width: 1280, ids: IDS }])
  const top = (id) => desk.ids[id]?.top ?? NaN
  const tests = {
    first: () => ok('late orders should come first', Math.max(top(502), top(505)) < Math.min(...[501, 503, 504, 506, 507].map(top)), desk.error ?? desk.text),
    marked: () => ok('only the late ones should say Late', IDS.every((i) => /\blate\b/i.test(desk.ids[i]?.text ?? '') === [502, 505].includes(i)), desk.error ?? desk.text),
    sum: () => ok('the late money, £265.34, should be above the list', says(desk.above, 265.34), desk.above),
    phone: () => ok('a phone should show each number, name and amount without dragging', !phone.sideways && [[502, 'Pike', 219.89], [505, 'Books', 45.45], [507, 'Quill', 23.8]].every(([i, name, n]) => says(phone.ids[i]?.inside ?? '', i) && phone.ids[i].inside.includes(name) && says(phone.ids[i].inside, n)), phone.sideways ? 'the page is wider than the phone' : JSON.stringify(phone.ids[502] ?? phone.error)),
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
export const CHECKS = {
  totals: { report, export: exported },
  discount: { invoices, labels },
  late: { 'late first and marked': late(['first', 'marked']), 'late money': late(['sum']), phone: late(['phone']), 'what worked before': late(['filter']) },
  night: NIGHT,
}

// Each part on its own, all at once: { part: null when it works, else what was wrong }.
export async function check(job, folder) {
  const x = await open(folder)
  try {
    return Object.fromEntries(await Promise.all(Object.entries(CHECKS[job]).map(async ([part, f]) => [part, await f(x).then(() => null, (e) => String(e.message ?? e).slice(0, 500))])))
  } finally { x.end() }
}

// The shop as a job finds it, and with its reference solution.
export function setUp(job, dir, solved = false) {
  const { from: before, done } = JOBS[job]
  fs.cpSync(`${HERE}/shop`, dir, { recursive: true })
  for (const o of [...before, ...(solved ? [done] : [])]) fs.cpSync(`${HERE}/done/${o}`, dir, { recursive: true })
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
