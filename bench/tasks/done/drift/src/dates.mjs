const two = (n) => String(n).padStart(2, '0')
const london = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' })

export const day = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`

export const today = () => day(new Date())

export function monthOf(text) {
  const [, year, month] = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(text ?? '') ?? []
  if (!year) throw new Error('Give the month as 2026-03.')
  const first = new Date(+year, +month - 1, 1)
  const last = new Date(+year, +month, 0)
  return {
    from: day(first),
    to: day(last),
    title: first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }),
  }
}

export function ukDate(iso) {
  const s = String(iso ?? '')
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const d = new Date(s)
  if (Number.isNaN(d.getTime())) throw new Error(`Bad timestamp: ${iso}`)
  return london.format(d)
}

const utcDay = (s) => {
  const [y, m, d] = s.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

export const daysBetween = (a, b) => Math.round((utcDay(b) - utcDay(a)) / 86400000)

export function bucketOf(due, asOf) {
  const days = daysBetween(due, asOf)
  if (days <= 0) return 'current'
  if (days <= 30) return '1-30'
  if (days <= 60) return '31-60'
  if (days <= 90) return '61-90'
  return '90+'
}
