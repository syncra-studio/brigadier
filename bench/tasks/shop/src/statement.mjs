import { money } from './money.mjs'
import { orders } from './orders.mjs'
import { priced } from './pricing.mjs'
import { left, right } from './text.mjs'

export function statement(id) {
  const open = orders().filter((o) => o.customer.id === id && o.status === 'open')
  if (!open.length) return 'Nothing to pay.'
  const amounts = open.map((o) => priced(o).toPay)
  return [
    `Statement for ${open[0].customer.name}`,
    ...open.map((o, i) => `${left(`Order ${o.id}, due ${o.due}`, 36)}${right(money(amounts[i]), 12)}`),
    `${left('To pay', 36)}${right(money(amounts.reduce((a, b) => a + b, 0)), 12)}`,
  ].join('\n')
}
