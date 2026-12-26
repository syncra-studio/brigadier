import { load } from './data.mjs'
import { money } from './money.mjs'
import { orderBy } from './orders.mjs'
import { priced } from './pricing.mjs'
import { left, right } from './text.mjs'

export function invoice(id) {
  const order = orderBy(id)
  const names = new Map(load('products').map((p) => [p.sku, p.name]))
  const { goods, percent, discount, toPay } = priced(order)
  const row = (what, amount) => `${left(what, 36)}${right(money(amount), 12)}`
  return [
    `Invoice ${order.id}`,
    `${order.customer.name}, ${order.customer.city}`,
    `Date ${order.date}, due ${order.due}`,
    '',
    ...order.lines.map((l) => row(`${l.qty} x ${names.get(l.sku) ?? l.sku}`, l.qty * l.price)),
    '',
    row('Goods', goods),
    ...(discount ? [row(`Agreed discount ${percent}%`, -discount)] : []),
    row('To pay', toPay),
  ].join('\n')
}
