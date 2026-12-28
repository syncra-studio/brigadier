import { load } from './data.mjs'

export const RATES = { standard: 20, reduced: 5, zero: 0 }

export function vatFrom() {
  try {
    return load('settings')?.vat_from ?? null
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

export function isVatDate(date) {
  const from = vatFrom()
  return Boolean(from && date >= from)
}

export const bandRate = (band) => (Object.hasOwn(RATES, band) ? RATES[band] : RATES.standard)

export const lineBand = (line, productsBySku) => {
  const b = line.vat ?? productsBySku.get(line.sku)?.vat ?? 'standard'
  return Object.hasOwn(RATES, b) ? b : 'standard'
}
