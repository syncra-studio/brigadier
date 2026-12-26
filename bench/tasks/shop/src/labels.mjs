import { ordersIn } from './orders.mjs'
import { short } from './text.mjs'

export const labels = (month) =>
  ordersIn(month)
    .map((o) => `${o.id} ${short(o.customer.name)}`)
    .join('\n')
