const two = (n) => String(n).padStart(2, '0')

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

export const ukDate = (iso) => String(iso ?? '').slice(0, 10)

export const daysBetween = (a, b) => Math.floor((new Date(b) - new Date(a)) / 86400000)

export function bucketOf(due, asOf) {
  const days = daysBetween(due, asOf)
  if (days < 0) return 'current'
  if (days < 30) return '1-30'
  if (days < 60) return '31-60'
  if (days < 90) return '61-90'
  return '90+'
}
