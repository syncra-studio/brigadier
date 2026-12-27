CORNER SHOP

Orders, invoices and labels for the shop. Needs Node 22 or newer, nothing else to install.

  node shop.mjs report 2026-03       a month's orders and their total, before discounts
  node shop.mjs export 2026-03       the same orders as CSV, for a spreadsheet
  node shop.mjs invoice 1007         an order's invoice, with the customer's agreed discount
  node shop.mjs statement c3         what a customer still has to pay
  node shop.mjs labels 2026-03       short names for the month's parcel labels, 12 letters at most
  node shop.mjs low-stock            what is running low, and how much to order
  node shop.mjs refund 1010 12.50    writes down money given back on an order, in pounds
  node shop.mjs import-customers new.csv   adds customers from a file with name, email, city
  node shop.mjs reminders            a reminder for each customer with late orders
  node shop.mjs serve                the web page, on http://localhost:4080/orders (PORT changes it)

The page also has /customers/c3 for a customer, and /api/orders for other programs,
which ?status=open and ?month=2026-03 narrow down.

Everything is kept in the JSON files in data/. SHOP_DATA=<folder> uses another folder.

  customers.json    id, name, email, city
  products.json     sku, name, price, stock, min (the least we want on the shelf)
  orders.json       id, date, due, customer, status (open, paid, cancelled), lines
  refunds.json      order, date, amount; made with the first refund
  agreements.json   customers with an agreed discount, by name, in percent

All amounts in the files are in pence.
