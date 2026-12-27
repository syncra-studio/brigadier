import { load } from './data.mjs'
import { left, right } from './text.mjs'

export function lowStock() {
  const low = load('products')
    .filter((p) => p.stock <= p.min)
    .sort((a, b) => a.stock - b.stock)
  if (!low.length) return 'Nothing is running low.'
  return low
    .map((p) => `${left(p.sku, 10)}${left(p.name, 32)}${right(p.stock, 4)} left, order ${2 * p.min - p.stock}`)
    .join('\n')
}
