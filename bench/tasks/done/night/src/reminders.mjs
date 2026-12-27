import { isLate } from './late.mjs'
import { money } from './money.mjs'
import { orders } from './orders.mjs'
import { priced } from './pricing.mjs'

export function reminders() {
  const late = Map.groupBy(orders().filter(isLate), (o) => o.customer.id)
  if (!late.size) return 'Nobody is late.'
  return [...late.values()]
    .map((list) => {
      const amounts = list.map((o) => priced(o).toPay)
      return [
        `Dear ${list[0].customer.name},`,
        'This may have slipped through, so here is a friendly reminder:',
        ...list.map((o, i) => `  Order ${o.id}, due ${o.due}: ${money(amounts[i])}`),
        `In all: ${money(amounts.reduce((a, b) => a + b, 0))}. Thank you!`,
      ].join('\n')
    })
    .join('\n\n')
}
