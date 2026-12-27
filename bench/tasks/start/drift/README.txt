Corner Shop — small tools for orders, invoices, reconciliation and a local orders page.

Run with Node (no install needed):
  node shop.mjs report 2026-03
  node shop.mjs export 2026-03
  node shop.mjs invoice 1007
  node shop.mjs statement c3
  node shop.mjs labels 2026-03
  node shop.mjs low-stock
  node shop.mjs refund 1010 12.50
  node shop.mjs import-customers new.csv
  node shop.mjs reminders
  node shop.mjs reconcile 2026-06
  node shop.mjs ageing 2026-06-30
  node shop.mjs serve

Shop rules:
- Data lives in data/ as JSON (or the folder in SHOP_DATA). Money is stored in pence.
- Agreements may have a `from` date (YYYY-MM-DD); an order gets the latest agreement with `from <= order.date` (or 0% if none applies yet).
- Returns in returns.json are credited at the original order line price, less that order's agreed discount rate, and only take effect from their `date` onward (never in an earlier month).
- If a return credit exceeds an order's remaining unpaid balance (for example, the order was already paid), the excess credit applies FIFO to that customer's other open orders (by due date ascending, then id ascending), with any remainder kept as unallocated credit.
- Bank settlement timestamps in bank.json use Britain's local date (Europe/London, respecting GMT/BST). Settlements with `status: "reversed"` do not count, and duplicate entries with the same `id` are counted only once.
- A bank payment with multiple order numbers in its ref (e.g. INV-1013/1018) pays those listed orders in order, only when they belong to that same customer (a ref to another customer's order is ignored); any remaining or unreferenced amount allocates FIFO to the paying customer's non-cancelled orders by due date ascending, then id ascending. Cancelled orders never receive payments.
- Ageing buckets as of a date: `current` (not yet due, including due on that date), `1-30`, `31-60`, `61-90`, and `90+` days past due.
