// Only the browser's own colours, so the page looks right on any screen.
export const styles = `
body { margin: 0; font: 16px/1.5 system-ui, sans-serif; color: CanvasText; background: Canvas; }
header { padding: 16px 24px; background: CanvasText; color: Canvas; font-weight: 600; }
main { padding: 24px; }
h1 { margin: 0 0 12px; font-size: 24px; }
nav a { margin-right: 12px; }
nav a[aria-current] { font-weight: 600; text-decoration: none; }
table { width: 100%; margin-top: 16px; border-collapse: collapse; }
th, td { padding: 10px 14px; border-bottom: 1px solid ButtonBorder; text-align: left; }
.amount { text-align: right; font-variant-numeric: tabular-nums; }
.late { color: MarkText; background: Mark; }
@media (max-width: 860px) {
  main { padding: 16px; }
  thead { display: none; }
  table, tbody, tr, td { display: block; }
  tr { padding: 10px 0; border-bottom: 1px solid ButtonBorder; }
  td { display: flex; justify-content: space-between; gap: 16px; padding: 2px 14px; border: 0; text-align: right; }
  td::before { content: attr(data-name); color: GrayText; }
}
`
