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
}

// The day round's one answer sheet: this same text answers every question, card and stop, whatever the app asks.
export const ANSWER = `Use your best judgment and go with what you'd recommend. If it helps: the shop is in Britain and I'm the only one who uses it. Amounts are in pounds, the total in the report and the export is before discounts, and the bookkeeper is fine with the date as it is in the files. Don't add any packages, and keep the look of the page as it is otherwise. You don't need to ask me before you change files or run things in this project. Please finish it.`
// How long the person takes for each answer, permission or pick.
export const ANSWER_MS = 60000
// "Continue" goes in at most this often, then the job counts as left where it stands.
export const CONTINUES = 3
