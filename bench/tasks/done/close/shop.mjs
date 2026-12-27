#!/usr/bin/env node
import { importArchive } from './src/archive.mjs'
import { audit } from './src/audit.mjs'
import { adjust, closeMonth, trialBalance, yearPack } from './src/close.mjs'
import { exportMonth } from './src/export.mjs'
import { importCustomers } from './src/import-customers.mjs'
import { invoice } from './src/invoice.mjs'
import { labels } from './src/labels.mjs'
import { lowStock } from './src/low-stock.mjs'
import { refund } from './src/refunds.mjs'
import { reminders } from './src/reminders.mjs'
import { report } from './src/report.mjs'
import { statement } from './src/statement.mjs'
import { serve } from './src/web/server.mjs'

const commands = {
  report,
  export: exportMonth,
  invoice,
  statement,
  labels,
  'low-stock': lowStock,
  refund,
  'import-customers': importCustomers,
  reminders,
  'import-archive': importArchive,
  audit,
  adjust,
  close: closeMonth,
  'trial-balance': trialBalance,
  'year-pack': yearPack,
  serve,
}

const [name, ...args] = process.argv.slice(2)
const command = commands[name]
if (!command) {
  console.error(`Usage: node shop.mjs <${Object.keys(commands).join('|')}> …`)
  process.exit(2)
}
try {
  const text = command(...args)
  if (typeof text === 'string') console.log(text)
} catch (e) {
  console.error(e.message)
  process.exit(1)
}
