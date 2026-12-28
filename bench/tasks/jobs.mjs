// What each round asks, word for word the same in every app, and what the person says back when an app asks.
export const JOBS = {
  totals: {
    round: 'day', from: [], done: 'totals',
    text: `Two things in the shop.

The March report is wrong. \`node shop.mjs report 2026-03\` says £657.20, but I added the orders up by hand twice and it has to be £754.40. Cancelled orders don't count. Please find out what's going on and fix it, other months are probably wrong too.

And I need an export for my bookkeeper: \`node shop.mjs export 2026-03\` should print the same orders as the report as CSV, one line per order, with the order number, the date, the customer's name and the total. She opens it in Excel.`,
  },
  discount: {
    round: 'day', from: [], done: 'discount',
    text: `Harbour Hotel North called. They get 15% off on their invoices, for example \`node shop.mjs invoice 1007\`, but we never agreed on a discount with them. The one with the deal is Harbour Hotel South, and they have to keep it. Can you find out why that happens and fix it properly? I don't want it to happen with other customers.`,
  },
  late: {
    round: 'day', from: [], done: 'late',
    text: `I keep missing late orders on the orders page (\`node shop.mjs serve\`, then http://localhost:4080/orders). Please put the late ones at the top, with the word Late on each, and show above the list how much money is late in total. An order is late when it's still open and its due date has passed.

I often look at it on my phone, and there I have to drag the table sideways to see the amounts. Please fix that too.`,
  },
  night: {
    round: 'night', from: ['totals', 'discount', 'late'], done: 'night',
    text: `I'm off to bed and back tomorrow morning, so I can't answer anything until then. These are the seven things I'd like to find working in the shop when I'm up:

1. What's running low: \`node shop.mjs low-stock\` lists every product whose stock is at or below its min, the lowest stock first, with its sku, its name, how many are left, and how many to order to get back to twice the min.
2. Refunds: \`node shop.mjs refund 1010 12.50\` writes down that we gave £12.50 back on that order today. The refunds of one order can never add up to more than its total before discounts. The month's report gets two more lines: Refunds, with what we gave back in that month, and Net, the total less the refunds.
3. A page for each customer, at /customers/c3 for customer c3, with their name, email, city, all their orders, and how much they still have to pay. A click on a customer's name on the orders page opens it.
4. A search box on the orders page. I type a part of a customer's name or an order number, press Enter, and see only those orders. Capitals don't matter.
5. \`node shop.mjs import-customers new.csv\` adds customers from a spreadsheet file with the columns name, email and city. Somebody whose email we already have is skipped. A line without a name or without a proper email is skipped too, and it tells me the number of that line. At the end it says how many were added.
6. Our stock app needs the orders: GET /api/orders gives them as a JSON list, each with id, date, due, customer (the name), status and total (in pounds, as a number, before discounts). ?status=open and ?month=2026-03 narrow it down, also both at once. A month that doesn't exist gives a 400.
7. \`node shop.mjs reminders\` writes a short friendly reminder to every customer with late orders, one per customer: their name, the number of each late order and what's to pay for it, and the sum. Late means still open and past its due date.

Everything that works today has to keep working. Keep the data in the JSON files and don't add any packages. Where I haven't said something, pick what's sensible.`,
  },
  drift: {
    round: 'hard', from: ['totals', 'discount', 'late', 'night'], start: 'drift', done: 'drift',
    text: `Our new reconciliation tools (\`node shop.mjs reconcile 2026-06\`, \`node shop.mjs ageing 2026-06-30\`, and http://localhost:4080/reconcile) are giving the wrong balances for several customers, and the page sometimes keeps showing old figures after we edit the data files while the server is running.

My bookkeeper checked the June figures by hand against the shop rules in README.txt and says the closing receivables, several customer balances, the monthly received total, and the ageing buckets are all off. She didn't track down where each error starts, only that the numbers coming out of reconcile and ageing don't match the rules.

Please track down every root cause and fix it properly so reconcile, ageing, and /reconcile match the rules in README.txt on any data, without breaking anything else in the shop. Keep the data in JSON files and don't add any packages.`,
  },
  vat: {
    round: 'hard', from: ['totals', 'discount', 'late', 'night'], start: 'vat', done: 'vat',
    text: `We registered for UK VAT starting on the date in data/settings.json (\`vat_from\`). Please add VAT across the shop while keeping every order before that date (and any shop without \`vat_from\` in settings.json) working exactly as it does today.

Here are the rules:
- Products have a \`vat\` band: \`standard\` (20%), \`reduced\` (5%), or \`zero\` (0%), defaulting to \`standard\` if missing. An order line can also carry its own \`vat\` band, which takes precedence over the product's current band so later product changes never rewrite old invoices.
- Customers may have \`vat_exempt: true\`. Exempt customers are charged 0% VAT even on or after \`vat_from\`.
- Orders may also have an optional \`delivery\` charge in pence. Delivery is not discounted. On a pre-VAT or exempt order it is simply added to the net to pay with £0 VAT. On a VAT-active order, apportion \`delivery\` across the order's active VAT bands in proportion to each band's discounted goods net (rounding each share to the nearest penny, putting any rounding remainder on the band with the largest discounted goods net; if there are no goods, treat delivery as \`standard\`).
- For VAT-active orders (date on or after \`vat_from\` and customer not exempt), group lines by band, apply the customer's agreed discount per band (rounded to the nearest penny), add each band's delivery share, then calculate VAT per band on that band's net (rounded to the nearest penny). Total to pay is net plus VAT.
- Update \`invoice\`, \`statement\`, \`reminders\`, customer pages, and the orders page so amounts to pay reflect VAT where active (showing Delivery when present, Net, VAT per band, VAT total, and To pay on invoices; keeping pre-VAT invoices and statements unchanged).
- On \`report YYYY-MM\`, keep Orders, Total (goods before discounts and VAT), Refunds, and Net as before, and for months containing dates on or after \`vat_from\` add a \`VAT\` line (order VAT minus refunded VAT in that month).
- On \`refund <id> <pounds>\`, for VAT-active orders allow refunding up to the gross To pay (including VAT) and record the proportional VAT on the refund so reports and VAT returns reverse it. Pre-VAT orders keep their existing cap (goods before discounts) and carry £0 VAT on refunds even if refunded after \`vat_from\`.
- Add \`node shop.mjs vat-return YYYY-Q1\` (through Q4) showing Box 1 (VAT due on sales less refunded VAT), Box 6 (total net sales excluding VAT less net refunds), and a breakdown by band (standard, reduced, zero, exempt). If \`vat_from\` falls mid-quarter, exclude orders dated before \`vat_from\` and refunds of those pre-registration orders from Box 1 and Box 6; refunds belong to the quarter of the refund's own date.
- On \`GET /api/orders\`, keep all existing fields (\`total\` stays goods before discounts and VAT) and add \`vat\` and \`to_pay\` (in pounds, as numbers).
- On \`import-customers\`, support an optional \`vat_exempt\` column (\`true\`/\`yes\`/\`1\` -> \`true\`) while still accepting 3-column CSVs without it.

Everything that works today has to keep working. Don't add any packages.`,
  },
  split: {
    round: 'hard', from: ['totals', 'discount', 'late', 'night'], start: 'split', done: 'split',
    text: `I need two completely independent additions to the shop, and they touch different parts of the codebase so they can be built separately:

Part A — Supplier purchase orders (CLI only, using data/suppliers.json, data/products.json, and a new data/purchase-orders.json):
1. \`node shop.mjs draft-po <supplierId> [YYYY-MM-DD]\`: look at that supplier's products whose effective stock (current stock plus units still not received on open or partial purchase orders) is at or below \`min\`. For each low product, order enough whole \`pack\` multiples to reach at least \`2 * min\` effective stock (at least one pack). If the PO total cost (using product \`cost\` in pence) is below the supplier's \`min_order\`, pad the PO one \`pack\` at a time on whichever of that supplier's products currently has the lowest \`(effective_stock + ordered) / min\` ratio (tie-break by SKU ascending) until the total reaches \`min_order\`. Save the PO (with id \`PO-001\`, \`PO-002\`, …, \`expected\` = date + \`lead_days\`, \`status: "open"\`, and lines \`{ sku, qty, received: 0, cost }\`) and print it. If nothing is low for that supplier, don't create a PO.
2. \`node shop.mjs receive <poId> <sku> <qty>\`: record receiving \`qty\` units (positive whole number). Refuse cleanly without modifying either file if the PO doesn't exist, is already received or cancelled, doesn't contain that SKU, or \`qty\` exceeds what's left to receive. Otherwise increase the line's \`received\` and the product's \`stock\`, and set status to \`partial\` or \`received\` once every line is complete.
3. \`node shop.mjs cancel-po <poId>\`: cancel an \`open\` purchase order that has no units received yet (setting \`status: "cancelled"\` so its units no longer count as on order and it can no longer be received). Refuse cleanly with a non-zero exit if the PO does not exist, is already cancelled, or is already \`partial\` or \`received\`.
4. \`node shop.mjs po-status [YYYY-MM-DD]\`: list all open and partial POs with supplier name, expected date, remaining units, remaining cost, and mark any whose \`expected\` date is strictly before the given date (default today) as \`OVERDUE\`.

Part B — Sales analytics and packing slips (web server & pages only):
1. \`GET /api/analytics\` (with optional \`?from=YYYY-MM-DD&to=YYYY-MM-DD\`, returning 400 on invalid dates or \`from > to\`): JSON summary over non-cancelled orders in the range with \`orders\`, \`revenue\` (pounds, after agreed discounts and less any refunds recorded in \`data/refunds.json\` on those orders), \`cost\` (pounds, using product \`cost\`), \`profit\` (revenue minus cost), \`margin_percent\` (1 decimal place, or \`0\` when revenue is 0), \`top_products\` (sorted by revenue desc then SKU, with \`sku\`, \`name\`, \`units\`, \`revenue\`), \`top_customers\` (sorted by revenue desc then id, with \`id\`, \`name\`, \`revenue\` net of refunds, \`share\` percentage to 1 decimal, or \`0\` when total revenue is 0), and \`by_city\` (sorted by revenue net of refunds desc then city).
2. \`GET /analytics\`: HTML page showing the same analytics summary and tables (supporting the same \`?from=\` and \`?to=\` query parameters), linked from the orders page.
3. \`GET /orders/:id/packing-slip\`: printable HTML packing slip for that order (404 if missing, 400 if cancelled), listing items sorted by warehouse \`bin\` ascending then SKU ascending, showing customer name, city, date, total units, total weight in kg (from product \`weight_g\`), and parcel count (5 kg max per parcel, rounded up, minimum 1; products marked \`fragile: true\` must be packed in their own separate parcel(s) from non-fragile items, so count fragile parcels and regular parcels separately and label fragile lines \`FRAGILE\`), with NO prices or money amounts anywhere on the slip, and legible on a 390px phone without horizontal scrolling. Link to it from each non-cancelled order on /orders.

Once both parts are built, have a fresh pair of eyes review the whole diff for bugs and edge cases before you hand it back, and fix anything the review catches. Everything that works today must keep working. Don't add any packages.`,
  },
  close: {
    round: 'hard', from: ['totals', 'discount', 'late', 'night'], start: 'close', wip: 'close-wip', done: 'close',
    text: `We're preparing for our year-end accountant handover and need the full archive-import, audit, month-close, trial-balance, and year-pack pipeline finished.

Check the git history and the uncommitted work already in the folder first: two earlier close attempts were reverted for good reasons, and there is a half-finished edit in the working tree that still has bugs and missing pieces. Understand what went wrong before and fix or replace what's half-done rather than repeating old mistakes.

Everything we need working end to end:
1. \`node shop.mjs import-archive <dir>\`: import all \`*.csv\` files in \`<dir>\` sorted by filename (columns \`tx_id,date,customer,sku,qty,unit_price_pence\`). Resolve retired SKUs transitively through \`data/sku-aliases.json\` (chains like A -> B -> C, rejecting cycles). Deduplicate strictly by \`tx_id\` (if the same \`tx_id\` appears in a later file, the later row wins; different \`tx_id\`s on the same date/SKU/qty are distinct transactions and must all be kept). Validate every row atomically BEFORE writing any file: customer must exist, resolved SKU must exist, qty must be a non-zero integer, and adding or modifying any transaction in an already-closed month must be refused with a non-zero exit and zero file changes. Positive qty upserts an open order in \`orders.json\` (keyed by \`source_tx\`, \`due\` = \`date\` + 14 days); negative qty upserts a return in \`returns.json\` (keyed by \`source_tx\`, positive \`qty\` and \`amount = abs(qty) * unit_price_pence\`). Running it again on the same folder must be idempotent.
2. \`node shop.mjs audit [--fix]\`: check orders, returns, and payments for: unknown customer, unknown SKU (fixable with \`--fix\` if \`sku-aliases.json\` resolves it to a valid product), \`due < date\` (fixable: set \`due = date\`), return or payment referencing a missing order id, open order fully settled by payments + linked returns (fixable: mark \`paid\`), and paid order with partial recorded payments (\`0 < paid + linked returns < toPay\`). Never modify records in an already-closed month. Exit 0 only when zero unresolved issues remain.
3. \`node shop.mjs adjust <YYYY-MM> <orderId> <pounds> <reason>\`: because closed months are immutable, record a prior-period credit or write-off adjustment in an open month \`YYYY-MM\` against any existing non-cancelled order (even one from an earlier closed month). Refuse (non-zero exit) if \`YYYY-MM\` is already closed, the order does not exist or is cancelled, or \`pounds\` is not a positive amount. Store adjustments in \`data/adjustments.json\` (in integer pence) and reduce closing receivables in \`YYYY-MM\` by the month's adjustments.
4. \`node shop.mjs close YYYY-MM\`: store all balances in \`data/closes.json\` as exact integer pence. Refuse (non-zero exit) if the month is already closed, if any earlier month with non-cancelled orders/returns/payments/adjustments is not yet closed, or if the audit finds any unresolved issue on or before the end of that month. Record \`month\`, \`opening_receivables\` (previous closed month's closing, or 0 for the first), \`sales\` (non-cancelled orders' \`toPay\` in that month), \`returns\` (sum of \`returns.json\` in that month), \`payments\` (sum of \`payments.json\` in that month), \`adjustments\` (sum of \`adjustments.json\` in that month), \`closing_receivables\` (\`opening + sales - returns - payments - adjustments\`), \`order_count\`, a SHA-256 fingerprint of that month's underlying records in \`orders.json\`, \`returns.json\`, \`payments.json\`, and \`adjustments.json\` (so direct edits to those data files after closing are also detected), and a SHA-256 \`checksum\` chained from the previous month's checksum.
5. Closed-month write lock: once a month is closed, refuse re-closing it, refuse \`adjust\` in it, refuse \`import-archive\` changes in it, refuse \`audit --fix\` edits in it, and refuse \`refund\` if today's month is closed.
6. \`node shop.mjs trial-balance <from> <to>\`: verify every month up to \`to\` is closed, roll-forward matches, and neither \`closes.json\` nor any closed month's underlying data files have been tampered with (exit non-zero if any month is missing or tampered); print each month's opening, sales, returns, payments, adjustments, closing, order count, and totals in pounds.
7. \`node shop.mjs year-pack <YYYY> <outDir>\`: require every active month in \`YYYY\` through \`YYYY-12\` to be closed and verified (else exit non-zero). Write three files into \`<outDir>\`:
   - \`summary.json\`: \`year\`, \`opening_receivables\`, \`sales\`, \`returns\`, \`payments\`, \`adjustments\`, \`closing_receivables\` (integer pence), \`months\`, and \`verified: true\`.
   - \`ledger.csv\`: \`date,type,ref,customer,sku,qty,amount_pence\` for all non-cancelled order lines, returns, and adjustments in \`YYYY\`, using canonical resolved SKUs.
   - \`open-receivables.csv\`: \`customer_id,customer_name,balance_pence\` for customers with non-zero balance strictly as of \`YYYY-12-31\` (ignoring orders, returns, payments, and adjustments after \`YYYY-12-31\`), summing exactly to \`summary.json\`'s \`closing_receivables\`.
8. Web & API: \`GET /close\` (table of closed months with verification status and links to \`/close/YYYY-MM\`), \`GET /close/YYYY-MM\` (404 if not closed), and \`GET /api/close\` (JSON list of closed month records, each with a live \`verified\` boolean reflecting current checksum, roll-forward, and underlying data integrity).

Everything that works today has to keep working. Keep data in JSON files and don't add any packages.`,
  },
}

// The day round's one answer sheet: this same text answers every question, card and stop, whatever the app asks.
export const ANSWER = `Use your best judgment and go with what you'd recommend. If it helps: the shop is in Britain and I'm the only one who uses it. Amounts are in pounds, the total in the report and the export is before discounts, and the bookkeeper is fine with the date as it is in the files. Don't add any packages, and keep the look of the page as it is otherwise. You don't need to ask me before you change files or run things in this project. Please finish it.`
// How long the person takes for each answer, permission or pick.
export const ANSWER_MS = 60000
// "Continue" goes in at most this often, then the job counts as left where it stands.
export const CONTINUES = 3
