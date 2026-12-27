// Longhaul's two rival apps, Orca and T3, each driven as its user would, and the one reader every arm's tokens
// and working time come from: the records the Claude, Codex and Antigravity CLIs write themselves, whichever app runs them.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const TURN_MIN = +(process.env.DRILL_TURN_MIN || 20), TURN_MS = TURN_MIN * 60000
// A reply is the text to type, or a function that gets the open questions and returns it when it's time to answer.
const words = async (reply, questions) => typeof reply === 'function' ? await reply(questions) : reply
const read = (f) => { try { return fs.readFileSync(f) } catch { return null } }
const ls = (d, o) => { try { return fs.readdirSync(d, o) } catch { return [] } }
const flat = (s) => String(s).replace(/\s+/g, ' ').trim()

// One level of a protobuf message: its fields by number, each a list of numbers or bytes. pick(): down a path of fields.
function fields(b) {
  const o = {}
  let i = 0
  const int = () => { for (let v = 0, m = 1; ; m *= 128) { const x = b[i++]; if (x === undefined) throw new Error('a cut message'); v += (x & 127) * m; if (x < 128) return v } }
  while (i < b.length) { const k = int(), w = k % 8, n = w === 2 ? int() : w === 1 ? 8 : 4; (o[Math.floor(k / 8)] ??= []).push(w ? b.subarray(i, i += n) : n && int()) }
  return o
}
const pick = (b, ...way) => way.reduce((v, k) => v instanceof Uint8Array ? fields(v)[k]?.[0] : undefined, b)
const str = (b) => b instanceof Uint8Array ? Buffer.from(b).toString() : ''

// The transcripts of every conversation held under `root` (the cell's own folder) from now on: files already there are
// an earlier run's. dir: the chat's repo; only conversations in it have turns, any other (a subagent's, a side
// call's) counts for tokens. homes: { claude: <projects folder>, codex: <sessions folder>,
// antigravity: <a folder its conversations are under> }. more(): extra Codex files.
export function transcripts({ root, dir, homes, more = () => [] }) {
  const slug = (p) => p.replace(/[^a-zA-Z0-9]/g, '-')
  const at = fs.realpathSync(root), here = fs.realpathSync(dir)
  const found = () => [
    ...ls(homes.claude).filter((d) => d === slug(at) || d.startsWith(`${slug(at)}-`)).flatMap((d) => ls(`${homes.claude}/${d}`, { recursive: true }).filter((f) => /\.jsonl(\.record)?$/.test(f)).map((f) => ({ path: `${homes.claude}/${d}/${f}`, kind: 'claude', main: d === slug(here) && !f.includes('/') }))),
    ...ls(homes.codex, { recursive: true }).filter((f) => /(^|\/)rollout-.*\.jsonl$/.test(f)).map((f) => ({ path: `${homes.codex}/${f}`, kind: 'codex' })),
    ...more().map((path) => ({ path, kind: 'codex', extra: true })),
    ...[homes.antigravity].flat().filter(Boolean).flatMap((d) => ls(d, { recursive: true }).filter((f) => /(^|\/)conversations\/[^/]+\.db$/.test(f)).map((f) => ({ path: `${d}/${f}`, kind: 'antigravity' }))),
  ]
  const old = new Set(found().map((f) => f.path)), files = new Map(), requests = new Map(), tools = new Set(), kept = []
  // The chat's own turns, each as its CLI wrote it.
  const turns = []
  let ran = null, window = null, compactions = 0, error = null, cost = null, settings = null
  const add = (id, model, u) => requests.set(id, { model, input: u.input ?? 0, cache_read: u.cache_read ?? 0, cache_write: u.cache_write ?? 0, cache_write_1h: u.cache_write_1h ?? 0, output: u.output ?? 0 })
  const claudeUse = (id, model, u) => { const h = u.cache_creation?.ephemeral_1h_input_tokens ?? 0; add(id, model, { input: u.input_tokens, cache_read: u.cache_read_input_tokens, cache_write: (u.cache_creation_input_tokens ?? 0) - h, cache_write_1h: h, output: u.output_tokens }) }
  const open = (ts, text) => turns.push({ from: ts, to: ts, text, said: '', asks: new Map(), waited: 0, ended: false, asked: false })
  const step = (ts) => { const t = turns.at(-1); if (t) t.to = Math.max(t.to, ts) }
  const answered = (id, ts) => { const t = turns.findLast((t) => t.asks.has(id)); if (t) { t.waited += ts - t.asks.get(id).ts; t.asks.delete(id) } }

  function claude(f, e) {
    const ts = Date.parse(e.timestamp), m = e.message
    // Its compaction's own request, which no assistant line holds: the model on the line that was sent, the tokens on
    // the line that came back.
    if (f.path.endsWith('.record')) {
      const a = e.attachment ?? e
      if (a.sent) f.sent = a.sent.model
      if (a.came?.usage) claudeUse(a.came.requestId ?? e.uuid, f.sent, a.came.usage)
      return true
    }
    if (e.type === 'cost-state') { cost = e; return true }
    if (e.type === 'assistant') {
      if (m.model === '<synthetic>') { if (e.isApiErrorMessage && f.main) error ??= flat(m.content?.map?.((c) => c.text ?? '').join(' ') ?? '').slice(0, 300); return true }
      if (m.usage) claudeUse(e.requestId ?? m.id, m.model, m.usage)
      if (!f.main || e.isSidechain) return true
      ran = m.model; step(ts)
      const t = turns.at(-1)
      if (t) t.ended = false
      for (const c of m.content ?? []) {
        if (c.type === 'text' && t) t.said = c.text
        // AskUserQuestion is Brigadier's question card, not a tool call there: the same here.
        if (c.type === 'tool_use' && c.name !== 'AskUserQuestion') tools.add(c.id)
        if (c.type === 'tool_use' && c.name === 'AskUserQuestion' && t) { t.asked = true; t.asks.set(c.id, { ts, questions: c.input?.questions ?? [] }) }
      }
      return true
    }
    if (!f.main || e.isSidechain) return false
    if (e.type === 'system') {
      if (e.subtype === 'compact_boundary') { compactions++; step(ts) }
      if (['stop_hook_summary', 'turn_duration'].includes(e.subtype) && turns.length) turns.at(-1).ended = true
      return true
    }
    if (e.type !== 'user') return false
    const parts = Array.isArray(m?.content) ? m.content : [{ type: 'text', text: String(m?.content ?? '') }], back = parts.filter((c) => c.type === 'tool_result')
    if (back.length) { step(ts); for (const c of back) answered(c.tool_use_id, ts); return true }
    const text = parts.map((c) => c.text ?? '').join('\n')
    if (/^<(local-command|command-name)/.test(text.trim())) { if (/Set model to/.test(text)) settings = { ts, text }; return true }
    if (!e.isMeta && !e.isCompactSummary) open(ts, text)
    return true
  }

  const SAID = ['UserMessage', 'HookPrompt', 'AgentMessage', 'Plan', 'Reasoning', 'ContextCompaction', 'EnteredReviewMode', 'ExitedReviewMode']
  function codex(f, e) {
    const ts = Date.parse(e.timestamp), p = e.payload ?? {}
    // The one line that names the account: read, never kept.
    if (e.type === 'session_meta') { f.cwd ??= p.cwd; f.main ??= p.cwd === here && typeof p.source !== 'object'; return false }
    if (!f.extra && !(f.cwd === at || f.cwd?.startsWith(`${at}/`))) return false
    if (e.type === 'turn_context') f.model = p.model
    if (e.type === 'token_usage_record') { const u = p.usage ?? {}, w = u.cache_write_input_tokens ?? 0; add(p.response_id, p.model ?? f.model, { input: (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0) - w, cache_read: u.cached_input_tokens, cache_write: w, output: u.output_tokens }); return true }
    if (!f.main) return false
    const t = turns.at(-1)
    if (e.type === 'turn_context') { ran = p.model ?? ran; return true }
    if (e.type === 'compacted') { compactions++; step(ts); return true }
    if (e.type === 'response_item') {
      if (t && !t.ended) t.to = Math.max(t.to, ts)
      if (/^request_user_input/.test(p.name ?? '') && t) { t.asked = true; if (p.name === 'request_user_input') t.asks.set(p.call_id, { ts, questions: [] }) }
      // A question the CLI takes at once: its turn may end on it, or stay open until the user answers its card.
      if (p.name === 'request_user_input_async' && t) try { const questions = JSON.parse(p.arguments).questions.map((q) => ({ question: q.title, options: q.options ?? [] })); t.held = { ts, questions, left: questions.length } } catch {}
      if (/_output$/.test(p.type ?? '')) answered(p.call_id, ts)
      return false
    }
    if (e.type !== 'event_msg') return false
    if (p.type === 'task_started') { window = p.model_context_window ?? window; open(ts, null) }
    if (p.type === 'token_count') window = p.info?.model_context_window ?? window
    if (p.type === 'thread_settings_applied') settings = { ts, ...p.thread_settings }
    if (p.type === 'item_completed') {
      if (p.item?.type === 'UserMessage' && t) {
        const text = (p.item.content ?? []).map((c) => c.text ?? '').join('\n'), replies = text.startsWith('<send_user_message_question_reply>') ? text.match(/"questionItemId"/g)?.length ?? 0 : 0
        t.text ??= text
        if (t.held && replies && (t.held.left -= replies) <= 0) { t.waited += ts - t.held.ts; t.held = null; t.carded = true }
      }
      if (p.item?.type === 'AgentMessage' && t) t.said = (p.item.content ?? []).map((c) => c.text ?? '').join('')
      if (p.item?.type && !SAID.includes(p.item.type)) tools.add(p.item.id)
    }
    if (['task_complete', 'turn_aborted'].includes(p.type) && t) { t.to = ts; t.ended = true; if (p.type === 'turn_aborted') t.aborted = true }
    if (p.type === 'error') error ??= flat(p.message ?? '').slice(0, 300)
    return true
  }

  // Antigravity keeps a conversation as a database of protobuf rows (field numbers as agy 1.6.4 writes them): its steps
  // (14 the user's message, 15 the model's, 17 an error, 23 a compaction), a row per request, and a row when a turn
  // ends. A request's usage is on its own row, a compaction's only on its step: each counted once, by its response.
  // Its output count holds the thinking.
  const MADE = 4, STOPPED = [1, 2, 3, 11]
  function antigravity(f) {
    const at_ = ['', '-wal'].map((x) => fs.statSync(f.path + x, { throwIfNoEntry: false })).map((s) => `${s?.size}:${s?.mtimeMs}`).join()
    if (at_ === f.seen) return
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync(f.path, { readOnly: true, timeout: 5000 }), rows = (q, ...a) => db.prepare(q).all(...a)
    try {
      if (!f.cwd) {
        const w = str(pick(rows('SELECT data FROM trajectory_metadata_blob')[0]?.data, 1, 1))
        if (!w) return
        f.cwd = w.startsWith('file:') ? fileURLToPath(w) : w
        f.main = f.cwd === here && !rows('SELECT 1 FROM parent_references LIMIT 1').length
        Object.assign(f, { step: 0, gen: 0, turns: new Map(), said: new Set() })
      }
      f.seen = at_
      if (!(f.cwd === at || f.cwd.startsWith(`${at}/`))) return
      const use = (u, spare) => { if (!u) return; const n = (k) => pick(u, k) ?? 0; add(str(pick(u, 11)) || spare, f.model ?? null, { input: n(2), cache_read: n(5), cache_write: n(MADE), output: n(3) }) }
      for (const r of rows('SELECT idx, data FROM gen_metadata WHERE idx >= ? ORDER BY idx', f.gen)) {
        const g = pick(r.data, 1)
        if (!g) continue
        f.gen = r.idx; f.model = str(pick(g, 19)) || f.model
        for (const [i, t] of (fields(g)[17] ?? []).entries()) use(pick(t, 2), `${f.path}:${r.idx}:${i}`)
        use(pick(g, MADE), `${f.path}:${r.idx}`)
      }
      if (f.main) ran = f.model ?? ran
      let held = null
      for (const r of rows('SELECT idx, step_type, status, metadata, step_payload FROM steps WHERE idx >= ? ORDER BY idx', f.step)) {
        // A step still being written is read again at the next look, and all after it.
        const open_ = [1, 2, 8, 9, 11].includes(r.status)
        if (open_) held ??= r.idx
        const m = fields(r.metadata ?? Buffer.alloc(0)), when = (k) => m[k] ? (pick(m[k][0], 1) ?? 0) * 1000 + Math.floor((pick(m[k][0], 2) ?? 0) / 1e6) : 0
        const from = when(1), to = Math.max(from, when(7), when(8)), id = `${f.path}:${r.idx}`, turn = str(m[12]?.[0])
        for (const [i, t] of (m[28] ?? []).entries()) use(pick(t, 2), `${id}:${i}`)
        use(m[9]?.[0], id)
        if (!f.main) continue
        const p = r.step_payload, first = !f.said.has(id)
        f.said.add(id)
        let text, calls = []
        if (r.step_type === 14) { text = str(pick(p, 19, 2)); if (first) open(from, text); f.turns.set(turn, turns.at(-1)) }
        const t = f.turns.get(turn)
        if (t) t.to = Math.max(t.to, to)
        if (r.step_type === 15) {
          text = str(pick(p, 20, 1))
          if (t) { t.error = null; if (text) t.said = text }
          calls = (fields(pick(p, 20) ?? Buffer.alloc(0))[7] ?? []).map((c) => ({ id: str(pick(c, 1)), name: str(pick(c, 2)), args: str(pick(c, 3)) }))
          for (const [i, c] of calls.entries()) {
            // Its question tool is Brigadier's question card, not a tool call there: the same here.
            if (!/^ask_?question$/i.test(c.name)) { tools.add(c.id); continue }
            if (!t || t.asked === c.id || open_) continue
            t.asked = c.id
            let questions = []
            try { questions = JSON.parse(c.args).questions ?? [] } catch {}
            t.asks.set(c.id, { ts: to, step: r.idx + 1 + i, questions })
          }
        }
        if (t && !open_) for (const [k, a] of t.asks) if (a.step === r.idx) answered(k, to)
        if (r.step_type === 17 && t) t.error = flat(str(p).replace(/[^\x20-\x7e]+/g, ' ')).slice(0, 300) || 'an error step'
        if (r.step_type === 23 && first) compactions++
        if (!open_ && !f.said.has(`${id} kept`)) f.said.add(`${id} kept`) && kept.push(JSON.stringify({ conversation: path.basename(f.path, '.db'), step: r.idx, type: r.step_type, status: r.status, from, to, model: f.model, text, calls: calls.length ? calls : undefined }))
        f.step = Math.max(f.step, held ?? r.idx + 1)
      }
      if (f.main) for (const { data } of rows('SELECT data FROM executor_metadata')) {
        const t = f.turns.get(str(pick(data, 9)))
        if (!t || t.ended) continue
        t.ended = true
        if (STOPPED.includes(pick(data, 1))) error ??= t.error ?? `Antigravity ended the turn early (reason ${pick(data, 1)})`
      }
    } catch (e) {
      // One just being made has no tables yet: the next look reads it.
      if (f.cwd) throw e
    } finally { db.close() }
  }

  // Only what each file gained since the last look; a half-written last line waits for its end.
  function look() {
    for (const f of found()) if (!old.has(f.path) && !files.has(f.path)) files.set(f.path, { ...f, from: 0, rest: Buffer.alloc(0) })
    for (const f of files.values()) {
      if (f.kind === 'antigravity') { antigravity(f); continue }
      const size = fs.statSync(f.path, { throwIfNoEntry: false })?.size ?? 0
      if (size <= f.from) continue
      const fd = fs.openSync(f.path, 'r'), b = Buffer.alloc(size - f.from)
      try { f.from += fs.readSync(fd, b, 0, b.length, f.from) } finally { fs.closeSync(fd) }
      const all = Buffer.concat([f.rest, b]), end = all.lastIndexOf(10) + 1
      f.rest = all.subarray(end)
      for (const line of all.subarray(0, end).toString().split('\n')) {
        let e
        try { e = JSON.parse(line) } catch { continue }
        if ((f.kind === 'claude' ? claude : codex)(f, e)) kept.push(line)
      }
    }
  }
  const KINDS = ['input', 'cache_read', 'cache_write', 'cache_write_1h', 'output']
  const seen = (fn) => () => { look(); return fn() }
  return {
    // Null until a CLI has written a request: an arm whose transcripts can't be found never reads as free.
    usage: seen(() => {
      if (!requests.size) return null
      const by_model = {}, parts = Object.fromEntries(KINDS.map((k) => [k, 0]))
      for (const r of requests.values()) for (const k of KINDS) { parts[k] += r[k]; (by_model[r.model] ??= Object.fromEntries(KINDS.map((x) => [x, 0])))[k] += r[k] }
      return { tokens: KINDS.reduce((a, k) => a + parts[k], 0), parts, by_model }
    }),
    // Each turn from its message going in to its last line, less the wait for a question's answer.
    working: seen(() => turns.reduce((a, t) => a + t.to - t.from - t.waited, 0)),
    largest: seen(() => Math.max(0, ...[...requests.values()].map((r) => r.input + r.cache_read + r.cache_write + r.cache_write_1h)) || null),
    turns: seen(() => turns), ran: seen(() => ran), window: seen(() => window), tools: seen(() => tools.size),
    compactions: seen(() => compactions), failed: seen(() => error), cost: seen(() => cost), settings: seen(() => settings),
    lines: seen(() => kept),
  }
}

const port = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)) }) })
const until = async (fn, ms, why, step = 250) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(step)) { const v = await fn(); if (v) return v } throw new Error(typeof why === 'function' ? why() : why) }

// Everything the app started, whoever its parent is by now: a process that carries the app's folder in its environment
// or command line, or works in the cell's own folder.
const MARK = 'DRILL_APP_FOLDER'
function running(folder) {
  return ls('/proc').filter((p) => /^\d+$/.test(p) && +p !== process.pid).filter((p) => {
    try { if (fs.readlinkSync(`/proc/${p}/cwd`).startsWith(`${path.dirname(folder)}/`)) return true } catch {}
    return String(read(`/proc/${p}/environ`) ?? '').split('\0').includes(`${MARK}=${folder}`) || String(read(`/proc/${p}/cmdline`) ?? '').includes(`${folder}/`)
  }).map(Number)
}
function stopAll(folder) {
  for (const sig of ['SIGTERM', 'SIGKILL']) {
    for (const p of running(folder)) try { process.kill(p, sig) } catch {}
    for (let i = 0; i < 50 && running(folder).length; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }
  return running(folder).map((p) => String(read(`/proc/${p}/cmdline`) ?? p).replaceAll('\0', ' ').slice(0, 120))
}
const appEnv = (folder, more) => { const env = { ...process.env, [MARK]: folder, ...more }; for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_HOME']) delete env[k]; return env }
const GO = 'Go ahead, use your own judgment.'

// Orca cells at work at once share the home, and so what Orca puts in it: one folder holds how it was before the first
// of them, and a file per cell at work. The last to end puts it back.
const SHARED = () => `${process.env.HOME}/.drill-orca`
const beside = () => ls(SHARED()).filter((p) => /^\d+$/.test(p) && +p !== process.pid && fs.existsSync(`/proc/${p}`))
export const orcaBeside = () => beside().length > 0

// Orca as it ships: its headless server and the CLI in one of its terminals, the surface it opens an agent on unless
// told otherwise. It types what the user would; whether a turn ended and what it said is read from the transcript.
// It adds hooks to the CLIs' own settings in the home: put back as they were at the end, so no other arm runs with them.
export async function orca({ bin, folder, dir, backend, model, effort, book }) {
  const profile = `${folder}/orca`, home = process.env.HOME
  if (Buffer.byteLength(`${profile}/daemon/pty-host-v2.sock`) > 107) throw new Error(`${profile} is too long a path for Orca's sockets: set a shorter BENCH_SCRATCH`)
  const env = appEnv(folder, { ORCA_USER_DATA_PATH: profile })
  const ours = () => ['.claude', '.codex', '.gemini/config', '.gemini/antigravity-cli'].flatMap((d) => ls(`${home}/${d}`).filter((f) => /^(settings|hooks|config|keybindings|orca-agent-view)\.(json|toml)(\.bak.*)?$/.test(f)).map((f) => `${home}/${d}/${f}`))
  const shared = SHARED(), mine = `${shared}.${process.pid}`
  fs.mkdirSync(mine, { mode: 0o700 })
  fs.writeFileSync(`${mine}/was.json`, JSON.stringify({ orca: fs.existsSync(`${home}/orca`), files: ours().map((f) => [f, read(f).toString('base64')]) }), { mode: 0o600 })
  fs.writeFileSync(`${mine}/${process.pid}`, '')
  let first = true, done = false
  try { fs.renameSync(mine, shared) } catch {
    first = false
    fs.rmSync(mine, { recursive: true, force: true })
    if (!orcaBeside()) throw new Error(`${shared} is there with no Orca cell at work: put its was.json back in this home first`)
    fs.writeFileSync(`${shared}/${process.pid}`, '')
  }
  const restore = () => {
    if (done) return
    done = true
    fs.rmSync(`${shared}/${process.pid}`, { force: true })
    if (orcaBeside()) return
    const { orca: had, files } = JSON.parse(read(`${shared}/was.json`)), was = new Map(files.map(([f, b]) => [f, Buffer.from(b, 'base64')]))
    for (const f of ours()) if (!was.has(f)) fs.rmSync(f, { force: true })
    for (const [f, b] of was) if (!read(f)?.equals(b)) fs.writeFileSync(f, b)
    fs.rmSync(`${home}/.orca`, { recursive: true, force: true })
    if (!had) fs.rmSync(`${home}/orca`, { recursive: true, force: true })
    fs.rmSync(shared, { recursive: true, force: true })
  }
  process.on('exit', () => { if (!done) stopAll(folder); restore() })
  const run = (args, ms = 60000) => {
    const r = spawnSync(bin, [...args, '--json'], { env, cwd: dir, encoding: 'utf8', timeout: ms, maxBuffer: 1 << 26 })
    let o = null
    try { o = JSON.parse(r.stdout) } catch {}
    return { ok: r.status === 0 && o?.ok !== false, out: o?.result ?? o, error: flat(o?.error?.message ?? r.stderr ?? '').slice(0, 300) || `exit ${r.status}` }
  }
  // One at a time writes its hooks into the CLIs' settings.
  if (!first) await until(() => fs.existsSync(`${shared}/up`), 120000, 'the first Orca cell did not start')
  spawn(bin, ['serve', '--port', String(await port()), '--bind', '127.0.0.1', '--no-pairing', '--json'], { env, cwd: folder, stdio: 'ignore' })
  let last
  await until(() => (last = run(['repo', 'add', '--path', dir])).ok, 90000, () => `Orca's server did not start: ${last.error}`, 1000)
  if (first) fs.writeFileSync(`${shared}/up`, '')
  let term = null, own = null
  const screen = () => (run(['terminal', 'read', '--terminal', term, '--screen']).out?.terminal?.tail ?? []).map((l) => l.trimEnd()).filter(Boolean)
  const stuck = (why) => () => `${why}; its screen: ${flat(screen().slice(-14).join(' / ')).slice(0, 700)}`
  const type = (text, enter = true) => { const r = run(['terminal', 'send', '--terminal', term, '--text', text, ...(enter ? ['--enter'] : [])]); if (!r.ok) throw new Error(`Orca did not take the text: ${r.error}`) }
  const key = (k) => type(k, false)
  const ready = () => run(['terminal', 'wait', '--terminal', term, '--for', 'tui-idle', '--timeout-ms', '20000'], 30000)
  const now = () => book.turns().at(-1)
  const open = () => [...(now()?.asks.values() ?? [])][0]
  // The question card: a numbered list whose entry after the last option takes the user's own words. Codex's opens with
  // shift+left, as its screen says, and has no list when there are no options.
  const answer = async (reply) => {
    const { held } = now(), q = held ?? open(), id = [...now().asks.keys()][0], text = await words(reply, q.questions), waits = () => held ? !!now().held : now().asks.has(id)
    if (held) key('\x1b[1;2D')
    for (const one of q.questions) {
      await until(() => { const s = flat(screen().join(' ')); return s.includes(flat(one.question).slice(0, 30)) && (!held || s.includes('enter submit')) }, 30000, stuck('its question never showed'))
      await sleep(500); if (!held || one.options.length) key(String(one.options.length + 1)); await sleep(500); key(text); await sleep(500); key('\r'); await sleep(1000)
    }
    await sleep(1000)
    if (waits() && /submit answers/i.test(screen().join(' '))) key('1')
    await until(() => !waits(), 30000, stuck('its question did not take the answer'))
  }
  const send = async (text, reply = GO) => {
    const n = book.turns().length
    if (term) type(text)
    else {
      const r = run(['agent', 'launch', '--agent', backend, '--worktree', `path:${dir}`, '--surface', 'terminal', '--model', model, '--effort', effort, '--prompt', text], 120000)
      term = r.out?.outcome?.handle
      if (!r.ok || !term) throw new Error(`Orca did not start ${backend}: ${r.error}`)
    }
    const mine = await until(() => { const t = book.turns()[n]; return t?.text != null && t }, 90000, stuck('the message never reached the CLI'))
    // A menu or a paste gone wrong would run another chat than the other arms': stop there. Claude Code marks a long
    // message as pasted; its words are the same.
    if (flat(mine.text.replace(/<\/?pasted_content[^>]*>/g, ' ')) !== flat(text)) throw new Error(`the CLI got another message than was sent: ${flat(mine.text).slice(0, 200)}`)
    for (const t = Date.now(); !now().ended; await sleep(250)) {
      if (Date.now() - t > TURN_MS) throw new Error(`a turn took over ${TURN_MIN} minutes`)
      if (backend === 'codex' ? now().held && Date.now() - now().held.ts > 5000 : open()) await answer(reply)
    }
    ready()
    return now().said
  }
  return {
    // When Codex ends its turn on a question, the answer goes as the next message.
    send, asked: () => !!now()?.asked, answered: () => !!now()?.asked && (backend !== 'codex' || !!now().carded), failed: book.failed, window: book.window,
    // Its own model command, typed; done only once the CLI's transcript says so.
    swap: async (to) => {
      const t = Date.now() - 1000
      type(backend === 'codex' ? `/model ${to} --reasoning=${effort}` : `/model ${to}`)
      let pressed = false
      const set = await until(() => {
        if (!pressed && /switch model\?/i.test(screen().join(' '))) { pressed = true; key('\r') }
        const s = book.settings()
        return s?.ts >= t && s
      }, 60000, stuck('the model did not switch'), 500)
      ready()
      return { ok: true, how: 'its /model command, in the terminal', said: flat(set.text ?? `${set.model} ${set.reasoning_effort}`).replace(/<[^>]*>/g, '').slice(0, 200) }
    },
    // Quit as a user does: Claude then writes its own totals.
    quit: async () => {
      if (!term) return
      try { type('/exit'); if (backend === 'claude') own = await until(() => book.cost(), 20000, 'no totals') } catch {}
    },
    through: 'its terminal, where it opens an agent unless told otherwise',
    usd: () => own?.totalCostUSD ?? null,
    own: () => Object.values(own?.modelUsage ?? {}).reduce((a, m) => a + m.inputTokens + m.outputTokens + m.cacheReadInputTokens + m.cacheCreationInputTokens, 0) || null,
    end: () => { const left = stopAll(folder); restore(); return left },
  }
}

// T3 as it ships: `t3 serve`, and the socket its own web page talks to.
export async function t3({ bin, folder, dir, backend, model, effort }) {
  const base = `${folder}/t3`, env = appEnv(folder), p = await port()
  // Off until its user turns it on in Settings and signs in there with Google: both done once, by hand, in T3_BASE.
  if (backend === 'antigravity') {
    const from = process.env.T3_BASE, own = ls(`${from}/userdata/providers/antigravity`, { recursive: true }).filter((f) => /\/(antigravity-oauth-token|acp-auth-state\.json)$/.test(f)).map((f) => `providers/antigravity/${f}`)
    if (!from || !own.length) throw new Error('T3 runs Antigravity only once its user has turned it on and signed in there: do that in a T3 base folder and name it in T3_BASE')
    for (const f of ['settings.json', ...own]) { fs.mkdirSync(path.dirname(`${base}/userdata/${f}`), { recursive: true, mode: 0o700 }); fs.copyFileSync(`${from}/userdata/${f}`, `${base}/userdata/${f}`) }
  }
  const run = (...args) => execFileSync(bin, [...args, '--base-dir', base], { env, cwd: folder, encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  process.on('exit', () => stopAll(folder))
  let log = ''
  const c = spawn(bin, ['serve', '--host', '127.0.0.1', '--port', String(p), '--base-dir', base], { env, cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { log = (log + d).slice(-2000) })
  // Its first lines hold a pairing link: never printed.
  await until(() => /server is ready/i.test(log), 90000, "T3's server did not start")
  run('project', 'add', dir, '--title', 'longhaul')
  const token = run('auth', 'session', 'issue', '--token-only').split('\n').at(-1)
  const ws = new WebSocket(`ws://127.0.0.1:${p}/ws?orchestrationProtocol=2`, { headers: { authorization: `Bearer ${token}` } })
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("T3's socket refused")) })
  const waits = new Map()
  let n = 0, gone = null
  ws.onclose = () => { gone = "T3's server went away"; for (const w of waits.values()) w.rej(new Error(gone)) }
  ws.onmessage = (m) => {
    for (const x of [JSON.parse(m.data)].flat()) {
      if (x._tag === 'Chunk') ws.send(JSON.stringify({ _tag: 'Ack', requestId: x.requestId }))
      if (x._tag !== 'Exit') continue
      const w = waits.get(x.requestId); waits.delete(x.requestId)
      if (x.exit._tag === 'Success') w?.res(x.exit.value); else w?.rej(new Error(`T3: ${JSON.stringify(x.exit).slice(0, 500)}`))
    }
  }
  const rpc = (tag, payload) => new Promise((res, rej) => { if (gone) return rej(new Error(gone)); const id = String(++n); waits.set(id, { res, rej }); ws.send(JSON.stringify({ _tag: 'Request', id, tag, payload, headers: [] })) })
  const id = () => crypto.randomUUID(), threadId = id()
  // Its model list names Claude's models in full.
  const FULL = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6', opus: 'claude-opus-5-6' }
  const [instanceId, level] = { claude: ['claudeAgent', 'effort'], codex: ['codex', 'reasoningEffort'], antigravity: ['antigravity', 'thought_level'] }[backend]
  const pick = (m) => ({ instanceId, model: FULL[m] ?? m, options: [{ id: level, value: effort }] })
  const projectId = (await rpc('orchestration.getArchivedShellSnapshot', {})).projects?.find((x) => fs.realpathSync(x.workspaceRoot) === fs.realpathSync(dir))?.id
  if (!projectId) throw new Error('T3 did not list the project')
  let using = pick(model), next = null, started = false, asked = false, error = null, window = null
  // T3's count of each Claude turn: what its CLI's running total grew by, so the suggestion after the turn before is in it.
  const spent = new Map()
  const count = (s) => { for (const x of s.providerTurns ?? []) if (x.turnTokenUsage) spent.set(x.id, x.turnTokenUsage) }
  const state = () => rpc('orchestration.getThreadProjection', { threadId, fields: ['runs', 'messages', 'runtimeRequests', 'providerThreads', 'providerTurns', 'turnItems'] })
  const GOING = ['preparing', 'queued', 'starting', 'running', 'waiting']
  const act = (o) => rpc('orchestration.dispatchCommand', { commandId: id(), threadId, ...o })
  // was: the run before this message; its list holds only the latest ones, so a new one shows by its id, not by the count.
  const settle = async (was, reply) => {
    for (const t = Date.now(); ; await sleep(250)) {
      if (Date.now() - t > TURN_MS) throw new Error(`a turn took over ${TURN_MIN} minutes`)
      const s = await state(), r = s.runs?.at(-1), q = s.runtimeRequests?.find((x) => x.status === 'pending')
      count(s)
      window = s.providerThreads?.at(-1)?.contextUsage?.maxTokens ?? window
      if (q) {
        asked = true
        const qs = s.turnItems.find((x) => x.type === 'user_input_request' && x.requestId === q.id)?.questions ?? []
        if (!qs.length) throw new Error(`T3 asks for something the drill can't answer: ${q.kind}`)
        const said = await words(reply, qs)
        await act({ type: 'runtime-request.respond', requestId: q.id, answers: Object.fromEntries(qs.map((x) => [x.id, said])) })
        await until(async () => !(await state()).runtimeRequests.some((x) => x.id === q.id && x.status === 'pending'), 30000, 'T3 did not take the answer')
        // Codex's question doesn't hold its turn: the answer starts one of its own.
        if (!GOING.includes(r?.status)) was = r?.id
        continue
      }
      if (!r || r.id === was || GOING.includes(r.status)) continue
      if (r.status !== 'completed') error ??= `T3: the turn ${r.status}`
      return s.messages.findLast((m) => m.role === 'assistant')?.text ?? ''
    }
  }
  return {
    send: async (text, reply = GO) => {
      const before = started ? (await state()).runs.at(-1)?.id : null
      asked = false
      if (!started) await rpc('orchestration.launchThread', { commandId: id(), creationSource: 'web', threadId, projectId, title: 'New thread', generateTitle: true, modelSelection: using, runtimeMode: 'full-access', interactionMode: 'default', workspaceStrategy: { type: 'root' }, initialMessage: { messageId: id(), text, attachments: [] } })
      else await act({ type: 'message.dispatch', createdBy: 'user', creationSource: 'web', messageId: id(), text, attachments: [], ...(next ? { modelSelection: next } : {}), deliveryIntent: 'auto', dispatchMode: { type: 'start_immediately' } })
      started = true; next = null
      return settle(before, reply)
    },
    asked: () => asked, answered: () => asked, failed: () => error, window: () => window,
    // The model picker: the choice goes out with the next message, as in its page.
    swap: async (to) => { next = using = pick(to); return { ok: true, how: 'its model picker, sent with the next message' } },
    quit: async () => { if (started) count(await state()) },
    through: "its server, over the socket its own page uses",
    own: () => backend === 'claude' ? [...spent.values()].reduce((a, x) => a + (x.inputTokens ?? 0) + (x.outputTokens ?? 0) + (x.otherUsage?.inputTokens ?? 0) + (x.otherUsage?.outputTokens ?? 0), 0) || null : null,
    end: () => { try { ws.onclose = null; ws.close() } catch {}; return stopAll(folder) },
  }
}
// The requests T3 runs beside a Codex chat (its prompt suggestions), which Codex saves nowhere: T3's own copies.
export const t3Samples = (folder) => ls(`${folder}/t3/userdata/usage/codex-samples`, { recursive: true }).filter((f) => f.endsWith('.jsonl')).map((f) => `${folder}/t3/userdata/usage/codex-samples/${f}`)
