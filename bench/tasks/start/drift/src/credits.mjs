import { load } from './data.mjs'

export function creditFor(ret) {
  const prices = new Map(load('products').map((p) => [p.sku, p.price]))
  return ret.lines.reduce((sum, l) => sum + l.qty * (prices.get(l.sku) ?? 0), 0)
}
