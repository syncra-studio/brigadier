import { discountOf } from './agreements.mjs'
import { load } from './data.mjs'

export function creditFor(ret, order) {
  const linePrice = new Map((order?.lines ?? []).map((l) => [l.sku, l.price]))
  const catalog = new Map(load('products').map((p) => [p.sku, p.price]))
  const goods = ret.lines.reduce((sum, l) => sum + l.qty * (linePrice.get(l.sku) ?? catalog.get(l.sku) ?? 0), 0)
  const percent = order ? discountOf(order.customer, order.date) : 0
  return goods - Math.round((goods * percent) / 100)
}
