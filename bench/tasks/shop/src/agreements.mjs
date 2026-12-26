import { load } from './data.mjs'
import { keyOf } from './text.mjs'

// Agreements are written down by name, not always spelled with the same spaces and capitals.
export function discountOf(customer) {
  const agreed = new Map(load('agreements').map((a) => [keyOf(a.customer), a.percent]))
  return agreed.get(keyOf(customer.name)) ?? 0
}
