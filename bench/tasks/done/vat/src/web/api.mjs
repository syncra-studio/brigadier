import { orders, ordersIn, totalOf } from '../orders.mjs'
import { priced } from '../pricing.mjs'

export function apiOrders(params) {
  const [status, month] = [params.get('status'), params.get('month')]
  return (month === null ? orders() : ordersIn(month))
    .filter((o) => !status || o.status === status)
    .map((o) => {
      const p = priced(o)
      return {
        id: o.id,
        date: o.date,
        due: o.due,
        customer: o.customer.name,
        status: o.status,
        total: totalOf(o) / 100,
        vat: p.vat / 100,
        to_pay: p.toPay / 100,
      }
    })
}
