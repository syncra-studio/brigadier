import { today } from './dates.mjs'

export const isLate = (order) => order.status === 'open' && order.due < today()
