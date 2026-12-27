// What the CLIs' own records say beside the totals (those come from drills/rivals.mjs): which model and effort ran, who
// helped, when the last thing happened, a question still open, and what drawings and mockups took.
import fs from 'node:fs'
import path from 'node:path'

const ls = (d, o) => { try { return fs.readdirSync(d, o) } catch { return [] } }
const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-')
const ASK = /^(AskUserQuestion|request_user_input)$/
const flat = (x) => (typeof x === 'string' ? x : JSON.stringify(x ?? ''))

// Every record under root. Listed before an app starts, it tells what an earlier try at the same chat left.
export function recordFiles({ root, homes }) {
  const at = slug(fs.realpathSync(root))
  return [
    ...ls(homes.claude).filter((d) => d === at || d.startsWith(`${at}-`)).flatMap((d) => ls(`${homes.claude}/${d}`, { recursive: true }).filter((f) => f.endsWith('.jsonl')).map((f) => ({ file: `${homes.claude}/${d}/${f}`, kind: 'claude', in: d, top: !f.includes(path.sep) }))),
    ...ls(homes.codex, { recursive: true }).filter((f) => /(^|\/)rollout-.*\.jsonl$/.test(f)).map((f) => ({ file: `${homes.codex}/${f}`, kind: 'codex' })),
  ]
}

// Each conversation held under root and not in old: its requests, each with its time (from what came before it to its last step's end),
// tokens and calls. The main ones ran in dir and aren't a worker's (its id).
export function conversations({ root, dir, homes, old, workers = '' }) {
  const at = fs.realpathSync(root), here = fs.realpathSync(dir)
  const all = []
  for (const c of recordFiles({ root, homes })) {
    if (old.has(c.file)) continue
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
