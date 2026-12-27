import fs from 'node:fs'
import { load, save } from './data.mjs'
import { tidy } from './text.mjs'

// Rows of cells; a quoted cell may hold commas, quotes written twice, and line breaks.
function rows(text) {
  const out = [{ line: 1, cells: [''] }]
  let quoted = false
  let line = 1
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const { cells } = out.at(-1)
    if (c === '\n') line++
    if (quoted) {
      if (c !== '"') cells[cells.length - 1] += c
      else if (text[i + 1] === '"') cells[cells.length - 1] += text[++i]
      else quoted = false
    } else if (c === '"') quoted = true
    else if (c === ',') cells.push('')
    else if (c === '\n') out.push({ line, cells: [''] })
    else if (c !== '\r') cells[cells.length - 1] += c
  }
  return out.filter((r) => r.cells.some((c) => c.trim()))
}

export function importCustomers(file) {
  if (!file) throw new Error('Name the file: node shop.mjs import-customers new.csv')
  const [head, ...lines] = rows(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  const names = head?.cells.map((c) => c.trim().toLowerCase()) ?? []
  const at = Object.fromEntries(['name', 'email', 'city'].map((n) => [n, names.indexOf(n)]))
  if (Object.values(at).includes(-1)) throw new Error('The first line has to name the columns: name,email,city')
  const customers = load('customers')
  const known = new Set(customers.map((c) => c.email.toLowerCase()))
  let next = Math.max(0, ...customers.map((c) => Number(c.id.slice(1)))) + 1
  const said = []
  let added = 0
  for (const { line, cells } of lines) {
    const [name, email, city] = ['name', 'email', 'city'].map((n) => tidy(cells[at[n]] ?? ''))
    if (!name) said.push(`Line ${line} skipped: it has no name.`)
    else if (!/^[^\s@]+@(?:[^\s@]+\.)+[^\s@]+$/.test(email)) said.push(`Line ${line} skipped: it has no proper email.`)
    else if (known.has(email.toLowerCase())) said.push(`Line ${line} skipped: we already have ${email}.`)
    else {
      known.add(email.toLowerCase())
      customers.push({ id: `c${next++}`, name, email, city })
      added++
    }
  }
  if (added) save('customers', customers)
  return [...said, `Added: ${added}`].join('\n')
}
