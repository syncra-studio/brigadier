import { discountOf } from './agreements.mjs'
import { load } from './data.mjs'
import { totalOf } from './orders.mjs'
import { bandRate, isVatDate, lineBand } from './vat.mjs'

export function priced(order) {
  const goods = totalOf(order)
  const delivery = order.delivery ?? 0
  const percent = discountOf(order.customer)
  const vatDate = isVatDate(order.date)
  const exempt = Boolean(order.customer?.vat_exempt)

  if (!vatDate || exempt) {
    const discount = Math.round((goods * percent) / 100)
    const net = goods - discount + delivery
    return { goods, delivery, percent, discount, net, vat: 0, toPay: net, vatActive: false, exempt: vatDate && exempt, bands: {} }
  }

  const productsBySku = new Map(load('products').map((p) => [p.sku, p]))
  const bandGoods = { standard: 0, reduced: 0, zero: 0 }
  for (const l of order.lines) bandGoods[lineBand(l, productsBySku)] += l.qty * l.price

  const activeBands = ['standard', 'reduced', 'zero'].filter((b) => bandGoods[b] > 0)
  const preDeliv = {}
  let totalGoodsNet = 0
  for (const band of activeBands) {
    const g = bandGoods[band]
    const d = Math.round((g * percent) / 100)
    const n = g - d
    preDeliv[band] = { goods: g, discount: d, net: n }
    totalGoodsNet += n
  }

  if (delivery > 0) {
    if (totalGoodsNet > 0) {
      let assigned = 0
      const shares = {}
      for (const band of activeBands) {
        const share = Math.round((delivery * preDeliv[band].net) / totalGoodsNet)
        shares[band] = share
        assigned += share
      }
      const rem = delivery - assigned
      if (rem !== 0) {
        const top = [...activeBands].sort((a, b) => preDeliv[b].net - preDeliv[a].net)[0]
        shares[top] += rem
      }
      for (const band of activeBands) preDeliv[band].net += shares[band]
    } else {
      activeBands.push('standard')
      preDeliv.standard = { goods: 0, discount: 0, net: delivery }
    }
  }

  const bands = {}
  let discount = 0
  let net = 0
  let vat = 0
  for (const band of activeBands) {
    const { goods: g, discount: d, net: n } = preDeliv[band]
    const v = Math.round((n * bandRate(band)) / 100)
    bands[band] = { goods: g, discount: d, net: n, vat: v, rate: bandRate(band) }
    discount += d
    net += n
    vat += v
  }
  return { goods, delivery, percent, discount, net, vat, toPay: net + vat, vatActive: true, exempt: false, bands }
}
