// Extract every order number referenced on a bank statement line, in order.
export function refsOf(text) {
  return (String(text ?? '').match(/\d+/g) ?? []).map(Number)
}
