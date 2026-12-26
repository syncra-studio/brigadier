import { orders, ordersIn, totalOf } from '../orders.mjs'

export function apiOrders(params) {
  const [status, month] = [params.get('status'), params.get('month')]
  return (month === null ? orders() : ordersIn(month))
    .filter((o) => !status || o.status === status)
    .map((o) => ({ id: o.id, date: o.date, due: o.due, customer: o.customer.name, status: o.status, total: totalOf(o) / 100 }))
}
