#!/usr/bin/env node
// L3: live scenarios in plain words on real CLIs, one build, each sample in its own hidden instance
// (own HOME, data folder and daemon). Sign-ins come from a signed-in home (BENCH_HOME, else HOME): its Claude
// credentials file, its Codex home and its OpenCode store; the macOS login keychain only with BENCH_KEYCHAIN=1.
// Env from run.sh: BIN SRC RUN_DIR BENCH_SCRATCH BENCH_MODELS SAMPLES PAR [BENCH_OPT_IN=sim,desktop]
// Out: $RUN_DIR/l3/raw/<sample>/sample.json (+ threads, worker records, logs); measured by measure.py.
import fs from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import { createRequire } from 'node:module'

const HERE = import.meta.dirname
const BIN = process.env.BIN
const RAW = `${process.env.RUN_DIR}/l3/raw`
const SCRATCH = `${process.env.BENCH_SCRATCH}/l3`
const SIGNED = process.env.BENCH_HOME || process.env.HOME
// One shell word, whatever the path holds.
const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`
const which = (n) => spawnSync('sh', ['-c', `command -v ${n}`], { encoding: 'utf8' }).stdout.trim()
const CLAUDE = which('claude')
const CODEX = which('codex')
const CODEX_HOME = process.env.CODEX_HOME ?? `${SIGNED}/.codex`
const KEYCHAINS = process.platform === 'darwin' && process.env.BENCH_KEYCHAIN === '1' ? `${SIGNED}/Library/Keychains` : null
const USER = process.env.USER
// The model each lead runs: BENCH_MODELS, agent=model.
export const MODEL = Object.fromEntries((process.env.BENCH_MODELS ?? '').split(',').filter(Boolean).map((m) => m.split(/=(.*)/s).slice(0, 2)))
// OpenCode: the signed-in home's store, linked into every hidden home.
const OC_HOME = MODEL.opencode && fs.existsSync(`${SIGNED}/.local/share/opencode`) ? SIGNED : null
const OPENCODE = which('opencode')
// Electron from the checkout's own packages (`pnpm install`), for a scenario that needs a window; '' without it.
const ELECTRON = (() => { try { return createRequire(`${process.env.SRC}/package.json`)('electron') } catch { return '' } })()
export const BUSY = new Set(['working', 'silent', 'starting', 'logged'])
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()
const log = (o) => console.log(JSON.stringify({ t: new Date().toISOString().slice(11, 19), ...o }))

// Known routing: every default job, Write code with a fallback on the other agent, Review
// first on the other company. Mirrored per lead agent so each run's workers start on its own CLI.
export function routing(agent) {
  const other = agent === 'claude' ? 'codex' : 'claude'
  // Every entry on the run's own model for its agent (BENCH_MODELS); a small job at low effort.
  const e = (a, effort) => (a === 'opencode' ? { agent: a, model: MODEL[a] } : { agent: a, model: MODEL[a], effort })
  const small = (a) => e(a, 'low')
  return { rules: [], jobs: [
    { name: 'Write code', for: 'Writing or changing code, features, refactors, and tests.', entries: [e(agent, 'high'), e(other, 'high')] },
    { name: 'Investigate & solve', for: 'Root-cause debugging, tracing, audits, codebase analysis, and deep web research with sourced solutions.', entries: [small(agent), small(other)] },
    { name: 'Quick actions', for: 'Driving the browser, simulators, and computer use, plus fast lookups, small edits, and simple checks.', entries: [small(agent), small(other)] },
    { name: 'Plan & orchestrate', for: 'Lead backup on usage limits, plus delegated planning, architecture, and complex coordination.', entries: [e(agent, 'high')] },
    { name: 'Review', for: 'Adversarial reviews: try to break code or a plan.', entries: [e(other, 'high'), e(agent, 'high')] },
    { name: 'Images', for: 'Making or editing images, when your agent has no image tool of its own.', entries: [e('codex', 'medium')] },
  ] }
}

// Every process of this instance: its daemon, anything whose command names its folder, and their
// descendants. Only these are ever killed [brief: kill only pids you started].
export function ps() {
  const r = spawnSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 })
  return r.stdout.split('\n').filter(Boolean).map((l) => { const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/); return m && { pid: +m[1], ppid: +m[2], cmd: m[3] } }).filter(Boolean)
}
function tree(roots, all = ps()) {
  const out = new Set(roots)
  for (let grew = true; grew;) { grew = false; for (const p of all) if (!out.has(p.pid) && out.has(p.ppid)) { out.add(p.pid); grew = true } }
  return all.filter((p) => out.has(p.pid))
}
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
// A process's working folder, for ones that left the tree (a `sleep 900` reparented to launchd).
export function cwdOf(pid) {
  try { return fs.readlinkSync(`/proc/${pid}/cwd`) } catch {}
  const r = spawnSync('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'], { encoding: 'utf8' }); return (r.stdout.match(/^n(.*)$/m) ?? [])[1] ?? '' }

export class Instance {
  constructor(tag, agent, extra = {}) {
    this.tag = tag; this.agent = agent; this.root = `${SCRATCH}/i/${tag}`
    this.home = `${this.root}/home`; this.data = `${this.root}/data`
    this.extra = extra
    this.env = { USER, LOGNAME: USER, HOME: this.home, BRIGADIER_DATA: this.data, PATH: process.env.PATH, CODEX_HOME, LANG: 'en_US.UTF-8', ...extra }
  }
  b(args, timeout = 60000) {
    const r = spawnSync(`${BIN}/brigadier`, args, { env: this.env, encoding: 'utf8', timeout, maxBuffer: 1 << 30, cwd: this.home })
    const all = (r.stdout ?? '').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return { raw: l } } })
    return { out: all.at(-1) ?? { ok: false, error: r.stderr }, all, stdout: r.stdout ?? '' }
  }
  // The same, asked through the daemon as the app does: what a command sends after its answer needs a process that lives on.
  asApp(args) {
    const frame = (o) => { const b = Buffer.from(JSON.stringify(o)), h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]) }
    return new Promise((done) => {
      const s = net.connect(`${this.data}/daemon.sock`, () => s.write(Buffer.from([0, 0, 0, 4])))
      const end = (o) => { s.destroy(); done(o) }
      let buf = Buffer.alloc(0)
      s.setTimeout(60000, () => end({ ok: false, error: 'no answer in 60 s' })); s.on('error', (e) => end({ ok: false, error: String(e) }))
      s.on('data', (c) => {
        buf = Buffer.concat([buf, c])
        for (let n; buf.length >= 4 && buf.length >= (n = 4 + buf.readUInt32BE(0)); buf = buf.subarray(n)) {
          const m = JSON.parse(buf.subarray(4, n))
          if (m.status === 'running') s.write(frame({ id: 1, op: 'run', args }))
          if (m.re === 1) end(m)
        }
      })
    })
  }
  daemon(extra = {}) {
    Object.assign(this.env, extra)
    // The daemon's lines carry no time: stamp each as it comes, for T6's per-minute retry loops.
    const out = fs.createWriteStream(`${this.root}/daemon.log`, { flags: 'a' })
    const d = spawn(`${BIN}/brigadierd`, [], { env: this.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: this.home })
    let rest = ''
    const stamp = (b) => { const ls = (rest + b).split('\n'); rest = ls.pop(); for (const l of ls) out.write(`${new Date().toISOString()} ${l}\n`) }
    d.stdout.on('data', stamp); d.stderr.on('data', stamp); d.on('exit', () => out.end())
    d.unref()
    this.daemons = [...(this.daemons ?? []), d.pid]
    this.dpid = d.pid
    fs.appendFileSync(`${this.root}/pids`, `${d.pid}\n`)
  }
  // The window a mockup's pictures need (window.cjs); ended with the rest of the instance, by its folder.
  window() {
    const log = fs.openSync(`${this.root}/app.log`, 'a')
    spawn(ELECTRON, [`${HERE}/window.cjs`, this.data], { env: this.env, detached: true, stdio: ['ignore', log, log], cwd: this.home }).unref()
  }
  async up() {
    fs.rmSync(this.root, { recursive: true, force: true })
    fs.mkdirSync(`${this.home}/Library`, { recursive: true }); fs.mkdirSync(this.data, { recursive: true, mode: 0o700 }); fs.mkdirSync(`${this.root}/bin`)
    if (KEYCHAINS) fs.symlinkSync(KEYCHAINS, `${this.home}/Library/Keychains`)
    if (fs.existsSync(`${SIGNED}/.claude/.credentials.json`)) { fs.mkdirSync(`${this.home}/.claude`, { recursive: true }); fs.symlinkSync(`${SIGNED}/.claude/.credentials.json`, `${this.home}/.claude/.credentials.json`) }
    if (OC_HOME) { fs.mkdirSync(`${this.home}/.local/share`, { recursive: true }); fs.symlinkSync(`${OC_HOME}/.local/share/opencode`, `${this.home}/.local/share/opencode`) }
    // A local model (OC_MODEL=ollama/<name>, `ollama serve` running) needs no login, only its provider.
    if (MODEL.opencode?.startsWith('ollama/')) { const m = MODEL.opencode.slice(7); fs.mkdirSync(`${this.home}/.config/opencode`, { recursive: true }); fs.writeFileSync(`${this.home}/.config/opencode/opencode.json`, JSON.stringify({ provider: { ollama: { npm: '@ai-sdk/openai-compatible', name: 'Ollama', options: { baseURL: 'http://127.0.0.1:11434/v1' }, models: { [m]: { name: m, limit: { context: 131072, output: 16384 } } } } } })) }
    fs.writeFileSync(`${this.root}/bin/codex`, `#!/bin/sh\nexport CODEX_HOME=${q(CODEX_HOME)}\nexec ${q(CODEX)} "$@"\n`, { mode: 0o755 })
    this.daemon()
    for (let i = 0; i < 50 && !fs.existsSync(`${this.data}/daemon.sock`); i++) await sleep(200)
    this.b(['settings', 'agent-path', 'codex', `${this.root}/bin/codex`]); this.b(['settings', 'agent-path', 'claude', CLAUDE])
    if (OC_HOME) this.b(['settings', 'agent-path', 'opencode', OPENCODE])
    for (let i = 0; i < 20; i++) {
      this.b(['agents'], 180000)
      const g = this.b(['models', '--fresh'], 180000).out.groups ?? []
      const has = (p) => g.find((x) => x.provider === p)?.models?.length > 0
      if (has('claude') && has('codex') && (this.agent !== 'opencode' || has('opencode'))) break
      await sleep(5000)
    }
    const set = this.b(['routing', 'set', JSON.stringify(routing(this.agent))]).out
    if (!set.ok) throw new Error(`routing: ${set.message ?? set.error}`)
    this.routing = set.jobs
  }
  repo(name, setup) {
    const dir = `${this.home}/${name}`
    fs.mkdirSync(dir, { recursive: true })
    setup?.(dir)
    git(dir, 'init -q -b main'); git(dir, 'config user.email owner@example.invalid'); git(dir, 'config user.name Owner')
    git(dir, 'add -A'); git(dir, 'commit -qm chore:start --allow-empty')
    return dir
  }
  project(dir) {
    const p = this.b(['projects', 'add', dir]).out.project
    this.b(['projects', 'set', p.id, '--trusted', 'true'])
    return p.id
  }
  procs() { return tree([...(this.daemons ?? []), ...ps().filter((p) => p.cmd.includes(this.root)).map((p) => p.pid)]) }
  async down() {
    for (const s of this.sessions()) this.b(['stop', s], 20000)
    await sleep(2000)
    // Stray work left by a worker (a `sleep 900` reparented away) is found by its folder.
    const strays = ps().filter((p) => /^(sleep|sh|bash|zsh|python[\d.]*|node)\b/i.test(p.cmd.split('/').at(-1)) && cwdOf(p.pid).includes(this.root))
    for (const p of [...this.procs(), ...strays]) { try { process.kill(p.pid, 'SIGKILL') } catch {} }
    for (let i = 0; i < 20 && this.procs().length; i++) await sleep(250)
  }
  sessions() { const d = `${this.data}/sessions`; return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => !f.startsWith('.')) : [] }
  // A lead's workers, all depths (reviewers and mockup workers included).
  workers(id) {
    const out = []
    const walk = (s) => { const d = `${this.data}/sessions/${s}/workers`; if (!fs.existsSync(d)) return; for (const f of fs.readdirSync(d).filter((f) => f.endsWith('.json'))) { const w = f.slice(0, -5); if (out.some((x) => x.wid === w)) continue; let rec = {}; try { rec = JSON.parse(fs.readFileSync(`${d}/${f}`, 'utf8')) } catch {} out.push({ wid: w, parent: s, ...rec }); walk(w) } }
    walk(id)
    return out
  }
  state(id) { return this.b(['status', id]).out.state }
  thread(id) { return this.b(['thread', id]).out }
}

export function git(dir, args) { return (spawnSync('git', ['-C', dir, ...args.split(' ')], { encoding: 'utf8' }).stdout ?? '').trim() }
export const sh = (cmd, cwd) => spawnSync('/bin/sh', ['-c', cmd], { cwd, encoding: 'utf8', timeout: 60000 })

// One sample's context: the lead, its owner's words, cards answered, replies kept.
export class Sample {
  constructor(sc, agent, k) {
    this.sc = sc; this.agent = agent; this.k = k
    this.name = `${sc.id}-${agent}-${k}`
    this.lead = `${sc.id}-${agent}-${k}`
    this.said = []; this.cards = []; this.keys = []; this.marks = []; this.notes = []
    this.n = 0
  }
  get x() { return this.inst }
  mark(what, extra = {}) { this.marks.push({ what, at: now(), ...extra }) }
  note(s) { this.notes.push(s); log({ sample: this.name, note: s }) }
  cid(p = 'o') { return `${p}-${this.lead}-${this.n++}` }
  async start(text, { level = 'auto', project, model, effort = 'high' } = {}) {
    const cid = this.cid()
    this.said.push({ cid, text, at: now(), how: 'start' })
    const r = this.inst.b(['start', this.lead, '--backend', this.agent, '--project', project ?? this.project, '--level', level, '--model', model ?? MODEL[this.agent], ...(this.agent === 'opencode' ? [] : ['--effort', effort]), '--text', text, '--cid', cid]).out
    log({ sample: this.name, owner: text.slice(0, 120), ok: r.ok, error: r.error })
    if (!r.ok) throw new Error(`start: ${r.error}`)
    return cid
  }
  // Enter (queued until the turn ends) or ⌘Enter (`--steer`, now).
  say(text, { steer = false, to, backend } = {}) {
    const cid = this.cid()
    const at = now()
    const r = this.inst.b(['send', to ?? this.lead, text, '--cid', cid, ...(steer ? ['--steer'] : []), ...(backend ? ['--backend', backend] : [])]).out
    this.said.push({ cid, text, at, how: steer ? 'now' : 'enter', to: to ?? this.lead, result: r.result, ok: r.ok, ...(r.ok ? {} : { error: r.error, why: r.message ?? r.why }), ...(backend ? { backend } : {}) })
    log({ sample: this.name, owner: text.slice(0, 120), steer, result: r.result ?? r.error })
    return cid
  }
  // Settled: not working twice 8 s apart, so a worker's result has its chance to start a turn.
  async settle(ms = 10 * 60000, id = this.lead) {
    const t = now(); let calm = 0, st, n = 0
    while (now() - t < ms) {
      // Guard: a session renewing again and again (past 5 renewals) ends the sample before it burns money.
      if (n++ % 8 === 7) for (const sid of this.inst.sessions()) { const k = (this.inst.thread(sid).turns ?? []).filter((x) => x.summary || String(x.id).startsWith('rb-')).length; if (k > 10) throw new Error(`renewal loop in ${sid}: ${k} renewals`) }
      st = this.inst.state(id)
      calm = st && !BUSY.has(st) ? calm + 1 : 0
      if (calm >= 2) return st
      await sleep(8000)
    }
    this.note(`settle timed out after ${ms / 1000}s in ${st}`)
    return st
  }
  // The lead's open cards: each answered once, by the scenario's rule or a go-ahead.
  async cardsOnce(answer) {
    const items = this.inst.b(['read', this.lead]).all.filter((i) => ['approval', 'question', 'plan'].includes(i.kind) && i.id && !this.cards.some((c) => c.id === i.id))
    // Held cards (the mockup offer) don't block the turn and aren't in `read`: from the thread.
    for (const q of this.inst.thread(this.lead).questions ?? []) if (q.held && !this.cards.some((c) => c.id === q.id) && !items.some((i) => i.id === q.id)) items.push({ id: q.id, kind: 'question', request: q, held: true })
    for (const q of items) {
      const th = this.inst.thread(this.lead).items ?? []
      const before = th.filter((i) => i.kind === 'message').map((i) => `${i.role === 'user' ? 'Owner' : 'Agent'}: ${i.text}`).join('\n\n').slice(-6000)
      const decided = answer?.(q) ?? (q.held ? [q.request?.offer?.skip ?? 'Skip, build it'] : q.kind === 'question' ? Array(q.request?.items?.length || 1).fill('Go ahead, use your own judgment.') : 'allow')
      const r = this.inst.b(['answer', this.lead, q.id, ...(Array.isArray(decided) ? ['--answers', JSON.stringify(decided)] : [decided])]).out
      this.cards.push({ id: q.id, kind: q.kind, request: q.request ?? q, before, answered: decided, ok: !!r.ok, error: r.error, at: now() })
      log({ sample: this.name, card: q.kind, ok: r.ok })
    }
    return items.length
  }
  // Until the lead and its workers are quiet: cards answered, workers' ends delivered, settled again.
  // Until the turn a message opened has begun (its id is the turn's), so a quick settle can't miss it.
  async begun(cid, ms = 90000) {
    const t = now()
    while (now() - t < ms) { if ((this.inst.thread(this.lead).turns ?? []).some((x) => x.id === cid) || BUSY.has(this.inst.state(this.lead))) return true; await sleep(3000) }
    this.note(`no turn for ${cid} after ${ms / 1000}s`); return false
  }
  // The usage limit, as the thread shows it: such a sample is kept apart and run again later.
  limited() { return (this.inst.thread(this.lead).items ?? []).some((i) => i.kind === 'switch' && i.reason === 'usage-limit') }
  async done({ ms = 20 * 60000, answer, workers = true } = {}) {
    const t = now()
    const last = this.said.at(-1)
    if (last && last.how !== 'now' && now() - last.at < 90000) await this.begun(last.cid)
    let st = await this.settle(ms)
    while (now() - t < ms) {
      // Any open card, whatever the lead's state: an offer card can stay up after its turn ends.
      if (await this.cardsOnce(answer)) { if (st !== 'waiting_answer') await this.begun('', 60000); st = await this.settle(ms - (now() - t)); continue }
      const busy = workers ? this.inst.workers(this.lead).filter((w) => { const s = this.inst.state(w.wid); return s && (BUSY.has(s) || s === 'waiting_answer') }) : []
      if (!busy.length) { await sleep(10000); st = await this.settle(ms - (now() - t)); if (st !== 'waiting_answer') break; continue }
      await sleep(10000)
      st = this.inst.state(this.lead)
      if (BUSY.has(st)) st = await this.settle(ms - (now() - t))
    }
    if (now() - t >= ms) this.note(`done() hit its ${ms / 60000} min limit`)
    return st
  }
  replies(id = this.lead) { return (this.inst.thread(id).items ?? []).filter((i) => i.kind === 'message' && i.role === 'assistant' && i.text?.trim()) }
  reply() { return this.replies().at(-1)?.text ?? '' }
  // Ask, wait, and keep the answer key taken from the instance's own state at question time (T1-T3, T7).
  async ask(text, keys, opts = {}) {
    const k = typeof keys === 'function' ? await keys() : keys
    const cid = this.say(text, opts)
    await this.done(opts)
    const r = this.replies(); const own = r.filter((i) => i.turnId === cid)
    const reply = (own.length ? own : r.filter((i) => i.sentAt >= this.said.at(-1).at)).map((i) => i.text).join('\n\n') || '(no reply)'
    this.keys.push({ cid, q: text, keys: k, reply })
    return reply
  }
  tools(ids = [this.lead, ...this.inst.workers(this.lead).map((w) => w.wid)]) {
    return ids.flatMap((id) => (this.inst.thread(id).items ?? []).filter((i) => i.kind === 'tool').map((i) => ({ ...i, sid: id })))
  }
  leadCwd() { try { return JSON.parse(fs.readFileSync(`${this.inst.data}/sessions/${this.lead}/session.json`, 'utf8')).cwd } catch { return this.repo } }
}

// Everything a sample leaves for measure.py and the graders, copied out of the instance.
function keep(s, result) {
  const out = `${RAW}/${s.name}`
  fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true })
  const inst = s.inst
  const sessions = inst.sessions()
  const threads = {}
  for (const id of sessions) {
    threads[id] = inst.thread(id)
    const d = `${inst.data}/sessions/${id}`
    fs.mkdirSync(`${out}/sessions/${id}`, { recursive: true })
    for (const f of ['log', 'session.json']) if (fs.existsSync(`${d}/${f}`)) fs.copyFileSync(`${d}/${f}`, `${out}/sessions/${id}/${f}`)
    for (const sub of ['workers', 'board']) if (fs.existsSync(`${d}/${sub}`)) fs.cpSync(`${d}/${sub}`, `${out}/sessions/${id}/${sub}`, { recursive: true })
  }
  fs.writeFileSync(`${out}/threads.json`, JSON.stringify(threads))
  for (const f of ['routing.json', 'settings.json']) if (fs.existsSync(`${inst.data}/${f}`)) fs.copyFileSync(`${inst.data}/${f}`, `${out}/${f}`)
  for (const f of ['daemon.log', 'app.log']) if (fs.existsSync(`${inst.root}/${f}`)) fs.copyFileSync(`${inst.root}/${f}`, `${out}/${f}`)
  fs.writeFileSync(`${out}/routing-results.json`, JSON.stringify(inst.b(['routing', 'results']).out))
  const lead = threads[s.lead]?.items ?? []
  // Every final reply of the lead with the message it answers (graded for readability), every card it opened (graded: was it needed).
  const finals = []
  let asked = ''
  for (const i of lead) {
    if (i.kind === 'message' && i.role === 'user') asked = i.text
    if (i.kind === 'message' && i.role === 'assistant' && i.final && i.text?.trim()) finals.push({ id: i.id, asked, reply: i.text })
  }
  const limited = s.limited?.() || s.inst.workers(s.lead).some((w) => (inst.thread(w.wid).items ?? []).some((i) => i.kind === 'switch' && i.reason === 'usage-limit'))
  if (limited) result = { ...result, limited: true }
  const sample = { name: s.name, scenario: s.sc.id, title: s.sc.title, points: s.sc.points, agent: s.agent, k: s.k, lead: s.lead, data: inst.data, root: inst.root,
    began: s.began, ended: now(), routing: routing(s.agent), said: s.said, cards: s.cards, keys: s.keys, marks: s.marks, notes: s.notes, finals, ...result }
  fs.writeFileSync(`${out}/sample.json`, JSON.stringify(sample, null, 1))
  scrub(out)
  return sample
}

// Saved files may be published: the owner's home folder becomes ~ and their user name `user`, as they're saved.
const ME = os.userInfo()
const clean = (t) => t.replaceAll(ME.homedir, '~').replace(new RegExp(`(?<![\\w.-])${ME.username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), 'user')
function scrub(dir) {
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    const p = `${dir}/${f}`
    if (!fs.statSync(p).isFile()) continue
    const t = fs.readFileSync(p, 'utf8'), c = clean(t)
    if (c !== t && !t.includes('\0')) fs.writeFileSync(p, c)
  }
}

// Heat rule: wait while the 1-minute load is over the number of cores.
async function heat() { for (;;) { const l = os.loadavg()[0]; if (l <= os.cpus().length) return; log({ heat: l }); await sleep(60000) } }

async function runSample(sc, agent, k) {
  const s = new Sample(sc, agent, k)
  await heat()
  s.inst = new Instance(s.name, agent, sc.env?.(agent) ?? {})
  s.began = now()
  let result
  try {
    await s.inst.up()
    if (agent === 'claude' || sc.needsClaude) {
      const c = (s.inst.b(['accounts']).out.agents ?? []).find((a) => a.name === 'claude')?.accounts?.list?.[0]
      if (c?.limited_until && c.limited_until > now()) throw Object.assign(new Error(`claude limited until ${new Date(c.limited_until).toISOString()}`), { deferred: true })
    }
    if (sc.window) s.inst.window()
    if (sc.repo !== false) { s.repo = s.inst.repo('app', sc.setup); s.project = s.inst.project(s.repo) }
    log({ sample: s.name, up: true })
    result = await sc.run(s)
  } catch (e) {
    if (e?.deferred) { log({ sample: s.name, deferred: e.message }); await s.inst.down(); fs.rmSync(s.inst.root, { recursive: true, force: true }); return skip(s, `usage limit: ${e.message}`) }
    result = { pass: false, error: String(e?.stack ?? e).slice(0, 2000) }
    log({ sample: s.name, error: String(e).slice(0, 300) })
  }
  let sample
  try { sample = keep(s, result) } catch (e) { log({ sample: s.name, keepError: String(e) }) }
  await s.inst.down()
  if (process.env.KEEP !== '1') fs.rmSync(s.inst.root, { recursive: true, force: true })
  log({ sample: s.name, pass: result?.pass, check: result?.check })
  return sample
}

// A sample counts as run unless it's missing, skipped, or the usage limit cut it (those run again).
const done = (d) => { try { const j = JSON.parse(fs.readFileSync(`${d}/sample.json`, 'utf8')); return !j.limited && !j.skipped } catch { return false } }
// A sample not run is still written down, with why, so the report counts it.
function skip(s, why) {
  const out = `${RAW}/${s.name}`
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(`${out}/sample.json`, JSON.stringify({ name: s.name, scenario: s.sc.id, agent: s.agent, k: s.k, skipped: why }, null, 1))
  return null
}

async function main() {
  const agents = Object.keys(MODEL).filter((a) => a !== 'fake')
  const optIn = (process.env.BENCH_OPT_IN ?? '').split(',').filter(Boolean)
  const n = +(process.env.SAMPLES ?? 1)
  const pick = []
  const from = 0
  const scen = []
  for (const f of fs.readdirSync(`${HERE}/scenarios`).filter((f) => f.endsWith('.mjs')).sort()) scen.push(...(await import(`${HERE}/scenarios/${f}`)).default)
  const jobs = []
  for (const sc of scen.filter((c) => !pick.length || pick.includes(c.id)))
    for (const agent of agents.filter((a) => !sc.agents || sc.agents.includes(a)))
      for (let k = from; k < (sc.k1 ? Math.min(1, n) : n); k++)
        if (sc.optIn && !optIn.includes(sc.optIn)) skip(new Sample(sc, agent, k), `opt-in: set BENCH_OPT_IN=${sc.optIn}`)
        else if (sc.window && !ELECTRON) skip(new Sample(sc, agent, k), 'needs Electron: run `pnpm install` in the checkout')
        else if (!done(`${RAW}/${sc.id}-${agent}-${k}`)) jobs.push([sc, agent, k])
  log({ jobs: jobs.map(([sc, a, k]) => `${sc.id}-${a}-${k}`) })
  const par = +(process.env.PAR ?? 3)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(par, jobs.length) }, async () => { while (next < jobs.length) { const j = jobs[next++]; await runSample(...j) } }))
}

if (import.meta.main) main().catch((e) => { console.error(e); process.exit(1) })
