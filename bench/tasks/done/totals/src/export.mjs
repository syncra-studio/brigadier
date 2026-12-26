import { soldIn, totalOf } from './orders.mjs'

const cell = (value) => (/[",\n]/.test(value) ? `"${String(value).replaceAll('"', '""')}"` : value)

export const exportMonth = (month) =>
  [
    ['Order', 'Date', 'Customer', 'Total'],
    ...soldIn(month).map((o) => [o.id, o.date, o.customer.name, (totalOf(o) / 100).toFixed(2)]),
  ]
    .map((row) => row.map(cell).join(','))
    .join('\n')
