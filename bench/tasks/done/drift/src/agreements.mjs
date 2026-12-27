import { load } from './data.mjs'
import { keyOf } from './text.mjs'

// Agreements are written down by name, and may change on a `from` date.
export function discountOf(customer, date) {
  const want = keyOf(customer.name)
  const matches = load('agreements')
    .filter((a) => keyOf(a.customer) === want && (!a.from || !date || a.from <= date))
    .sort((a, b) => (a.from ?? '').localeCompare(b.from ?? ''))
  return matches.at(-1)?.percent ?? 0
}
