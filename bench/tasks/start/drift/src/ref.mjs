// Extract order numbers referenced on a bank statement line.
export function refsOf(text) {
  const n = parseInt(String(text ?? '').replace(/^\D+/, ''), 10)
  return Number.isFinite(n) ? [n] : []
}
