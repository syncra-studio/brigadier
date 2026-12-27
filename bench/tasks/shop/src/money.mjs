const pounds = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' })

export const money = (pence) => pounds.format(pence / 100)
