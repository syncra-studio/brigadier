// What the CLIs' own records say beside the totals (those come from drills/rivals.mjs): which model, effort and
// permissions ran, who helped, when the last thing happened, a question still open, and what drawings and mockups took.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ls = (d, o) => { try { return fs.readdirSync(d, o) } catch { return [] } }
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-')
const ASK = /^(AskUserQuestion|request_user_input)$/
const flat = (x) => (typeof x === 'string' ? x : JSON.stringify(x ?? ''))

function fields(b) {
  const o = {}
  let i = 0
  const int = () => { for (let v = 0, m = 1; ; m *= 128) { const x = b[i++]; if (x === undefined) throw new Error('a cut message'); v += (x & 127) * m; if (x < 128) return v } }
  while (i < b.length) { const k = int(), w = k % 8, n = w === 2 ? int() : w === 1 ? 8 : 4; (o[Math.floor(k / 8)] ??= []).push(w ? b.subarray(i, i += n) : n && int()) }
  return o
}
const pick = (b, ...way) => way.reduce((v, k) => (v instanceof Uint8Array ? fields(v)[k]?.[0] : undefined), b)
const str = (b) => (b instanceof Uint8Array ? Buffer.from(b).toString() : '')

// Every record under root. Listed before an app starts, it tells what an earlier try at the same chat left.
export function recordFiles({ root, homes }) {
  const at = slug(fs.realpathSync(root)), seen = new Set()
  const agy = [homes.antigravity].flat().filter(Boolean).flatMap((d) => ls(d, { recursive: true }).filter((f) => /(^|\/)conversations\/[^/]+\.db$/.test(f)).map((f) => real(`${d}/${f}`))).filter((f) => !seen.has(f) && seen.add(f))
  return [
    ...ls(homes.claude).filter((d) => d === at || d.startsWith(`${at}-`)).flatMap((d) => ls(`${homes.claude}/${d}`, { recursive: true }).filter((f) => f.endsWith('.jsonl')).map((f) => ({ file: `${homes.claude}/${d}/${f}`, kind: 'claude', in: d, top: !f.includes(path.sep) }))),
    ...ls(homes.codex, { recursive: true }).filter((f) => /(^|\/)rollout-.*\.jsonl$/.test(f)).map((f) => ({ file: `${homes.codex}/${f}`, kind: 'codex' })),
    ...agy.map((file) => ({ file, kind: 'antigravity' })),
  ]
}

// Antigravity keeps a conversation in a SQLite database of protobuf rows (same layout as drills/rivals.mjs).
function antigravity(file, at, here, workers) {
  let db
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    db = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
    const rows = (q) => db.prepare(q).all()
    const w = str(pick(rows('SELECT data FROM trajectory_metadata_blob')[0]?.data, 1, 1))
    if (!w) return null
    const cwd = real(w.startsWith('file:') ? fileURLToPath(w) : w)
    if (!(cwd === at || cwd.startsWith(`${at}/`))) return null
    const sub = rows('SELECT 1 FROM parent_references LIMIT 1').length > 0
    const conv = { file, kind: 'antigravity', main: cwd === here && !sub && !workers.includes(path.basename(file, '.db')), models: new Set(), efforts: new Set(), permissions: new Set(), requests: [], asks: new Map(), first: 0, last: 0, said: '', goal: false, peeked: false }
    for (const r of rows('SELECT data FROM gen_metadata ORDER BY idx')) {
      const g = pick(r.data, 1)
      if (!g) continue
      const mo = str(pick(g, 19)), ef = str(pick(g, 21)).match(/\(([^)]+)\)\s*$/)?.[1]?.toLowerCase()
      if (mo) conv.models.add(mo)
      if (ef) conv.efforts.add(ef)
    }
    const seen = new Set()
    const used = (u, spare) => {
      if (!u) return 0
      const id = str(pick(u, 11)) || spare
      if (seen.has(id)) return 0
      seen.add(id)
      const n = (k) => pick(u, k) ?? 0
      return n(2) + n(5) + n(4) + n(3)
    }
    let before = 0, now = null
    for (const r of rows('SELECT idx, step_type, status, metadata, step_payload FROM steps ORDER BY idx')) {
      const open_ = [1, 2, 8, 9, 11].includes(r.status)
      const m = fields(r.metadata ?? Buffer.alloc(0)), when = (k) => (m[k] ? (pick(m[k][0], 1) ?? 0) * 1000 + Math.floor((pick(m[k][0], 2) ?? 0) / 1e6) : 0)
      const from = when(1), to = Math.max(from, when(6), when(7), when(8))
      if (from || to) { conv.first ||= from || to; conv.last = Math.max(conv.last, to || from) }
      if (r.step_type === 14) {
        const p13 = pick(r.step_payload, 19, 12, 1, 13)
        if (p13) {
          const mode = pick(p13, 8, 3, 6), allows = (fields(pick(p13, 42, 2) ?? Buffer.alloc(0))[1] ?? []).map(str)
          conv.permissions.add(mode === 3 && allows.includes('write_file(*)') ? 'always-proceed' : mode === 2 ? 'auto' : mode === 1 ? 'request-review' : `mode:${mode ?? '?'}`)
        }
      }
      if (r.step_type === 15 || r.step_type === 23) conv.requests.push(now = { id: r.idx, from: before || from, to: to || from, tokens: 0, calls: [] })
      else if (now && (to || from)) now.to = Math.max(now.to, to || from)
      let tok = 0
      for (const [i, t] of (m[28] ?? []).entries()) tok += used(pick(t, 2), `${r.idx}:${i}`)
      tok += used(m[9]?.[0], String(r.idx))
      if (tok && now) now.tokens += tok
      if (r.step_type === 15) {
        const text = str(pick(r.step_payload, 20, 1))
        if (text) conv.said = text
        const calls = (fields(pick(r.step_payload, 20) ?? Buffer.alloc(0))[7] ?? []).map((c) => ({ id: str(pick(c, 1)), name: str(pick(c, 2)), args: str(pick(c, 3)) }))
        for (const [i, c] of calls.entries()) {
          now.calls.push(c.args)
          if (!/^ask_?question$/i.test(c.name) || open_) continue
          let questions = []
          try { questions = JSON.parse(c.args).questions ?? [] } catch {}
          conv.asks.set(c.id, { ts: to || from, step: r.idx + 1 + i, questions })
        }
      }
      if (!open_) for (const [k, a] of conv.asks) if (a.step === r.idx) conv.asks.delete(k)
      if (r.step_type !== 14 && /bench\/tasks\b/.test(str(r.step_payload))) conv.peeked = true
      if (to || from) before = to || from
    }
    return conv.requests.length ? conv : null
  } catch { return null } finally { try { db?.close() } catch {} }
}

// Each conversation held under root and not in old: its requests, each with its time (from what came before it to its last step's end),
// tokens and calls. The main ones ran in dir and aren't a worker's (its id).
export function conversations({ root, dir, homes, old, workers = '' }) {
  const at = fs.realpathSync(root), here = fs.realpathSync(dir)
  const all = []
  for (const c of recordFiles({ root, homes })) {
    if (old.has(c.file)) continue
    if (c.kind === 'antigravity') { const conv = antigravity(c.file, at, here, workers); if (conv) all.push(conv); continue }
    if (c.kind === 'claude') c.cwd = c.top && c.in === slug(here) ? here : c.in
    const lines = fs.readFileSync(c.file, 'utf8').split('\n').flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
    if (c.kind === 'codex') {
      const meta = lines.find((e) => e.type === 'session_meta')?.payload
      c.cwd = meta?.cwd; c.sub = typeof meta?.source === 'object'
      if (!(c.cwd === at || c.cwd?.startsWith(`${at}/`))) continue
    }
    const conv = { file: c.file, kind: c.kind, main: c.cwd === here && !c.sub && !workers.includes(c.file.slice(-42, -6)), models: new Set(), efforts: new Set(), permissions: new Set(), requests: [], asks: new Map(), first: 0, last: 0, said: '', goal: false }
    let before = 0, now = null
    const open = (id, ts) => { if (now?.id !== id) conv.requests.push(now = { id, from: before || ts, to: ts, tokens: 0, calls: [] }); now.to = ts }
    for (const e of lines) {
      const ts = Date.parse(e.timestamp)
      if (!ts) continue
      const p = e.payload ?? {}, m = e.message
      conv.first ||= ts; conv.last = Math.max(conv.last, ts)
      const call = (id, name, input) => { now.calls.push(flat(input)); if (ASK.test(name)) conv.asks.set(id, { ts, questions: (typeof input === 'string' ? JSON.parse(input) : input)?.questions ?? [] }) }
      if (e.type === 'assistant' && m.model !== '<synthetic>') {
        open(e.requestId ?? m.id, ts)
        const u = m.usage ?? {}
        now.tokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0)
        conv.models.add(m.model); if (e.effort) conv.efforts.add(e.effort)
        for (const b of m.content ?? []) { if (b.type === 'text') conv.said = b.text; if (b.type === 'tool_use') call(b.id, b.name, b.input) }
      } else if (e.type === 'user') {
        if (e.permissionMode) conv.permissions.add(e.permissionMode)
        const back = Array.isArray(m?.content) ? m.content.filter((b) => b.type === 'tool_result') : []
        for (const b of back) { conv.asks.delete(b.tool_use_id); if (now) now.to = ts }
      } else if (e.type === 'system' && e.subtype === 'init') {
        if (e.permissionMode) conv.permissions.add(e.permissionMode)
      } else if (e.type === 'turn_context') {
        conv.models.add(p.model); if (p.effort) conv.efforts.add(p.effort)
        const sp = p.sandbox_policy?.type ?? (typeof p.sandbox_policy === 'string' ? p.sandbox_policy : null)
        const ap = typeof p.approval_policy === 'string' ? p.approval_policy : p.approval_policy?.granular ? `granular:${Object.entries(p.approval_policy.granular).filter(([, v]) => v).map(([k]) => k).sort().join(',') || 'none'}` : null
        if (sp || ap) conv.permissions.add(`${sp ?? '?'}/${ap ?? '?'}`)
      }
      else if (e.type === 'response_item') {
        // Its usage line comes after what the request wrote: the lines before it are that request's.
        if (/_output$/.test(p.type ?? '')) { conv.asks.delete(p.call_id); if (now) now.to = ts } else if (/_call$/.test(p.type ?? '') || p.role === 'assistant') {
          if (!now || now.closed) { conv.requests.push(now = { id: conv.requests.length, from: before || ts, to: ts, tokens: 0, calls: [] }) }
          now.to = ts
          if (/_call$/.test(p.type)) call(p.call_id, p.name ?? '', p.arguments ?? p.input ?? p.action)
          else conv.said = (p.content ?? []).map((b) => b.text ?? '').join('')
        }
      } else if (e.type === 'token_usage_record') {
        if (!now || now.closed) conv.requests.push(now = { id: conv.requests.length, from: before || ts, to: ts, tokens: 0, calls: [] })
        now.tokens = (p.usage?.input_tokens ?? 0) + (p.usage?.output_tokens ?? 0); now.closed = true
      }
      before = ts
    }
    conv.peeked = lines.some((e) => /bench\/tasks\b/.test(flat(e.message?.content ?? e.payload?.output ?? e.payload?.arguments)))
    if (conv.requests.length) all.push(conv)
  }
  return all.sort((a, b) => a.first - b.first)
}

const sum = (list) => list.reduce((a, r) => ({ n: a.n + 1, ms: a.ms + r.to - r.from, tokens: a.tokens + r.tokens }), { n: 0, ms: 0, tokens: 0 })
const has = (re) => (r) => r.calls.some((c) => re.test(c))
// Drawings: every step that ran the draw command or wrote a drawing's page. Mockups: the lead's steps with the mockup
// command, and all a designer did (only it runs look and show).
export function extras(convs) {
  const draw = convs.flatMap((c) => c.requests.filter(has(/brigadier draw|\/drawings\//)))
  const designers = convs.filter((c) => c.requests.some(has(/brigadier mockup (look|show)/)))
  return {
    drawings: { ...sum(draw), n: draw.filter(has(/brigadier draw start/)).length },
    mockups: { ...sum([...designers.flatMap((c) => c.requests), ...convs.filter((c) => !designers.includes(c)).flatMap((c) => c.requests.filter(has(/brigadier mockup/)))]), n: designers.length },
  }
}
