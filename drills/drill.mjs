#!/usr/bin/env node
// One re-runnable drill command for the foundation. It drives only the `brigadier` CLI, the
// daemon's socket and the kernel (signals, ps), never the host's internals, so it sees what any
// client sees.
//
//   BIN=<dir with brigadier, brigadier-host, brigadier-fake, brigadier-procs, brigadierd> node drills/drill.mjs <drill> [minutes]
//   drills: killloop, hang, procs, detach, catalogue, scale, sleep, sleepprep, sleepcheck, clock, rebirth, skeleton, standing, handoff, summary, peers, rewindfiles, speed, agentcheck, npmfind, ghlogins, noidentity, consoles, gateway, inherit, asks, askslead, continuity, longhaul, state, draw, device, devicesgo, quitall, l2, switchpick, failstart
//   killloop: BUILDS=<dir>:<dir> (; on Windows) rotates in more builds; OLD_BIN=<dir> adds hosts and the first
//   daemon from a previous release's code.
//
// Every child runs in a home of its own, never the owner's (home.mjs). Real CLIs (REAL, AGENTS) must be signed in
// in it: HOME=<scratch, outside the owner's>.
//
// Results print as JSON lines; the last line is the summary. Scratch lives under $DRILL_ROOT
// (default /tmp/brigadier-drill, or under the system's temp folder off macOS) and is removed at the end unless KEEP=1.

import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { isolate } from './home.mjs'
import { drop, made, make } from './made.mjs'
import { orca, orcaBeside, t3, t3Samples, transcripts } from './rivals.mjs'

const WIN = process.platform === 'win32'
const EXE = WIN ? '.exe' : ''
const MAC = process.platform === 'darwin'
// Paths with / on Windows too, so the drill's matches read the same on every system.
let BIN = process.env.BIN && (WIN ? path.resolve(process.env.BIN).replaceAll('\\', '/') : path.resolve(process.env.BIN))
// macOS keeps /tmp: its os.tmpdir() is a long per-user folder, which would change socket paths and results.
const TMP = process.platform === 'darwin' ? '/tmp' : fs.realpathSync.native(os.tmpdir()).replaceAll('\\', '/')
const ROOT = process.env.DRILL_ROOT ? (WIN ? path.resolve(process.env.DRILL_ROOT).replaceAll('\\', '/') : process.env.DRILL_ROOT) : `${TMP}/brigadier-drill`
const BUILDS = (process.env.BUILDS ?? '').split(path.delimiter).filter(Boolean) // extra build dirs to rotate in
const OWNER_BIN = 'brigadier-host'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => Date.now()
// What a drill prints and keeps may be published: the owner's home folder is written as ~ and their user name as
// `user`, as it's written. From the account, not HOME, which the bench points at a home of its own.
const ME = os.userInfo()
const clean = (t) => t.replaceAll(ME.homedir, '~').replace(new RegExp(`(?<![\\w.-])${ME.username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`, 'g'), 'user')
const log = (o) => console.log(clean(JSON.stringify(o)))
let DATA = ''
// A session's worktree, from the record the app keeps of it, as its folder differs by system.
const wtPath = (id, data = DATA) => { const j = `${data}/sessions/${id}/worktree.json`; return fs.existsSync(j) ? JSON.parse(fs.readFileSync(j, 'utf8')).path : `${data}/sessions/${id}/worktree` }
// Codex's rollouts, for `standing`: where AGENT_PATHS's wrapper keeps them.
const ROLLOUTS = process.env.CODEX_HOME ?? ''
const HOME_MADE = isolate(ROOT)

// Ms this run has waited on CLIs the system couldn't start, up to 30 s (O135, proposed).
let notStarted = 0
function cli(args, env = {}, timeout = 30000) {
  const t = performance.now()
  const run = () => spawnSync(`${BIN}/brigadier`, args, { env: { ...process.env, BRIGADIER_DATA: DATA, ...env }, encoding: 'utf8', timeout, maxBuffer: 1 << 30 })
  let r = run()
  // STATUS_DLL_INIT_FAILED (c0000142): a DLL's init failed before main, so nothing ran and a retry can't
  // double anything. CI runners have stopped starting any process for a while at the end of a killloop
  // (O135 D205, proposed).
  while (r.status >>> 0 === 3221225794 && notStarted < 30000) {
    log({ cli_not_started: args.slice(0, 2), status: 'c0000142' })
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
    notStarted += 1000
    r = run()
  }
  const ms = performance.now() - t
  const lines = (r.stdout ?? '').trim().split('\n').filter(Boolean)
  const parsed = lines.map((l) => { try { return JSON.parse(l) } catch { return { raw: l } } })
  return { ms, out: parsed.at(-1) ?? { ok: false, error: r.stderr || `exit ${r.status}` }, all: parsed }
}

// The same without waiting, for drills that drive several sessions at once: its last line, or why none.
const cliAsync = (args, env = {}) => new Promise((res) => {
  const c = spawn(`${BIN}/brigadier`, args, { env: { ...process.env, BRIGADIER_DATA: DATA, ...env }, stdio: ['ignore', 'pipe', 'ignore'] })
  let text = ''
  c.stdout.on('data', (d) => { text += d })
  c.on('close', (code) => { try { res(JSON.parse(text.trim().split('\n').at(-1))) } catch { res({ ok: false, error: `exit ${code}` }) } })
})

const status = (ids) => Object.fromEntries(cli(['status', ...ids]).all.map((s) => [s.id, s]))
// Worker `wid`'s results in its lead's log, each its own { origin, text }. Results ready together go as one message:
// its origin names the first, a note after it each other, and its text holds a part per worker.
function resultsOf(items, wid) {
  const is = (i) => i.kind === 'input' && String(i.origin ?? '').startsWith('result:')
  return items.flatMap((m, at) => {
    if (!is(m)) return []
    const next = items.findIndex((i, n) => n > at && is(i))
    const notes = items.slice(at + 1, next < 0 ? undefined : next).filter((i) => i.event === 'worker' && i.phase === 'result')
    const named = [m.origin, ...notes.map((i) => `result:${i.result}`)], origin = named.find((o) => o.split(':')[2] === wid)
    const lines = (m.text ?? '').split('\n'), heads = named.map((o) => lines.findIndex((l) => l.startsWith('Worker ') && l.includes(` (${o.split(':')[2]})`)))
    const from = heads[named.indexOf(origin)]
    // Named and in the text, both: else it's missing.
    return origin && from >= 0 ? [{ origin, text: lines.slice(from, Math.min(...heads.filter((h) => h > from), lines.length)).join('\n') }] : []
  })
}
const statusAll = () => Object.fromEntries(cli(['status', '--all']).all.map((s) => [s.id, s]))

// Windows' command lines as the matches below expect them: / for \\, no quotes, no .exe.
const unwin = (c) => c.replaceAll('\\', '/').replaceAll('"', '').replace(/\.exe(?=\s|$)/gi, '')
function ps() {
  if (WIN) {
    // One snapshot on Windows: start_us and command line read from the same process handle, so a newly
    // spawned process never arrives without a start_us [D97 D100].
    const r = spawnSync(`${BIN}/brigadier-procs`, ['ps'], { encoding: 'utf8', maxBuffer: 1 << 26 })
    return r.stdout.trim().split('\n').map((l) => {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)
      const q = m?.[6].match(/^"([^"]*)"|^\S*/)
      return m && { pid: +m[1], start_us: +m[4] || undefined, pgid: +m[2], ppid: +m[3], stat: m[5], cmd: unwin(m[6]), prog: unwin(q[1] ?? q[0]) }
    }).filter(Boolean)
  }
  // Read identities before arguments: a pid reused during the snapshot then fails the signal check.
  const starts = JSON.parse(spawnSync(`${BIN}/brigadier-procs`, [], { encoding: 'utf8' }).stdout)
  const r = spawnSync('ps', [process.platform === 'linux' ? '-eo' : '-axo', 'pid=,pgid=,ppid=,stat=,command='], { encoding: 'utf8' })
  return r.stdout.trim().split('\n').map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)
    const q = m?.[5].match(/^"([^"]*)"|^\S*/)
    return m && { pid: +m[1], start_us: starts[m[1]], pgid: +m[2], ppid: +m[3], stat: m[4], cmd: m[5], prog: q[0] }
  }).filter(Boolean)
}
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
// Whether there was one to kill.
const kill = (p, sig = 'SIGKILL') => {
  const ok = !!p?.start_us && spawnSync(`${BIN}/brigadier-procs`, [String(p.pid), String(p.start_us), sig], { encoding: 'utf8' }).stdout?.trim() === 'true'
  if (!ok) log({ skipped_pid: p?.pid, reason: p?.start_us ? 'process gone or start time changed; not signalled' : 'no recorded start time; not signalled' })
  return ok
}
const record = (pid) => ps().find((p) => p.pid === pid)
// A host gone from its pid: none alive there, or one that started at another time, since Windows reuses
// pids quickly. A start missing on either side proves nothing, so the wait goes on [D97 D100, O135 D205].
const unsure = new Set()
function hostGone(h) {
  if (!alive(h?.pid)) return true
  const start = record(h.pid)?.start_us
  if (h.start_us > 0 && start > 0) return start !== h.start_us
  if (!unsure.has(h.pid)) log({ host_identity_unknown: h.pid, recorded: h.start_us ?? null, now: start ?? null })
  unsure.add(h.pid)
  return false
}
// Every process running `sleep n`, whatever group or job it is in: what left them shows here.
const sleeps = (n) => ps().filter((p) => new RegExp(`(^|/)sleep ${n}$`).test(p.cmd)).length
const ownerPid = (id) => cli(['owner', id]).out.pid
const owner = (id) => record(ownerPid(id))
// Leftovers of this run: its own data folder or its own binaries, never a shell or this script.
const mine = (all = ps()) => all.filter((p) => (p.cmd.includes(`${DATA}/`) || p.cmd.endsWith(DATA) || p.cmd.startsWith(`${BIN}/`)) && !/drill\.mjs/.test(p.cmd) && !/(zsh|bash|node)\b/.test(p.prog))
// The only ones it kills: its own children, those naming its data folder, and theirs, each a parent's
// child only if started after it [D97 D100]. One only from BIN, as a live install's, is never killed.
function startedHere(all) {
  const by = new Map(all.map((p) => [p.pid, p]))
  const ours = (p, n = 0) => !!p && n < 64 && (p.ppid === process.pid || p.cmd.includes(`${DATA}/`) || p.cmd.endsWith(DATA)
    || (by.get(p.ppid)?.start_us <= p.start_us && ours(by.get(p.ppid), n + 1)))
  return ours
}
const agentsOf = (id) => ps().filter((p) => p.cmd.includes('brigadier-fake agent') && p.cmd.includes(`${DATA}/sessions/${id}/fake`))

// The fake agent's ledger: ground truth kept outside Brigadier.
function ledger(name = 'ledger') {
  const lines = fs.existsSync(`${DATA}/${name}`) ? fs.readFileSync(`${DATA}/${name}`, 'utf8').trim().split('\n') : []
  const recv = {}, starts = {}, children = {}, done = new Map()
  for (const l of lines) {
    const p = l.split(' ')
    if (p[0] === 'recv') recv[p[2]] = (recv[p[2]] ?? 0) + 1
    if (p[0] === 'start') starts[p[2]] = (starts[p[2]] ?? 0) + 1
    if (p[0] === 'child') children[p[2]] = { sid: p[1], ends: +p[3], start_us: p[4]?.startsWith('start_us=') ? +p[4].slice(9) : undefined }
    if (p[0] === 'child_done') done.set(p[1], +p[2])
  }
  return { recv, starts, children, done }
}

function freshData(name) {
  DATA = `${ROOT}/${name}`
  stopAll()
  make(DATA)
}

// Cargo where PATH has it (rustup's, a package manager's), else rustup's default under the home.
const CARGO = (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, `cargo${EXE}`)).find((f) => fs.existsSync(f)) ?? `${process.env.HOME}/.cargo/bin/cargo${EXE}`

function fakeOpts(ledgerName = 'ledger') {
  return ['--opt', `FAKE_LEDGER=${DATA}/${ledgerName}`, '--opt', `FAKE_CARGO=${CARGO}`, '--opt', `FAKE_CARGO_MANIFEST=${process.env.CARGO_MANIFEST ?? ''}`]
}

function startFake(id, extra = [], env = {}, ledgerName) {
  return cli(['start', id, '--backend', 'fake', '--cwd', TMP, ...fakeOpts(ledgerName), ...extra], env).out
}

// A fixture's shell line: one that fails is the drill's failure, not the product's.
function must(line, cwd) {
  const r = spawnSync('sh', ['-c', line], { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${r.stderr.trim().slice(-300)} (exit ${r.status}, from: ${line.slice(0, 80)})`)
}
// A new repository with an identity of its own, whatever the home has: its agents commit too.
const GIT_INIT = 'git init -q -b main && git config user.email drill@example.invalid && git config user.name drill'

function gitRepo(name) {
  const dir = `${ROOT}/repo-${name}`
  make(dir)
  must(`${GIT_INIT} && echo hi > a.txt && git add . && git commit -qm init`, dir)
  return dir
}

let cidN = 0
const cid = (p = 'k') => `${p}${now().toString(36)}${(cidN++).toString(36)}`

async function waitFor(fn, ms, step = 100) {
  const t = now()
  while (now() - t < ms) {
    const v = fn()
    if (v) return { ok: true, ms: now() - t, v }
    await sleep(step)
  }
  return { ok: false, ms: now() - t }
}

// The daemon, run against this drill's data folder. Every one started is killed at the end, since
// a new one may have replaced the old or left on its own.
let daemons = []
// On Linux with a systemd user manager the daemon runs as a user service, as the app starts it, and a
// kill is a stop of its unit; BRIGADIER_SYSTEMD=0 runs it plain, as elsewhere (proposed).
const UNITS = process.platform === 'linux' && process.env.BRIGADIER_SYSTEMD !== '0' && fs.existsSync(`${process.env.XDG_RUNTIME_DIR}/systemd/private`)
const unitEnv = [] // per unit start: the daemon got this drill's HOME and data folder
const systemctl = (...a) => spawnSync('systemctl', ['--user', ...a], { encoding: 'utf8' }).stdout.trim()
// When our own child started: read again for up to a second, as a busy Mac may not list a new one at once.
function startOf(d) {
  for (let i = 0; i < 20; i++) {
    const start = record(d.pid)?.start_us
    if (start || !d.pid) return start
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
  }
}
function startDaemon(bin = BIN) {
  // macOS's as the install's launchd job has it (proposed, O134).
  const env = { ...process.env, BRIGADIER_DATA: DATA, ...(process.platform === 'darwin' && { MallocLargeCache: '0' }) }
  if (!UNITS) {
    // Its stderr kept in the data folder, as the app's launch keeps it: what `retryLoops` reads.
    const log_ = fs.openSync(`${DATA}/daemon.log`, 'a')
    let d
    try { d = spawn(`${bin}/brigadierd`, [], { env, detached: true, stdio: ['ignore', 'ignore', log_] }) } finally { fs.closeSync(log_) }
    d.unref()
    d.start_us = startOf(d)
    return daemons.push(d)
  }
  // Its pid too: two drills started in one millisecond would ask for one name, and the second gets no daemon.
  const unit = `brigadier-drill-${cid('d')}-${process.pid}.service`
  const set = Object.entries(env).filter(([k, v]) => !/[\x00-\x08\x0b-\x1f\x7f]/.test(k + v)).map(([k, v]) => `--setenv=${k}=${v}`)
  spawnSync('systemd-run', ['--user', '--quiet', '--collect', '--service-type=exec', `--unit=${unit}`, `--property=StandardError=append:${DATA}/daemon.log`, ...set, '--', `${bin}/brigadierd`])
  const pid = +systemctl('show', unit, '-p', 'MainPID', '--value') || 0
  // Its environment as the daemon got it, not as asked for.
  // One that left at once (an equal build already serves) may be gone, or a zombie with none, before
  // it's read, and isn't checked.
  let raw = ''
  try { raw = pid ? fs.readFileSync(`/proc/${pid}/environ`, 'utf8') : '' } catch {}
  const got = Object.fromEntries(raw.split('\0').map((l) => l.split(/=(.*)/s)))
  if (raw) unitEnv.push(got.HOME === env.HOME && got.BRIGADIER_DATA === DATA)
  daemons.push({ unit, pid, get exitCode() { return pid && alive(pid) ? null : 0 } })
}
function stopDaemon() {
  const hit = daemons.map((d) => d.unit ? systemctl('is-active', d.unit) === 'active' && spawnSync('systemctl', ['--user', 'stop', d.unit]).status === 0 : kill(d)).includes(true)
  daemons = []
  return hit
}
process.on('exit', stopDaemon) // a drill that threw part way too
// The daemon's socket, or on Windows its pipe, named by the data folder's path as given (proposed, port.md).
const daemonAddr = () => WIN ? `\\\\.\\pipe\\brigadier-${crypto.createHash('sha256').update(DATA).digest('hex').slice(0, 16)}-daemon` : `${DATA}/daemon.sock`
// The running daemon's first frame (hello or refusal): its pid and build number.
function daemonHello(ms = 2000) {
  return new Promise((resolve) => {
    const s = net.connect(daemonAddr())
    const done = (v) => { clearTimeout(timer); s.destroy(); resolve(v) }
    const timer = setTimeout(() => done(null), ms)
    s.on('error', () => done(null))
    s.on('connect', () => { const v = Buffer.alloc(4); v.writeUInt32BE(4); s.write(v) })
    let buf = Buffer.alloc(0)
    s.on('data', (c) => {
      buf = Buffer.concat([buf, c])
      if (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) done(JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0))))
    })
  })
}
const ownerJson = (id) => { try { return { ...JSON.parse(fs.readFileSync(`${DATA}/sessions/${id}/owner.json`, 'utf8')), mtime: fs.statSync(`${DATA}/sessions/${id}/owner.json`).mtimeMs } } catch { return {} } }
// One request on a fresh daemon connection: the reply, or null if nothing answers in time.
function daemonCall(request, ms = 3000) {
  return new Promise((resolve) => {
    const s = net.connect(daemonAddr())
    let buf = Buffer.alloc(0)
    const done = (v) => { clearTimeout(timer); s.destroy(); resolve(v) }
    const timer = setTimeout(() => done(null), ms)
    const frame = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]) }
    s.on('error', () => done(null))
    s.on('connect', () => { const v = Buffer.alloc(4); v.writeUInt32BE(4); s.write(v) })
    s.on('data', (c) => {
      buf = Buffer.concat([buf, c])
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
        const m = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)))
        buf = buf.subarray(4 + buf.readUInt32BE(0))
        if (m.status === 'running') s.write(frame({ id: 1, ...request }))
        else if (m.re === 1) done(m)
      }
    })
  })
}
// The daemon's list as sorted "id title" lines, retried until it answers.
async function daemonList(ms) {
  const t = now()
  while (now() - t < ms) {
    const m = await daemonCall({ op: 'subscribe' }, 1000)
    if (m?.rows) return { ms: now() - t, ids: m.rows.map((r) => `${r.id} ${r.title}`).sort() }
    await sleep(25)
  }
  return null
}

function stopAll() {
  if (!DATA || !made(DATA) || !fs.existsSync(`${DATA}/sessions`)) return
  for (const id of fs.readdirSync(`${DATA}/sessions`)) cli(['stop', id], {}, 15000)
  for (const id of fs.readdirSync(`${DATA}/sessions`)) cli(['delete', id], {}, 15000)
}

function cleanup() {
  stopDaemon()
  stopAll()
  // Give exiting processes a moment before calling them leftovers.
  for (let i = 0; i < 30 && mine().length; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  // Tool processes carry no path of ours: find them from the ledger's recorded pids instead.
  const all = ps(), roots = new Set()
  for (const [pid, child] of Object.entries(ledger().children)) {
    const p = all.find((p) => p.pid === +pid)
    if (!child.start_us || (p && p.start_us !== child.start_us)) log({ skipped_pid: +pid, reason: child.start_us ? 'recorded tool start time changed' : 'no recorded tool start time' })
    else if (p) roots.add(+pid)
  }
  const tools = all.filter((p) => roots.has(p.pid))
  for (let grew = true; grew;) { grew = false; for (const p of all) if (!tools.includes(p) && tools.some((t) => t.pid === p.ppid)) { tools.push(p); grew = true } }
  const left = [...mine(all), ...tools].filter((p) => p.pid !== process.pid)
  const ours = startedHere(all)
  for (const p of left) if (tools.includes(p) || ours(p)) kill(p); else log({ not_killed: p.pid, reason: 'not started by this drill' })
  if (process.env.KEEP !== '1') drop(DATA)
  return left.map((p) => p.cmd.slice(0, 120))
}

function swapTo(dir) {
  // An app update: each binary is replaced by rename, so running processes keep their old file.
  // Windows won't replace a running exe, but moves it aside: the new one goes in its place.
  for (const b of ['brigadier', OWNER_BIN, 'brigadierd']) {
    fs.copyFileSync(`${dir}/${b}${EXE}`, `${BIN}/.${b}.new`)
    if (WIN) fs.renameSync(`${BIN}/${b}${EXE}`, `${BIN}/.${b}.${cid('old')}${EXE}`)
    fs.renameSync(`${BIN}/.${b}.new`, `${BIN}/${b}${EXE}`)
    // Run once, as an installer's first launch would: a never-run copy's first start can stall 2-3 s
    // on Windows before its process exists (likely Defender) [D202]. Its hosts move only on `current`
    // below; elsewhere they move on the rename, so a run here would race their timestamp.
    if (WIN) spawnSync(`${BIN}/${b}${EXE}`, b === OWNER_BIN ? [] : ['--version'], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: 'ignore', timeout: 30000 })
  }
  // And names the new build where an installed host reads it: bin/current, beside its build's folder.
  if (WIN) fs.writeFileSync(`${path.dirname(BIN)}/current`, cid('build'))
}

const follow = (id, n) => {
  const file = `${DATA}/follow-${id}-${n}.jsonl`
  const child = spawn(`${BIN}/brigadier`, ['read', id, '--follow'], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: ['ignore', fs.openSync(file, 'w'), 'ignore'] })
  child.start_us = record(child.pid)?.start_us
  return { child, file }
}

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1) : null }

// Real CLI sessions to run alongside the fakes, by backend id: REAL=<backend>,<backend>,...
// They run at Full, so their shell command never waits on an approval.
const REAL = (process.env.REAL ?? '').split(',').filter(Boolean).map((b) => [`r-${b}`, b])
const realPrompt = (c) => `${c}: run the shell command \`sleep 30\` and then reply with only the word done.`
const BUSY = new Set(['working', 'silent', 'starting', 'logged'])

// Every drill's last line: what must hold, by name. `failed` names what didn't; the exit code says the same.
function verdict(drill, checks) {
  const failed = Object.keys(checks).filter((k) => checks[k] !== true)
  log({ verdict: drill, pass: failed.length === 0, checked: Object.keys(checks).length, failed })
  if (failed.length) process.exitCode = 1
}

// The 95% interval of a rate of k in n (Clopper–Pearson), in percent; none of n: what it's under.
function interval(k, n) {
  if (!n) return null
  const tail = (p, from, to) => {
    let lg = 0, sum = 0
    for (let i = 0; i <= to; i++) {
      if (i >= from) sum += Math.exp(lg + i * Math.log(p) + (n - i) * Math.log1p(-p))
      lg += Math.log(n - i) - Math.log(i + 1)
    }
    return sum
  }
  const solve = (f) => { let [a, b] = [0, 1]; for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (f(m)) a = m; else b = m } return +(100 * a).toFixed(2) }
  return { of: `${k}/${n}`, percent: +(100 * k / n).toFixed(2), low: k ? solve((p) => tail(p, k, n) < 0.025) : 0, high: k < n ? solve((p) => tail(p, 0, k) > 0.025) : 100, ...(k ? {} : { under: +(300 / n).toFixed(2) }) }
}

// A time's median and 95th of a hundred, with the 95% interval of each by rank.
function times(xs) {
  const s = [...xs].sort((a, b) => a - b), n = s.length
  if (!n) return null
  const at = (p) => {
    const sd = 1.96 * Math.sqrt(n * p * (1 - p))
    const pick = (r) => +s[Math.min(n - 1, Math.max(0, Math.round(r)))].toFixed(1)
    return { ms: pick(Math.ceil(n * p) - 1), low: pick(n * p - sd - 1), high: pick(n * p + sd) }
  }
  return { n, p50: at(0.5), p95: at(0.95), max: +s[n - 1].toFixed(1) }
}

// A seeded random source, so a run can be done again: 0 up to 1, an integer under n, one of a list.
function seeded(seed) {
  let x = (seed * 2654435761 + 1) >>> 0
  const next = () => { x = (x + 1831565813) >>> 0; let t = Math.imul(x ^ (x >>> 15), x | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return { next, int: (n) => Math.floor(next() * n), of: (xs) => xs[Math.floor(next() * xs.length)] }
}

// Drill 1 ------------------------------------------------------------------------------------------
async function killloop(minutes) {
  freshData('killloop')
  const orig = make(BIN + '.orig')
  // A previous release's daemon first, when given: the first update must replace it [D60].
  const OLD = process.env.OLD_BIN
  startDaemon(OLD ?? BIN)
  // f01-f20 start through the CLI, d01 through the daemon, the app's way in, o01-o02 on hosts of the
  // previous release, driven by today's CLI.
  const olds = OLD ? ['o01', 'o02'] : []
  const fakes = [...Array.from({ length: 20 }, (_, i) => `f${String(i + 1).padStart(2, '0')}`), 'd01', ...olds]
  const work = (id) => (fakes.indexOf(id) < 4 ? 'cargo:600' : 'tree:600')
  const acked = {}, idleAcked = {}
  const send = (id, text, c = cid()) => {
    const r = cli(['send', id, `${c} ${text}`, '--cid', c])
    if (['delivered', 'logged'].includes(r.out.result)) acked[c] = { id, result: r.out.result }
    return r
  }
  // Idle hosts: their agent exits after each turn, so they hold nothing and move to each new build.
  const idles = ['i01', 'i02', 'i03']
  const idleTurn = (id) => {
    const c = cid('i')
    const r = cli(['send', id, `${c} exit:0`, '--cid', c])
    if (['delivered', 'logged'].includes(r.out.result)) idleAcked[c] = { id, result: r.out.result }
    return r.out.result
  }
  for (const id of fakes.slice(0, 20)) startFake(id)
  for (const id of olds) startFake(id, [], { BRIGADIER_HOST: `${OLD}/brigadier-host` })
  for (const id of idles) startFake(id, [], {}, 'ledger-idle')
  for (const id of idles) idleTurn(id)
  const viaDaemon = await daemonCall({ op: 'run', args: ['start', 'd01', '--backend', 'fake', '--cwd', TMP, ...fakeOpts()] }, 10000)
  if (!viaDaemon?.ok) throw new Error(`start through the daemon failed: ${JSON.stringify(viaDaemon)}`)
  startFake('chat')
  for (const id of fakes) send(id, work(id))
  send('chat', 'say:1')
  // The real CLIs start in the same second.
  const real = REAL
  const starts = real.map(([id, b]) => spawn(`${BIN}/brigadier`, ['start', id, '--backend', b, '--cwd', gitRepo(id), '--level', 'full', '--text', realPrompt(cid('r'))], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: 'ignore' }))
  await Promise.all(starts.map((c) => new Promise((r) => c.on('exit', r))))
  const followed = ['f01', 'chat', ...real.map(([id]) => id)]
  let followers = followed.map((id) => ({ id, ...follow(id, 0) }))
  const builds = [orig, ...BUILDS]
  fs.cpSync(BIN, orig, { recursive: true })
  // The list each restart is checked against starts once the index has read every message above:
  // a title still coming in isn't a list the restart changed.
  const untitled = (l) => !l || l.ids.some((x) => [...fakes, 'chat', ...real.map(([id]) => id)].includes(x.split(' ')[0]) && x.endsWith(' '))
  for (const t = now(); now() - t < 30000 && untitled(await daemonList(5000)); ) await sleep(250)
  const events = []
  const pidsBefore = () => Object.fromEntries(fakes.map((id) => [id, agentsOf(id).map((p) => p.pid)]))
  for (let k = 1; k <= minutes; k++) {
    const t0 = now()
    const ev = { k }
    // A client killed mid-send, then retried with the same command id.
    const c = cid('x')
    const inflight = spawn(`${BIN}/brigadier`, ['send', 'chat', `${c} say:1`, '--cid', c], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: 'ignore' })
    inflight.start_us = record(inflight.pid)?.start_us
    await sleep(Math.floor(Math.random() * 40))
    kill(inflight)
    const before = pidsBefore()
    const listBefore = await daemonList(5000)
    const helloBefore = await daemonHello()
    const idleBefore = Object.fromEntries(idles.map((id) => [id, ownerJson(id)]))
    // The clients die and the app's binaries are replaced. On odd minutes the old daemon is left
    // running, and the new one must replace it only if its build is newer; on even ones it's killed.
    for (const f of followers) kill(f.child)
    const leave = k % 2 === 1
    if (!leave) stopDaemon()
    swapTo(builds[k % builds.length])
    const killedAt = now()
    startDaemon()
    // The new daemon decides at once: it serves (it replaced the old one, or there was none) or leaves.
    const fresh = daemons.at(-1)
    for (const t = now(); now() - t < 10000; await sleep(50)) {
      if (fresh.exitCode !== null || (await daemonHello(500))?.pid === fresh.pid) break
    }
    const listAfter = await daemonList(10000)
    ev.daemon_list_ms = listAfter?.ms ?? null
    ev.daemon_same_list = !!listBefore && !!listAfter && listBefore.ids.join('\n') === listAfter.ids.join('\n')
    // Correct status within 2 s: every session still working, or honestly idle if its 10 minutes of
    // work ended on its own.
    const right = await waitFor(() => {
      const s = statusAll()
      return fakes.every((id) => ['working', 'idle'].includes(s[id]?.state))
    }, 10000, 50)
    ev.correct_ms = right.ok ? right.ms : null
    const back = await waitFor(() => fakes.every((id) => ['working', 'idle'].includes(statusAll()[id]?.state)), 20000, 100)
    ev.working_again_ms = back.ok ? now() - killedAt : null
    const helloAfter = await daemonHello()
    ev.daemon = { old: leave ? 'left running' : 'killed', before: [helloBefore?.pid, helloBefore?.build ?? 'legacy'], after: [helloAfter?.pid, helloAfter?.build ?? 'legacy'], replaced: leave && helloBefore?.pid !== helloAfter?.pid }
    // Idle hosts re-exec onto the new binary: same pid, owner.json rewritten. Windows has no exec:
    // there an idle host on an old build exits, and its next turn starts one on the new build.
    const moved = await waitFor(() => idles.every((id) => WIN ? hostGone(idleBefore[id]) : ownerJson(id).mtime > killedAt), 10000, 100)
    ev.idle_moved_ms = moved.ok ? now() - killedAt : null
    ev.idle_same_pid = idles.filter((id) => ownerJson(id).pid === idleBefore[id].pid).length
    ev.idle_turns = idles.map(idleTurn)
    ev.host_builds = {}
    for (const id of fs.readdirSync(`${DATA}/sessions`)) {
      if (!alive(ownerJson(id).pid)) continue
      const b = ownerJson(id).build ?? 'legacy'
      ev.host_builds[b] = (ev.host_builds[b] ?? 0) + 1
    }
    for (let i = 0; i < 5; i++) {
      const r = cli(['send', 'chat', `${c} say:1`, '--cid', c])
      if (['delivered', 'logged'].includes(r.out.result)) { acked[c] = { id: 'chat', result: r.out.result }; break }
      await sleep(300)
    }
    followers = followed.map((id) => ({ id, ...follow(id, k) }))
    const after = pidsBefore()
    ev.agents_replaced = fakes.filter((id) => before[id].join() !== after[id].join()).length
    ev.duplicate_agents = fakes.filter((id) => after[id].length > 1).length
    ev.orphans = Object.values(statusAll()).reduce((a, x) => a + (x.orphans ?? 0), 0)
    // Keep the load up: idle fakes get new work; real sessions get a short prompt every 5 minutes.
    const s = statusAll()
    for (const id of fakes) if (s[id]?.state === 'idle') send(id, work(id))
    if (k % 5 === 0) for (const [id] of real) if (s[id] && !BUSY.has(s[id].state)) ev[`send_${id}`] = cli(['send', id, realPrompt(cid('r'))]).out.result
    ev.real = Object.fromEntries(real.map(([id]) => [id, s[id]?.state]))
    events.push(ev)
    log({ drill: 'killloop', ...ev })
    await sleep(Math.max(0, 60000 - (now() - t0)))
  }
  for (const f of followers) kill(f.child)
  await sleep(1000)
  // History: every live follow output must equal the start of a fresh full read.
  const history = {}
  for (const id of followed) {
    const full = cli(['read', id]).all.slice(0, -1).map((x) => JSON.stringify(x))
    const files = fs.readdirSync(DATA).filter((f) => f.startsWith(`follow-${id}-`))
    const bad = files.filter((f) => {
      const lines = fs.readFileSync(`${DATA}/${f}`, 'utf8').trim().split('\n').filter(Boolean)
      return lines.some((l, i) => JSON.stringify(JSON.parse(l)) !== full[i])
    })
    const h1 = cli(['read', id, '--hash']).out.hash
    const h2 = cli(['read', id, '--hash']).out.hash
    history[id] = { follows: files.length, mismatched: bad.length, rehash_equal: h1 === h2, items: full.length }
  }
  const L = ledger(), LI = ledger('ledger-idle')
  // Died: gone without finishing, or finished well before its planned end.
  const deadChildren = Object.entries(L.children).filter(([pid, c]) => L.done.has(pid) ? L.done.get(pid) < c.ends - 5000 : !alive(+pid)).length
  const lost = Object.keys(acked).filter((c) => !(L.recv[c] >= 1)).length
  const doubled = Object.keys(acked).filter((c) => L.recv[c] > 1).length
  const restarts = Object.values(L.starts).reduce((a, n) => a + n - 1, 0)
  const transcripts = Object.fromEntries(real.map(([id]) => [id, cli(['transcript', id]).out]))
  const usage = Object.fromEntries(real.map(([id]) => [id, cli(['read', id]).all.filter((i) => i.kind === 'usage').map((i) => i.usage)]))
  const versions = Object.fromEntries(real.map(([id]) => [id, statusAll()[id]?.versions]))
  const summary = {
    drill: 'killloop', minutes, events: events.length,
    correct_ms_max: Math.max(...events.map((e) => e.correct_ms ?? 1e9)),
    correct_within_2s: events.filter((e) => e.correct_ms !== null && e.correct_ms <= 2000).length,
    working_again_ms_p50: pct(events.map((e) => e.working_again_ms ?? 1e9), 0.5),
    working_again_ms_max: Math.max(...events.map((e) => e.working_again_ms ?? 1e9)),
    agents_replaced_total: events.reduce((a, e) => a + e.agents_replaced, 0),
    duplicate_agents_seen: events.reduce((a, e) => a + e.duplicate_agents, 0),
    daemon_list_ms_max: Math.max(...events.map((e) => e.daemon_list_ms ?? 1e9)),
    daemon_same_list: events.filter((e) => e.daemon_same_list).length,
    orphans_max: Math.max(...events.map((e) => e.orphans)),
    tool_children_started: Object.keys(L.children).length, tool_children_died: deadChildren, agent_restarts: restarts,
    acked: Object.keys(acked).length, lost, doubled, history, transcripts, usage, versions,
    daemon_replaced: events.filter((e) => e.daemon.replaced).length, daemon_left_running: events.filter((e) => e.daemon.old === 'left running').length,
    idle_moved: events.filter((e) => e.idle_moved_ms !== null).length, idle_moved_ms_max: Math.max(...events.map((e) => e.idle_moved_ms ?? 1e9)),
    idle_same_pid_min: Math.min(...events.map((e) => e.idle_same_pid)),
    idle_acked: Object.keys(idleAcked).length, idle_lost: Object.keys(idleAcked).filter((c) => !(LI.recv[c] >= 1)).length, idle_doubled: Object.keys(idleAcked).filter((c) => LI.recv[c] > 1).length,
  }
  summary.leftovers = cleanup()
  for (const [id] of real) drop(`${ROOT}/repo-${id}`)
  drop(orig)
  if (WIN) fs.rmSync(`${path.dirname(BIN)}/current`, { force: true })
  log(summary)
  verdict('killloop', {
    nothing_replaced: summary.agents_replaced_total === 0, no_duplicate_agents: summary.duplicate_agents_seen === 0, no_agent_restarts: restarts === 0,
    no_tool_died: deadChildren === 0, no_orphans: summary.orphans_max === 0, none_lost: lost === 0 && summary.idle_lost === 0, none_doubled: doubled === 0 && summary.idle_doubled === 0,
    status_right_within_2s: summary.correct_within_2s === events.length, same_list: summary.daemon_same_list === events.length,
    history_same: Object.values(history).every((h) => h.mismatched === 0 && h.rehash_equal),
    ...(WIN ? { idle_hosts_left_old_build: summary.idle_moved === events.length } : { idle_hosts_kept_their_pid: summary.idle_same_pid_min === idles.length }),
    no_leftovers: summary.leftovers.length === 0,
    ...(UNITS && { daemon_unit_env: unitEnv.length > 0 && unitEnv.every(Boolean) }),
  })
}

// Tools that double-fork into a session of their own (port phase 3): their session's row shows them
// as left running, the session's Stop keeps them, and each one's own Stop ends it alone. An MCP
// server's shell tree, started during a step, is never one of them, and ends with the Stop [D114].
async function detach() {
  freshData('detach')
  startDaemon()
  startFake('t1')
  const held = () => ps().filter((p) => p.cmd.includes('brigadier-fake hold') && p.cmd.includes(`${DATA}/`))
  const mcp = () => sleeps(131)
  // A hold, or on Windows the shell's stub for one, its parent: an exec of a native program keeps it.
  const isHold = (j, hs = held()) => hs.some((p) => (p.pid === j.pid || (WIN && p.ppid === j.pid)) && (p.pid === j.pid ? p.start_us : record(j.pid)?.start_us) === j.start_us)
  const r = { send: cli(['send', 't1', `${cid()} detach:1`]).out.result }
  r.started = (await waitFor(() => held().length, 5000)).ok
  r.reparented = held().length > 0 && held().every((p) => !agentsOf('t1').some((a) => a.pid === p.ppid))
  cli(['send', 't1', `${cid()} detach:1`])
  cli(['send', 't1', `${cid()} mcp:131`])
  const background = async () => (await daemonCall({ op: 'subscribe' }, 1000))?.rows?.find((x) => x.id === 't1')?.background ?? []
  let jobs = []
  for (const t = now(); jobs.length < 2 && now() - t < 15000; await sleep(250)) {
    jobs = (await background()).filter((j) => isHold(j))
    r.found_ms = jobs.length >= 2 ? now() - t : null
  }
  // Past a look of its host's, and a list of the daemon's.
  await sleep(3000)
  r.mcp = { running: mcp(), listed: (await background()).filter((j) => !isHold(j)).map((j) => `${j.pid} ${record(j.pid)?.cmd.slice(0, 80)}`) }
  cli(['stop', 't1'])
  await sleep(1500)
  r.after_session_stop = { detached: held().length, mcp: mcp() }
  const [a, b] = jobs
  r.stop = b ? cli(['jobs', 't1', 'stop', String(a.pid), String(a.start_us)]).out : null
  r.one_gone = (await waitFor(() => !alive(a?.pid), 10000)).ok
  r.other_alive = !!b && alive(b.pid)
  r.stop2 = b ? cli(['jobs', 't1', 'stop', String(b.pid), String(b.start_us)]).out : null
  r.both_gone = (await waitFor(() => !held().length, 10000)).ok
  // A real detach and a `&` just before a Stop by interrupt, inside the host's 1 s look: the Stop
  // ends the `&` and keeps the detach, listed as left running with its own Stop [D179 D114].
  cli(['send', 't1', `${cid()} detach:1 tree:146`])
  r.fresh = { up: (await waitFor(() => held().length === 1 && sleeps(146) === 2, 10000, 50)).ok }
  r.fresh.how = cli(['stop', 't1']).out.how ?? null
  r.fresh.amp_gone = (await waitFor(() => !sleeps(146), 3000)).ok
  r.fresh.kept = held().length === 1
  let fresh = []
  for (const t = now(); !fresh.length && now() - t < 10000; await sleep(250)) fresh = (await background()).filter((j) => isHold(j))
  r.fresh.listed = fresh.length === 1
  r.fresh.own_stop = !!fresh[0] && cli(['jobs', 't1', 'stop', String(fresh[0].pid), String(fresh[0].start_us)]).out.ok === true && (await waitFor(() => !held().length, 10000)).ok
  // Windows: what Cygwin's process reads cost in a busy build, and none while nothing runs.
  if (WIN) {
    const reads = () => +(fs.existsSync(`${DATA}/sessions/t1/placed`) && fs.readFileSync(`${DATA}/sessions/t1/placed`, 'utf8').match(/^reads (\d+)/)?.[1] || 0)
    const b0 = reads()
    cli(['send', 't1', `${cid()} build:30`])
    await sleep(32000)
    r.build_reads_per_min = (reads() - b0) * 2
    const i0 = reads()
    await sleep(10000)
    r.idle_reads = reads() - i0
  }
  r.leftovers = cleanup()
  log({ drill: 'detach', units: UNITS, ...r })
  verdict('detach', {
    started: r.started, reparented: r.reparented, found: jobs.length >= 2,
    mcp_not_listed: r.mcp.running > 0 && r.mcp.listed.length === 0, session_stop_keeps_detached: r.after_session_stop.detached === 2,
    session_stop_ends_mcp: r.after_session_stop.mcp === 0, own_stop_ends_one: r.stop?.ok === true && r.one_gone && r.other_alive,
    own_stop_ends_other: r.stop2?.ok === true && r.both_gone, ...(WIN && { idle_no_reads: r.idle_reads === 0 }),
    interrupt_keeps_fresh_detach: r.fresh.up && r.fresh.how === 'interrupt' && r.fresh.amp_gone && r.fresh.kept && r.fresh.listed && r.fresh.own_stop,
    no_leftovers: r.leftovers.length === 0,
  })
}

// The drill's own process lister and checked signals, on any system [D97 D100] (proposed): a child of
// this script is listed with its parent; a wrong start time touches nothing; a freeze stops it, a
// thaw lets it go on; the right start time ends it.
async function procsDrill() {
  freshData('procs')
  const file = `${DATA}/ticks`
  const child = spawn(process.execPath, ['-e', `setInterval(() => require('fs').appendFileSync(${JSON.stringify(file)}, '.'), 20)`], { stdio: 'ignore' })
  await waitFor(() => fs.existsSync(file), 5000)
  const grows = async () => { await sleep(100); const a = fs.statSync(file).size; await sleep(400); return fs.statSync(file).size > a }
  const p = record(child.pid)
  const r = { listed: !!p?.start_us && p.ppid === process.pid }
  r.wrong_start_refused = !kill({ ...p, start_us: (p?.start_us ?? 0) + 1 }) && alive(child.pid)
  r.runs = await grows()
  r.frozen = kill(p, 'SIGSTOP') && !(await grows())
  r.thawed = kill(p, 'SIGCONT') && (await grows())
  r.killed = kill(p) && (await waitFor(() => !alive(child.pid), 5000)).ok
  r.leftovers = cleanup()
  log({ drill: 'procs', ...r })
  verdict('procs', { listed: r.listed, wrong_start_refused: r.wrong_start_refused, runs: r.runs, frozen: r.frozen, thawed: r.thawed, killed: r.killed, no_leftovers: r.leftovers.length === 0 })
}

// Drill 2 ------------------------------------------------------------------------------------------
async function hang() {
  freshData('hang')
  startDaemon()
  const r = {}
  for (const id of ['h1', 'h2', 'h3']) startFake(id)
  // A length each, so a count of every `sleep N` tells whose tool's escaped its job.
  for (const id of ['h1', 'h2', 'h3']) cli(['send', id, `${cid()} tree:${120 + +id[1]}`])
  await sleep(1500)
  // A stuck reader: a follower frozen with the log open.
  const reader = follow('h3', 0)
  await sleep(300)
  kill(reader.child, 'SIGSTOP')
  const agent = agentsOf('h1')[0]
  kill(agent, 'SIGSTOP')
  const t = now()
  const stalled = await waitFor(() => status(['h1']).h1.state === 'stalled', 10000, 50)
  r.stalled_shown_ms = stalled.ok ? now() - t : null
  const others = status(['h2', 'h3'])
  r.others_while_stalled = [others.h2.state, others.h3.state]
  const size3 = fs.statSync(`${DATA}/sessions/h3/log`).size
  await sleep(1500)
  r.h3_still_logging_with_frozen_reader = fs.statSync(`${DATA}/sessions/h3/log`).size > size3
  const stop = cli(['stop', 'h1'])
  r.stop = { ms: Math.round(stop.ms), result: stop.out }
  r.h1_after_stop = status(['h1']).h1.state
  r.h1_processes_left = agentsOf('h1').length + ps().filter((p) => p.ppid === agent.pid).length
  // Windows: what Git's shell ran left the group's job; the stop ends it too.
  if (WIN) r.h1_escaped_left = (await waitFor(() => !sleeps(121), 3000)).ok ? 0 : sleeps(121)
  kill(reader.child, 'SIGKILL')
  // Kill the agent child: one clear state, and a KILL nobody's stop sent carries on by itself [D58].
  const CUT = ['interrupted', 'reconnecting']
  const a2 = agentsOf('h2')[0]
  kill(a2)
  const gone = await waitFor(() => CUT.includes(status(['h2']).h2.state), 5000, 50)
  r.child_killed = { shown_ms: gone.ok ? gone.ms : null, state: status(['h2']).h2.state }
  r.child_killed.after = (await waitFor(() => ['idle', 'idle_jobs'].includes(status(['h2']).h2.state), 40000)).ok ? 'idle' : status(['h2']).h2.state
  // Kill the owner itself: nothing may run unsupervised.
  const own = owner('h3')
  const g3 = agentsOf('h3')[0]?.pgid
  const tree = ps().filter((p) => p.pgid === g3).map((p) => p.pid)
  kill(own)
  const k0 = now()
  const shown = await waitFor(() => CUT.includes(status(['h3']).h3.state), 5000, 50)
  const freed = await waitFor(() => tree.every((p) => !alive(p)), 5000, 50)
  r.owner_killed = { interrupted_shown_ms: shown.ok ? shown.ms : null, agent_tree_gone_ms: freed.ok ? now() - k0 : null, survivors_after_5s: tree.filter(alive).length }
  if (WIN) r.owner_killed.escaped_left = (await waitFor(() => !sleeps(123), 5000)).ok ? 0 : sleeps(123)
  r.owner_killed.after = (await waitFor(() => status(['h3']).h3.state === 'idle', 40000)).ok ? 'idle' : status(['h3']).h3.state
  // Freeze the owner: status must say so, commands must fail fast, and nothing replaces it.
  const o = owner('h1')
  kill(o, 'SIGSTOP')
  r.owner_frozen = { state: status(['h1']).h1.state }
  const s = cli(['send', 'h1', `${cid()} say:1`], {}, 20000)
  r.owner_frozen.send = { ms: Math.round(s.ms), result: s.out.result, error: s.out.error }
  cli(['up', 'h1'], {}, 20000)
  r.owner_frozen.owners_running = ps().filter((p) => p.cmd.includes(OWNER_BIN) && p.cmd.includes(DATA) && !p.cmd.includes('--watchdog')).filter((p) => p.cmd.includes('/h1')).length
  kill(o, 'SIGCONT')
  await sleep(500)
  r.owner_frozen.after_cont = status(['h1']).h1.state
  // Host and watchdog killed together after more than 8 spawns: the daemon sweeps every recorded
  // group, the first one included.
  startFake('h4')
  cli(['send', 'h4', `${cid()} bg:300`])
  await sleep(500)
  const first = agentsOf('h4')[0]
  for (let i = 0; i < 10; i++) {
    cli(['send', 'h4', `${cid()} exit:0`])
    await sleep(300)
  }
  const bg = ps().filter((p) => p.pgid === first.pgid && p.pid !== first.pid).map((p) => p.pid)
  const host = owner('h4')
  const dog = ps().find((p) => p.ppid === host?.pid && p.cmd.includes('--watchdog'))
  kill(host)
  kill(dog)
  const k4 = now()
  const swept = await waitFor(() => bg.every((p) => !alive(p)), 15000, 100)
  r.host_and_watchdog_killed = {
    spawns: cli(['read', 'h4']).all.filter((i) => i.kind === 'spawned').length,
    background: bg.length, watchdog_found: !!dog, swept_ms: swept.ok ? now() - k4 : null, survivors: bg.filter(alive).length,
  }
  // Host killed between starting a child and logging its group: the child is still at its gate,
  // reads EOF and never runs [D60].
  const inH5 = (p) => p.cmd.includes(`/sessions/h5/fake`)
  startFake('h5', [], { BRIGADIER_CRASH_AT: 'after_fork:gate' })
  const gate = cid('gate')
  const g5 = cli(['send', 'h5', `${gate} bg:300`, '--cid', gate])
  const k5 = now()
  const gone5 = await waitFor(() => !ps().some(inH5), 5000, 50)
  r.killed_at_spawn = { send: g5.out.result, gone_ms: gone5.ok ? now() - k5 : null, survivors: ps().filter(inH5).length, agent_got_it: (ledger().recv[gate] ?? 0) > 0 }
  // A host that moved to a new build: same pid, a fresh watchdog, no zombie, and the new watchdog
  // still stops the tree when the host is killed. On Windows the idle host leaves its old build and
  // the next send starts one on the new build, whose job ends the tree with it.
  startFake('h6')
  cli(['send', 'h6', `${cid()} exit:0`])
  await sleep(2500)
  const h6 = owner('h6')
  const dog6 = ps().find((p) => p.ppid === h6?.pid && p.cmd.includes('--watchdog'))?.pid
  fs.copyFileSync(`${BIN}/${OWNER_BIN}${EXE}`, `${BIN}/.${OWNER_BIN}.new`)
  if (WIN) fs.renameSync(`${BIN}/${OWNER_BIN}${EXE}`, `${BIN}/.${OWNER_BIN}.${cid('old')}${EXE}`)
  fs.renameSync(`${BIN}/.${OWNER_BIN}.new`, `${BIN}/${OWNER_BIN}${EXE}`)
  if (WIN) fs.writeFileSync(`${path.dirname(BIN)}/current`, cid('build'))
  const t6 = now()
  const moved6 = await waitFor(() => WIN ? hostGone(h6) : ownerJson('h6').mtime > t6, 10000, 50)
  await sleep(300)
  const kids6 = ps().filter((p) => p.ppid === h6?.pid)
  r.moved_host = {
    moved_ms: moved6.ok ? moved6.ms : null, same_pid: ownerJson('h6').pid === h6?.pid, old_watchdog_gone: !alive(dog6),
    watchdogs: kids6.filter((p) => p.cmd.includes('--watchdog')).length, zombies: kids6.filter((p) => p.stat.startsWith('Z')).length,
  }
  cli(['send', 'h6', `${cid()} tree:120`])
  await sleep(1500)
  r.moved_host.replaced = ownerJson('h6').pid !== h6?.pid
  const g6 = agentsOf('h6')[0]?.pgid
  const tree6 = ps().filter((p) => p.pgid === g6).map((p) => p.pid)
  kill(WIN ? owner('h6') : h6)
  const k6 = now()
  const freed6 = await waitFor(() => tree6.every((p) => !alive(p)), 5000, 50)
  r.moved_host.tree = tree6.length
  r.moved_host.tree_gone_ms = freed6.ok ? now() - k6 : null
  // A host started from inside a session: a lead's `brigadier send` wakes its worker's host through
  // the daemon, outside the lead's jobs, so the lead's stop and its host's end leave it running.
  startFake('w7')
  startFake('h7')
  const w7 = owner('w7')
  kill(w7)
  await waitFor(() => !cli(['owner', 'w7']).out.pid, 5000)
  // An agent's send names sessions the daemon lists: both, before h7 sends.
  const listed7 = async () => { const ids = (await daemonList(2000))?.ids.map((x) => x.split(' ')[0]) ?? []; return ids.includes('w7') && ids.includes('h7') }
  for (const t = now(); now() - t < 10000 && !(await listed7()); ) await sleep(200)
  const [c7, c8] = [cid('n'), cid('n')]
  cli(['send', 'h7', `${cid()} brigadier:send+w7+'${c7}+say:1'`])
  const got7 = await waitFor(() => (ledger().recv[c7] ?? 0) > 0, 15000)
  const host7 = ownerJson('w7')
  r.nested_host = { delivered: got7.ok, new_host: !!host7.pid && host7.pid !== w7?.pid && alive(host7.pid) }
  cli(['stop', 'h7'])
  kill(owner('h7'))
  await sleep(2000)
  const after7 = ownerJson('w7')
  r.nested_host.same_host = after7.pid === host7.pid && after7.start_us === host7.start_us && alive(host7.pid)
  cli(['send', 'w7', `${c8} say:1`])
  r.nested_host.answered = (await waitFor(() => (ledger().recv[c8] ?? 0) > 0, 10000)).ok
  // A Stop by interrupt just as a tool's `&` starts, inside the host's 1 s look: its agent's own
  // stop ends the shell and stays, and what the shell started goes too [D179]. On Windows also a
  // slow read of Git's processes within the interrupt's 1.5 s, one past it (the kill's Stop does
  // it), and one that fails: never a clean Stop then.
  const quick = async (id, n, seam) => {
    startFake(id)
    if (seam) fs.writeFileSync(`${DATA}/sessions/${id}/place-read`, seam)
    const its = (before) => ps().filter((p) => new RegExp(`(^|/)sleep ${n}$`).test(p.cmd) && !before.some((b) => b.pid === p.pid && b.start_us === p.start_us))
    const before = its([])
    cli(['send', id, `${cid()} tree:${n}`])
    const up = (await waitFor(() => its(before).length === 2, 10000, 50)).ok
    const started = its(before)
    const out = cli(['stop', id]).out
    const live = () => started.filter((p) => record(p.pid)?.start_us === p.start_us)
    const gone = (await waitFor(() => !live().length, 3000)).ok
    return { up, ok: out.ok === true, how: out.how ?? null, unplaced: out.unplaced === true, state: status([id])[id]?.state ?? null, agents: agentsOf(id).length, left: live().length, gone, started }
  }
  r.interrupt_amp = await quick('h8', 141)
  if (WIN) {
    r.slow_read_within = await quick('h9', 142, '250x3')
    r.slow_read_past = await quick('h10', 143, '1200x2')
    r.read_fails = await quick('h11', 144, 'fail')
    r.read_fails.started.forEach((p) => kill(p))
  }
  const byInterrupt = (q) => q.up && q.ok && q.how === 'interrupt' && q.state === 'stopped' && q.agents === 1 && q.gone
  r.leftovers = cleanup()
  if (WIN) fs.rmSync(`${path.dirname(BIN)}/current`, { force: true })
  log({ drill: 'hang', ...r })
  verdict('hang', {
    stall_shown: r.stalled_shown_ms !== null, others_still_work: r.others_while_stalled.every((x) => x === 'working'), logs_past_a_frozen_reader: r.h3_still_logging_with_frozen_reader,
    stop_ends_it: r.h1_after_stop === 'stopped' && r.h1_processes_left === 0 && !r.h1_escaped_left, agent_killed: r.child_killed.shown_ms !== null && r.child_killed.after === 'idle',
    host_killed: r.owner_killed.interrupted_shown_ms !== null && r.owner_killed.agent_tree_gone_ms !== null && r.owner_killed.survivors_after_5s === 0 && !r.owner_killed.escaped_left && r.owner_killed.after === 'idle',
    host_frozen: r.owner_frozen.state === 'unresponsive' && r.owner_frozen.owners_running === 1 && r.owner_frozen.send.ms < 10000,
    host_and_watchdog: r.host_and_watchdog_killed.swept_ms !== null && r.host_and_watchdog_killed.survivors === 0,
    killed_at_spawn: r.killed_at_spawn.gone_ms !== null && r.killed_at_spawn.survivors === 0 && !r.killed_at_spawn.agent_got_it,
    moved_host: WIN ? r.moved_host.moved_ms !== null && r.moved_host.replaced && r.moved_host.tree > 0 && r.moved_host.tree_gone_ms !== null
      : r.moved_host.moved_ms !== null && r.moved_host.same_pid && r.moved_host.old_watchdog_gone && r.moved_host.watchdogs === 1 && r.moved_host.zombies === 0 && r.moved_host.tree_gone_ms !== null,
    nested_host: r.nested_host.delivered && r.nested_host.new_host && r.nested_host.same_host && r.nested_host.answered,
    interrupt_ends_amp: byInterrupt(r.interrupt_amp),
    ...(WIN && {
      slow_read_within: byInterrupt(r.slow_read_within), slow_read_past: r.slow_read_past.up && r.slow_read_past.ok && r.slow_read_past.how !== 'interrupt' && r.slow_read_past.gone,
      failed_read_never_clean: r.read_fails.up && !r.read_fails.ok && r.read_fails.unplaced && r.read_fails.left === 2,
    }),
    no_leftovers: r.leftovers.length === 0,
  })
}

// Drill 3 ------------------------------------------------------------------------------------------
async function catalogue() {
  freshData('catalogue')
  // Concurrent sends queue behind a running turn, so the daemon must run to drain them.
  startDaemon()
  const r = {}
  // Stale socket and two starts racing.
  startFake('c1')
  kill(owner('c1'))
  await sleep(200)
  const [x, y] = [cid('ra'), cid('rb')]
  const racers = [x, y].map((c) => spawn(`${BIN}/brigadier`, ['send', 'c1', `${c} say:1`, '--cid', c], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: 'ignore' }))
  await Promise.all(racers.map((c) => new Promise((res) => c.on('exit', res))))
  await waitFor(() => [x, y].every((c) => (ledger().recv[c] ?? 0) >= 1) && status(['c1']).c1.state === 'idle', 15000, 100)
  await sleep(500)
  const L1 = ledger()
  r.race = { owners: ps().filter((p) => p.cmd.includes(OWNER_BIN) && p.cmd.includes(DATA) && !p.cmd.includes('--watchdog')).length, agents: agentsOf('c1').length, recv: [L1.recv[x] ?? 0, L1.recv[y] ?? 0] }
  // Two clients sending at once, plus the same command id five times.
  const many = Array.from({ length: 10 }, () => cid('m'))
  const same = cid('same')
  const procs = [...many.map((c) => [c, c]), ...Array(5).fill([same, same])].map(([c]) => spawn(`${BIN}/brigadier`, ['send', 'c1', `${c} say:1`, '--cid', c], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: 'ignore' }))
  await Promise.all(procs.map((c) => new Promise((res) => c.on('exit', res))))
  await waitFor(() => [...many, same].every((c) => (ledger().recv[c] ?? 0) >= 1) && status(['c1']).c1.state === 'idle', 30000, 100)
  await sleep(500)
  const L2 = ledger()
  r.concurrent = { distinct_received_once: many.filter((c) => L2.recv[c] === 1).length, of: many.length, same_cid_received: L2.recv[same] ?? 0, dup_cids_in_log: status(['c1']).c1.dup_cids }
  // Kill between logging and writing to the agent.
  const crashEnv = { BRIGADIER_CRASH_AT: 'after_intent:boom' }
  startFake('c2')
  cli(['send', 'c2', 'warm say:1'])
  // The warm turn ends first, so the only open turn is the one the crash catches.
  await waitFor(() => status(['c2']).c2.state === 'idle', 5000, 50)
  kill(owner('c2'))
  await sleep(300)
  cli(['up', 'c2'], crashEnv)
  const boom = cid('boom')
  const sb = cli(['send', 'c2', `${boom} say:1`, '--cid', boom], crashEnv)
  await sleep(300)
  r.crash_after_log = { send: sb.out.result ?? sb.out.error, state: status(['c2']).c2.state, others: status(['c1']).c1.owner }
  cli(['up', 'c1', 'c2'])
  const rec = cli(['recover', 'c2'])
  await sleep(800)
  r.crash_after_log.recover = rec.out.recovered ?? rec.out.error
  r.crash_after_log.received = Object.entries(ledger().recv).filter(([k]) => k.startsWith(boom)).reduce((a, [, n]) => a + n, 0)
  r.crash_after_log.after = status(['c2']).c2.state
  // Status beyond a hang.
  const states = {}
  const probe = async (id, text, wait) => { startFake(id); cli(['send', id, `${cid()} ${text}`]); await sleep(wait); states[text] = status([id])[id].state }
  await Promise.all([
    probe('s1', 'noturn', 4500), probe('s2', 'bg:20', 1500), probe('s3', 'tool_sleep:20', 6000), probe('s4', 'hang:20', 3500),
    probe('s5', 'limit', 1000), probe('s6', 'auth', 1000), probe('s7', 'ask', 1000), probe('s8', 'hang:20', 6000),
  ])
  r.states = states
  // Untrusted output: unknown frames, bad UTF-8, a 50 MB line, a mid-turn compaction.
  startFake('u1')
  cli(['send', 'u1', `${cid()} say:1 compact unknown badutf8 bigline:50 say:1`])
  await waitFor(() => status(['u1']).u1.state === 'idle', 30000, 200)
  const su = status(['u1']).u1
  const rd = cli(['read', 'u1', '--hash'])
  const kinds = cli(['read', 'u1']).all.map((i) => i.kind + (i.oversize ? ':oversize' : '') + (i.invalid_utf8 ? ':utf8' : '')).filter((k) => /unknown|compaction|text/.test(k))
  r.untrusted = { state: su.state, unknown_count: su.unknown, compactions: su.compactions, read_ms: Math.round(rd.ms), order: kinds }
  // Stop before the first token, mid-turn and just after the end, ten times each.
  startFake('st')
  const stops = { before: [], mid: [], after: [] }
  for (let i = 0; i < 10; i++) {
    for (const [kind, text, wait] of [['before', 'slow:3000 say:1', 300], ['mid', 'tree:30', 800], ['after', 'say:1', 150]]) {
      cli(['send', 'st', `${cid()} ${text}`])
      await sleep(wait)
      const agent = agentsOf('st')[0]?.pid
      const s = cli(['stop', 'st'])
      const st = status(['st']).st
      const agents = agentsOf('st')
      const ok = s.out.ok === true && (s.out.how === 'interrupt'
        ? st.state === 'stopped' && st.turn === null && st.helpers === 0 && agents.length === 1 && agents[0].pid === agent
        : ['stopped', 'idle'].includes(st.state) && agents.length === 0)
      stops[kind].push(ok ? Math.round(s.ms) : `fail:${st.state}:${JSON.stringify(s.out)}`)
    }
  }
  r.stops = Object.fromEntries(Object.entries(stops).map(([k, v]) => [k, { ok: v.filter((x) => typeof x === 'number').length, of: v.length, p50_ms: pct(v.filter((x) => typeof x === 'number'), 0.5), fails: v.filter((x) => typeof x !== 'number').slice(0, 2) }]))
  r.leftovers = cleanup()
  r.disk_full = await diskFull()
  log({ drill: 'catalogue', ...r })
  const want = { noturn: 'no_turn_started', 'bg:20': 'idle', 'tool_sleep:20': 'working', 'hang:20': 'stalled', limit: 'limited', auth: 'sign_in', ask: 'waiting_answer' }
  verdict('catalogue', {
    race: r.race.owners === 1 && r.race.agents === 1 && r.race.recv.every((x) => x === 1),
    concurrent: r.concurrent.distinct_received_once === r.concurrent.of && r.concurrent.same_cid_received === 1 && r.concurrent.dup_cids_in_log === 0,
    crash_after_log: r.crash_after_log.state === 'reconnecting' && r.crash_after_log.recover === 'resent' && r.crash_after_log.received === 1 && r.crash_after_log.after === 'idle',
    states: Object.entries(want).every(([k, v]) => r.states[k] === v),
    untrusted: r.untrusted.state === 'idle' && r.untrusted.unknown_count === 4 && r.untrusted.compactions === 1,
    stops: Object.values(r.stops).every((x) => x.ok === x.of),
    disk_full: r.disk_full.send_when_full === 'not_logged' && r.disk_full.status_when_full.disk_full === true && r.disk_full.send_after_space === 'delivered' && r.disk_full.log_readable === true && r.disk_full.leftovers.length === 0,
    no_leftovers: r.leftovers.length === 0,
  })
}

async function diskFull() {
  const dir = make(`${ROOT}/disk`), img = `${dir}/small.dmg`, vol = `${dir}/vol`
  fs.mkdirSync(vol)
  // Linux's is a small tmpfs, which needs sudo without a password, as CI's runners give (proposed).
  const linux = process.platform === 'linux'
  // Windows' is a fixed VHD mounted on the folder, through diskpart, which needs an elevated shell (proposed).
  const vhd = `${dir}/small.vhd`.replaceAll('/', '\\')
  const diskpart = (lines) => (fs.writeFileSync(`${dir}/diskpart.txt`, lines.join('\r\n')), spawnSync('diskpart', ['/s', `${dir}/diskpart.txt`], { encoding: 'utf8' }))
  if (!linux && !WIN) spawnSync('hdiutil', ['create', '-quiet', '-size', '24m', '-fs', 'HFS+', '-volname', 'brigadier-drill', '-ov', img])
  const at = linux ? spawnSync('sudo', ['-n', 'mount', '-t', 'tmpfs', '-o', `size=24m,uid=${process.getuid()},gid=${process.getgid()}`, 'brigadier-drill', vol])
    : WIN ? diskpart([`create vdisk file="${vhd}" maximum=24 type=fixed`, `select vdisk file="${vhd}"`, 'attach vdisk', 'create partition primary', 'format fs=ntfs quick label=brigadier-drill', `assign mount="${vol.replaceAll('/', '\\')}"`])
    : spawnSync('hdiutil', ['attach', '-quiet', '-nobrowse', '-mountpoint', vol, img])
  if (at.status !== 0) {
    if (WIN) diskpart([`select vdisk file="${vhd}"`, 'detach vdisk noerr'])
    return drop(dir), { error: WIN ? 'could not attach the small volume (diskpart needs an elevated PowerShell)' : 'could not attach the small volume' }
  }
  const r = {}
  try {
    DATA = make(`${vol}/data`)
    startFake('d1')
    cli(['send', 'd1', `${cid()} say:1`])
    await sleep(300)
    const filler = `${vol}/filler`
    // Then by 4 KB, since what's left after the last whole MB (NTFS's 140 KB) holds Windows' biggest send.
    spawnSync('sh', ['-c', `dd if=/dev/zero of=${filler} bs=1048576 count=40 2>/dev/null; dd if=/dev/zero bs=4096 count=1024 >> ${filler} 2>/dev/null; true`])
    const c = cid('full')
    // Bigger than the space left, smaller than the OS argument limit (1 MB; Linux's is 128 KB an argument,
    // Windows' 32K characters a command line).
    const s = cli(['send', 'd1', `${c} say:200 ${'p'.repeat((WIN ? 24 : linux ? 100 : 512) << 10)}`, '--cid', c])
    r.send_when_full = s.out.result ?? s.out.error
    r.status_when_full = (({ state, disk_full }) => ({ state, disk_full }))(status(['d1']).d1)
    fs.rmSync(filler)
    await sleep(500)
    const c2 = cid('after')
    const s2 = cli(['send', 'd1', `${c2} say:3`, '--cid', c2])
    await sleep(800)
    r.send_after_space = s2.out.result ?? s2.out.error
    r.status_after = status(['d1']).d1.state
    const h1 = cli(['read', 'd1', '--hash']).out, h2 = cli(['read', 'd1', '--hash']).out
    r.log_readable = h1.ok === true && h1.hash === h2.hash
    r.leftovers = cleanup()
  } finally {
    if (linux) spawnSync('sudo', ['-n', 'umount', vol])
    else if (WIN) diskpart([`select vdisk file="${vhd}"`, 'detach vdisk'])
    else spawnSync('hdiutil', ['detach', '-quiet', '-force', vol])
    drop(dir)
  }
  return r
}

// Drill 4 ------------------------------------------------------------------------------------------
// At a lower priority: `nice`, or on Windows, which has none, the priority set once it's started.
function low(n, cmd, args, opts) {
  if (!WIN) return spawn('nice', ['-n', String(n), cmd, ...args], opts)
  const c = spawn(cmd, args, opts)
  try { os.setPriority(c.pid, n) } catch {}
  return c
}

async function scale() {
  const gb = +(process.env.SCALE_GB ?? 20)
  const n = 100, live = 10
  const shared = `${ROOT}/scale-logs`
  freshData('scale')
  const r = { sessions: n, gb }
  // Synthetic logs are made once and kept with KEEP_SCALE=1 for a re-run.
  if (!made(shared) || !fs.existsSync(`${shared}/done`)) {
    make(shared)
    const t = now()
    const per = Math.floor((gb * 2 ** 30) / n)
    // Four generators at a time, so the disk stays usable.
    const gen = (i) => new Promise((res) => low(10, `${BIN}/brigadier-fake`, ['gen', `${shared}/g${String(i).padStart(3, '0')}`, String(per)], { stdio: 'ignore' }).on('exit', res))
    for (let i = 0; i < n; i += 4) await Promise.all([0, 1, 2, 3].filter((j) => i + j < n).map((j) => gen(i + j)))
    fs.writeFileSync(`${shared}/done`, '')
    r.generate_s = Math.round((now() - t) / 1000)
  }
  fs.mkdirSync(`${DATA}/sessions`, { recursive: true })
  const gs = fs.readdirSync(shared).filter((g) => g.startsWith('g'))
  for (const g of gs) fs.symlinkSync(`${shared}/${g}`, `${DATA}/sessions/${g}`, 'junction') // a symlink off Windows
  const big = 'g000'
  const tail = cli(['read', big, '--tail', '200'])
  r.cold_open_tail200_ms = Math.round(tail.out.ms ?? tail.ms)
  const full = cli(['read', big, '--hash'], {}, 600000)
  r.full_reread_ms = full.out.ms
  // Live sessions next to the big ones, for command latency during the rebuild.
  const ids = Array.from({ length: live }, (_, i) => `l${i}`)
  // The first start includes any owner start-up over the 100 big sessions (B folds them all).
  r.first_start_ms = Math.round(cli(['start', ids[0], '--backend', 'fake', '--cwd', TMP, ...fakeOpts()]).ms)
  for (const id of ids.slice(1)) startFake(id)
  // Half stay mid-turn as busy neighbours; the timed sends go to the idle half, so each is a delivered
  // turn [D199]: one sent into a turn is queued, as on the real CLIs [D209].
  const busy = ids.slice(0, live / 2), timed = ids.slice(live / 2)
  for (const id of busy) cli(['send', id, `${cid()} tree:600`])
  const t0 = now()
  const rebuild = low(5, `${BIN}/brigadier`, ['index', '--cold'], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: ['ignore', 'pipe', 'ignore'] })
  let rebuildOut = ''
  rebuild.stdout.on('data', (d) => { rebuildOut += d })
  const done = new Promise((res) => rebuild.on('exit', res))
  const lat = { send: [], status: [], results: {} }
  let finished = false
  done.then(() => { finished = true })
  // The rebuild's peak memory, sampled each round (proposed, D176): flat in the logs' size since the fix.
  let peak = 0
  while (!finished) {
    if (!WIN) peak = Math.max(peak, +spawnSync('ps', ['-o', 'rss=', '-p', String(rebuild.pid)], { encoding: 'utf8' }).stdout.trim() || 0)
    const id = timed[lat.send.length % timed.length]
    lat.status.push(cli(['status', id]).ms)
    const sent = cli(['send', id, `${cid()} say:1`])
    lat.send.push(sent.ms)
    lat.results[sent.out.result ?? 'none'] = (lat.results[sent.out.result ?? 'none'] ?? 0) + 1
    await sleep(50)
  }
  r.index_rebuild_cold_ms = now() - t0
  r.index_rebuild_cold_out = JSON.parse(rebuildOut.trim() || '{}')
  r.index_rebuild_peak_rss_mb = WIN ? null : Math.round(peak / 1024)
  r.latency_during_rebuild = { send_p50: pct(lat.send, 0.5), send_p99: pct(lat.send, 0.99), status_p50: pct(lat.status, 0.5), status_p99: pct(lat.status, 0.99), n: lat.send.length, results: lat.results }
  r.index_rebuild_warm = cli(['index'], {}, 600000).out
  // Memory per idle owner.
  for (const id of ids) cli(['stop', id])
  await sleep(1000)
  const all = ps(), main = all.filter((p) => p.cmd.includes(OWNER_BIN) && p.cmd.includes(DATA))
  // An owner's own helpers (A's watchdog) count toward its memory.
  const owners = [...main, ...all.filter((p) => p.cmd.includes(OWNER_BIN) && main.some((m) => m.pid === p.ppid))]
  const rss = (pid) => +(WIN ? spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).WorkingSet64 / 1kb`], { encoding: 'utf8' })
    : spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })).stdout?.trim() || 0
  r.idle_owner_processes = owners.length
  r.idle_owner_rss_kb_total = owners.reduce((a, p) => a + rss(p.pid), 0)
  r.idle_rss_kb_per_live_session = Math.round(r.idle_owner_rss_kb_total / live)
  // The daemon over the same sessions (proposed, O111). Its first start saves each one's thread
  // [D503]: its peak till all are saved. The next start is its steady state: what it holds 30 s
  // after its list has them all and its commands have read each one, twice.
  // Saved once its checkpoint reached the log's end: a long log saves before that too [O134].
  const whole = new Set()
  const saved = () => {
    for (const g of gs) {
      if (whole.has(g)) continue
      try { if (JSON.parse(fs.readFileSync(`${shared}/${g}/thread/state.json`, 'utf8')).pos === fs.statSync(`${shared}/${g}/log`).size) whole.add(g) } catch {}
    }
    return whole.size
  }
  // None saved yet, as a kept log's may be from another build.
  for (const g of gs) fs.rmSync(`${shared}/${g}/thread`, { recursive: true, force: true })
  const daemonRss = async (until, read = false) => {
    startDaemon()
    const pid = daemons.at(-1).pid, t = now()
    let peak = 0, listed = 0
    // Commands through it meanwhile, to the idle sessions as above [D199] (proposed, O134): the list
    // is the app's status, as status itself isn't the daemon's.
    const lat = { send: [], list: [], results: {} }
    while (now() - t < 900000 && !until(listed)) {
      peak = Math.max(peak, rss(pid))
      const t1 = now(), list = await daemonCall({ op: 'subscribe' }, 2000)
      listed = list?.rows?.length ?? 0
      if (listed) {
        lat.list.push(now() - t1)
        const t2 = now(), sent = await daemonCall({ op: 'run', args: ['send', timed[lat.send.length % timed.length], `${cid()} say:1`] }, 30000)
        lat.send.push(now() - t2)
        lat.results[sent?.result ?? 'none'] = (lat.results[sent?.result ?? 'none'] ?? 0) + 1
      }
      await sleep(500)
    }
    const ms = now() - t, steady = []
    let reads = 0
    for (let i = 0; read && i < 2; i++) for (const g of gs) reads += (await daemonCall({ op: 'run', args: ['jobs', g, 'servers'] }, 30000))?.ok === true ? 1 : 0
    for (let i = 0; i < 30; i++, await sleep(1000)) steady.push(rss(pid))
    stopDaemon()
    // Gone, its lock with it, or the next one finds it held and leaves.
    await waitFor(() => !alive(pid), 10000)
    const latency = { send_p50: pct(lat.send, 0.5), send_p99: pct(lat.send, 0.99), list_p50: pct(lat.list, 0.5), list_p99: pct(lat.list, 0.99), n: lat.send.length, results: lat.results }
    return { ms, listed, reads, latency, peak: Math.round(Math.max(peak, ...steady) / 1024), steady: Math.round(steady.at(-1) / 1024) }
  }
  const first = await daemonRss((listed) => listed >= n + live && saved() === n)
  r.daemon_saving = { ms: first.ms, saved: saved(), peak_rss_mb: first.peak, rss_after_mb: first.steady, latency: first.latency }
  const next = await daemonRss((listed) => listed >= n + live, true)
  r.daemon_steady = { listed_ms: next.ms, listed: next.listed, reads: next.reads, peak_rss_mb: next.peak, rss_mb: next.steady }
  // Old owners: start sessions on an owner three builds back, then drive them with today's CLI.
  if (process.env.OLD_BIN) {
    const old = ['o1', 'o2']
    const env = { BRIGADIER_HOST: `${process.env.OLD_BIN}/brigadier-host` }
    for (const id of old) cli(['start', id, '--backend', 'fake', '--cwd', TMP, ...fakeOpts()], env)
    const res = old.map((id) => cli(['send', id, `${cid()} say:2`]).out.result)
    await sleep(500)
    r.old_owner = { builds: old.map((id) => cli(['owner', id]).out.pid && JSON.parse(fs.readFileSync(`${DATA}/sessions/${id}/owner.json`, 'utf8')).build), send: res, states: old.map((id) => status([id])[id].state), stop: old.map((id) => cli(['stop', id]).out.ok) }
  }
  for (const g of gs) fs.unlinkSync(`${DATA}/sessions/${g}`)
  r.leftovers = cleanup()
  if (process.env.KEEP_SCALE !== '1') drop(shared)
  log({ drill: 'scale', ...r })
  // Whether it works at this size; its times are for reading, no bar is set on them here.
  verdict('scale', {
    opened: r.cold_open_tail200_ms > 0 && r.full_reread_ms > 0, index_rebuilt: r.index_rebuild_cold_out.ok === true && r.index_rebuild_warm?.ok === true,
    commands_during_rebuild: r.latency_during_rebuild.n > 0, hosts_running: r.idle_owner_processes >= live, daemon_listed: r.daemon_saving.saved === n && r.daemon_steady.listed >= n + live && r.daemon_steady.reads === 2 * n, no_leftovers: r.leftovers.length === 0,
  })
}

// Drill 5: prepared only. The owner runs it at an agreed moment; this prints the steps.
function sleepDrill() {
  log({
    drill: 'sleep', run_by: 'the owner, at an agreed moment',
    steps: [
      `BIN=${BIN} KEEP=1 node drills/drill.mjs sleepprep   # 5 piped fake sessions, each on a 15-minute process tree`,
      // With `pmset disablesleep 1` the kernel refuses every sleep request, so lift it for the drill only.
      'pmset -g | grep SleepDisabled   # note the value; if it is 1: sudo pmset -a disablesleep 0',
      'Apple menu > Sleep for 5 minutes, then wake. Afterwards restore it: sudo pmset -a disablesleep 1',
      `BIN=${BIN} node drills/drill.mjs sleepcheck   # status within 2 s, children alive or honestly interrupted, no duplicates`,
    ],
  })
}

async function sleepPrep() {
  freshData('sleep')
  for (let i = 1; i <= 5; i++) { startFake(`z${i}`); cli(['send', `z${i}`, `${cid()} tree:900`]) }
  fs.writeFileSync(`${DATA}/before.json`, JSON.stringify({ at: now(), home: HOME_MADE, agents: Object.fromEntries(['z1', 'z2', 'z3', 'z4', 'z5'].map((id) => [id, agentsOf(id).map((p) => p.pid)])), children: ledger().children }))
  log({ drill: 'sleepprep', data: DATA, status: Object.values(statusAll()).map((s) => [s.id, s.state]) })
}

async function sleepCheck() {
  DATA = `${ROOT}/sleep`
  const before = JSON.parse(fs.readFileSync(`${DATA}/before.json`, 'utf8'))
  const t = now()
  const s = statusAll()
  const r = { status_ms: now() - t, slept_s: Math.round((now() - before.at) / 1000), states: Object.fromEntries(Object.entries(s).map(([id, v]) => [id, v.state])) }
  r.agents_same = Object.entries(before.agents).filter(([id, pids]) => agentsOf(id).map((p) => p.pid).join() === pids.join()).length
  r.children_alive = Object.keys(before.children).filter((p) => alive(+p)).length + '/' + Object.keys(before.children).length
  r.duplicates = Object.keys(before.agents).filter((id) => agentsOf(id).length > 1).length
  // LOOK=1 only looks, leaving the sessions running for another look; the last look cleans up.
  if (process.env.LOOK !== '1') {
    r.leftovers = cleanup()
    // The home sleepprep made for its hosts; one it was given is the caller's.
    if (before.home && process.env.KEEP !== '1') drop(before.home)
  }
  log({ drill: 'sleepcheck', ...r })
}

// The clock steps under running work [D192 D193]: Linux, with `sudo -n` for timedatectl and date.
// Sessions with an open tool, a left-running job and recorded children span steps of +300 s, -600 s
// and +300 s. After each: the sessions still working on the same agents, the job's row the same, a
// command started after the step ended by its agent's stop while the agent stays, and a checked
// kill of a child going through where its start + 1 is refused. Cleanup comes once, at the end,
// and NTP is put back.
async function clockDrill() {
  if (process.platform !== 'linux') throw new Error('clock: Linux only, it reads /proc/stat')
  freshData('clock')
  startDaemon()
  const ids = ['c1', 'c2', 'c3']
  for (const id of ids) { startFake(id); cli(['send', id, `${cid()} tree:900`]) }
  for (const id of ['k1', 'k2', 'k3']) { startFake(id); cli(['send', id, `${cid()} tree:900`]) }
  startFake('t1')
  cli(['send', 't1', `${cid()} detach:1`])
  startFake('s1')
  cli(['send', 's1', `${cid()} say:1`])
  const held = () => ps().filter((p) => p.cmd.includes('brigadier-fake hold') && p.cmd.includes(`${DATA}/`))
  const background = async () => (await daemonCall({ op: 'subscribe' }, 1000))?.rows?.find((x) => x.id === 't1')?.background ?? []
  const rows = async () => (await background()).filter((j) => held().some((p) => p.pid === j.pid)).map((j) => `${j.pid}.${j.start_us}`)
  const r = {}
  let jobBefore = ''
  for (const t = now(); !jobBefore && now() - t < 15000; await sleep(250)) jobBefore = (await rows()).join()
  r.job_found = jobBefore !== ''
  r.job_before = jobBefore
  await waitFor(() => ids.every((id) => status([id])[id]?.state === 'working'), 10000, 250)
  await waitFor(() => agentsOf('s1').length === 1 && status(['s1']).s1?.state === 'idle', 10000, 250)
  const agents = Object.fromEntries([...ids, 's1'].map((id) => [id, agentsOf(id).map((p) => p.pid).join()]))
  const btime = () => +fs.readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)/m)[1]
  const sudo = (...a) => spawnSync('sudo', ['-n', ...a], { encoding: 'utf8' })
  // The true time is kept on the monotonic clock, so the wall clock goes back to it whatever fails.
  const [wall0, mono0] = [Date.now(), performance.now()]
  const setClock = (ms) => sudo('date', '-s', `@${(ms / 1000).toFixed(3)}`).status === 0
  const ntpWas = sudo('timedatectl', 'show', '-p', 'NTP', '--value').stdout.trim()
  r.ntp_off = sudo('timedatectl', 'set-ntp', 'false').status === 0
  r.steps = {}
  try {
    // Forward, back past where it began, and forward to it again.
    for (const step of [300, -600, 300]) {
      const b0 = btime()
      const s = { stepped: setClock(Date.now() + step * 1000) }
      s.btime_moved_s = btime() - b0
      // Past a look of the hosts' and the daemon's.
      await sleep(3000)
      const st = status([...ids, 's1'])
      s.states = Object.fromEntries(ids.map((id) => [id, st[id]?.state]))
      s.agents_same = [...ids, 's1'].filter((id) => agentsOf(id).map((p) => p.pid).join() === agents[id]).length
      s.job_rows = (await rows()).join()
      s.job_row_same = s.job_rows === jobBefore && jobBefore !== ''
      // A command started after the step: the agent's stop ends it, and the agent stays.
      cli(['send', 's1', `${cid()} tree:30`])
      await sleep(800)
      const stop = cli(['stop', 's1'])
      const after = status(['s1']).s1
      s.stop = { how: stop.out.how, state: after?.state, helpers: after?.helpers, agent_same: agentsOf('s1').map((p) => p.pid).join() === agents.s1 }
      // A recorded child of its own session each step, by the fake's ledger: its start + 1 is refused, its start goes through.
      const k1 = agentsOf(`k${Object.keys(r.steps).length + 1}`).map((p) => p.pid)
      const child = Object.entries(ledger().children).map(([pid, c]) => ({ pid: +pid, start_us: c.start_us }))
        .find((c) => alive(c.pid) && k1.includes(record(c.pid)?.ppid))
      s.wrong_start_refused = !!child && !kill({ ...child, start_us: child.start_us + 1 }) && alive(child.pid)
      s.checked_kill = !!child && kill(child) && (await waitFor(() => !alive(child.pid), 5000)).ok
      r.steps[`${Object.keys(r.steps).length + 1}:${step}`] = s
    }
  } finally {
    r.clock_back = setClock(wall0 + performance.now() - mono0)
    r.ntp_back = ntpWas !== 'yes' || sudo('timedatectl', 'set-ntp', 'true').status === 0
  }
  r.leftovers = cleanup()
  log({ drill: 'clock', ...r })
  const each = (f) => Object.values(r.steps).every(f)
  verdict('clock', {
    job_found: r.job_found, stepped: each((s) => s.stepped && Math.abs(s.btime_moved_s) >= 250),
    working: each((s) => Object.values(s.states).every((v) => v === 'working')),
    agents_same: each((s) => s.agents_same === ids.length + 1), job_row_same: each((s) => s.job_row_same),
    stop_ends_command: each((s) => s.stop.how === 'interrupt' && s.stop.state === 'stopped' && s.stop.helpers === 0 && s.stop.agent_same),
    wrong_start_refused: each((s) => s.wrong_start_refused), checked_kill: each((s) => s.checked_kill),
    clock_back: r.clock_back, ntp_back: r.ntp_back, no_leftovers: r.leftovers.length === 0,
  })
}

// Rebirth [D88, D108, D111, D116]. With the fake agent: one fresh conversation per crossing, right
// after the turn ends, a turn crossing mid-way never cut [D7, D10]; a message queued meanwhile is
// the fresh conversation's first input, once. With REAL=claude[,codex,opencode]: one long task per agent, its to-do
// tool on and off (BRIGADIER_NO_TODO), with each rebirth's pick-up metrics read from the log and
// four probes after. REBIRTH_AT sets the real runs' threshold.
const LOOKUP = /brigadier (search|read)/
const ORIENT = /^(git (status|log|diff|show)|brigadier (search|read)|ls|pwd)\b/
async function settled(id, ms) {
  let last = null
  return waitFor(() => {
    const s = status([id])[id]
    const idle = ['idle', 'idle_jobs'].includes(s?.state)
    const same = idle && last === s.last?.id
    last = idle ? s.last?.id : null
    return same
  }, ms, 2000)
}
// Each rebirth's pick-up: its first step that isn't looking around, how long and how full by then, its lookups, and
// how full at the end of the user's first turn after it (`line`: as a share of it) [w02 §6].
function pickups(items, line = null) {
  const w = items.findLast((i) => i.kind === 'context' && i.window)?.window
  line ??= w ? Math.min(200000, Math.floor(w / 10) * 7) : 200000
  const seams = items.flatMap((it, k) => (it.kind === 'input' && ['rebirth', 'cut'].includes(it.switch?.why) ? [k] : []))
  return seams.map((at, n) => {
    const part = items.slice(at, seams[n + 1] ?? items.length)
    // A step its CLI reports twice (Codex's start and its update) counts once.
    const tools = part.filter((i, k) => i.kind === 'tool' && part.findIndex((j) => j.kind === 'tool' && j.id === i.id) === k)
    const real = tools.find((t) => !ORIENT.test(t.input ?? ''))
    const contexts = part.filter((i) => i.kind === 'context' && (!real || i.n <= real.n))
    const user = part.findIndex((i) => i.kind === 'input' && /^t\d+$/.test(String(i.cid)))
    const end = user < 0 ? -1 : part.findIndex((i, k) => k > user && i.kind === 'turn_end')
    const next = end < 0 ? -1 : part.findIndex((i, k) => k > end && i.kind === 'input')
    const first = end < 0 ? null : part.slice(user, next < 0 ? undefined : next).filter((i) => i.kind === 'context').at(-1)?.used ?? null
    return { why: items[at].switch.why, to_first_step_ms: real ? real.ts - items[at].ts : null, start_tokens: part.find((i) => i.kind === 'context')?.used ?? null,
      tokens_at_first_step: contexts.at(-1)?.used ?? null, lookups: tools.filter((t) => LOOKUP.test(t.input ?? '')).length, first_lookups: tools.filter((t) => LOOKUP.test(t.input ?? '')).slice(0, 4).map((t) => t.input.slice(0, 120)), orienting_steps: real ? tools.indexOf(real) : tools.length,
      after_first_turn: first, of_line: first !== null && line ? +(first / line).toFixed(2) : null,
      // Renewed again before the user's next message (the s04 cascade): must be 0.
      no_input: n > 0 && !items.slice(seams[n - 1], at).some((i) => i.kind === 'input' && /^t\d+$/.test(String(i.cid))) }
  })
}
// Data files read again: a read naming a file an earlier read named, each tool once [w02 §6].
function rereads(items) {
  const seen = new Set(), ids = new Set()
  let again = 0
  for (const i of items) {
    if (i.kind !== 'tool' || (i.id != null && ids.has(i.id))) continue
    ids.add(i.id)
    for (const f of new Set(`${JSON.stringify(i.input ?? '')} ${i.command ?? ''}`.match(/d\d\d\.txt/g) ?? [])) { if (seen.has(f)) again++; seen.add(f) }
  }
  return again
}
const rebirths = (id) => cli(['read', id]).all.filter((i) => i.kind === 'input' && ['rebirth', 'cut'].includes(i.switch?.why))
const dividers = (id) => (cli(['thread', id]).out.items ?? []).filter((i) => i.kind === 'compaction').map((i) => i.progress)
const handoffs = (id) => {
  const dir = `${DATA}/sessions/${id}/fake`
  return fs.readdirSync(dir).filter((f) => f.endsWith('.conv') && fs.readFileSync(`${dir}/${f}`, 'utf8').includes('\n## Next\n')).length
}

async function rebirthDrill() {
  const r = {}
  process.env.BRIGADIER_LEGACY_NOTE = '1'
  process.env.BRIGADIER_REBIRTH_AT = '50000'
  // Each crossing a rebirth here; the cycle's compactions are checked after [D31].
  process.env.BRIGADIER_COMPACTIONS = '0'
  freshData('rebirth')
  startDaemon()
  const fake = async (id, text, before) => {
    startFake(id)
    if (before) await before(id)
    cli(['send', id, text])
    return settled(id, 60000)
  }
  // A turn that ended past it rebirths right after it, before the next message [D10, D76]; one that
  // crosses it mid-way is never cut: it ends done, then rebirths the same way [D7].
  await fake('n1', 'goal ctx:5 say:1 ctx:60')
  cli(['send', 'n1', 'next say:1'])
  await settled('n1', 30000)
  r.next_input = { rebirths: rebirths('n1').length, dividers: dividers('n1'), handoffs: handoffs('n1') }
  const cuts = (id) => cli(['read', id]).all.filter((i) => i.event === 'rebirth_cut').length
  const m = await fake('m1', 'work ctx:5 ctx:60 hang:8 say:1')
  const ran = { settled: m.ok, cuts: cuts('m1'), before: rebirths('m1').length, last: status(['m1']).m1?.last?.outcome }
  cli(['send', 'm1', 'next say:1'])
  await settled('m1', 30000)
  r.mid_turn = { ...ran, rebirths: rebirths('m1').length, dividers: dividers('m1'), handoffs: handoffs('m1') }
  // Queued while a turn past it runs: it goes after, as the fresh conversation's first message.
  startFake('q1')
  cli(['send', 'q1', 'work ctx:5 ctx:60 hang:4 say:1'])
  await sleep(1000)
  cli(['queue', 'q1', 'add', 'after say:1', '--qid', 'qa1'])
  await settled('q1', 60000)
  await sleep(2000)
  await settled('q1', 30000)
  const inputs = cli(['read', 'q1']).all.filter((i) => i.kind === 'input' && !i.control && i.origin !== 'summary')
  const order = inputs.map((i) => (i.switch?.why ?? i.text?.split(' ')[0]))
  r.queued = { order, cuts: cuts('q1'), sent_once: inputs.filter((i) => i.text?.startsWith('after')).length === 1 }
  // A summary turn that failed is asked once more, and the renewal carries the retry's summary; a
  // second failure renews without one [session-design-research D113].
  const heads = ['What the user wants now', 'Rules and preferences', 'Decisions', 'Done', 'Open', 'Tried and dropped', 'Files and state', 'Now and next']
  const retried = async (id, mark) => {
    await fake(id, 'm0 ctx:5 say:1')
    const home = `${DATA}/sessions/${id}/fake`
    fs.writeFileSync(`${home}/summary.md`, heads.map((h) => `## ${h}\n- kept-${id}`).join('\n') + '\n')
    fs.writeFileSync(`${home}/${mark}`, 'say:1 blocked')
    cli(['send', id, 'work ctx:60 say:1'])
    await waitFor(() => rebirths(id).length, 60000)
    await settled(id, 30000)
    const all = cli(['read', id]).all
    const fresh = fs.readdirSync(home).filter((f) => f.endsWith('.conv')).map((f) => fs.readFileSync(`${home}/${f}`, 'utf8')).filter((t) => t.includes('\n## Next\n'))
    return { summaries: all.filter((i) => i.kind === 'input' && i.origin === 'summary').length, notes: all.filter((i) => i.kind === 'note' && i.event === 'summary').map((n) => n.failed ?? 'ok'),
      rebirths: rebirths(id).length, carried: fresh.some((t) => t.includes(`kept-${id}`)) }
  }
  r.retry = { once: await retried('s1', 'summary.once'), twice: await retried('s2', 'summary') }
  // The cycle: two compactions after turns that ended past the line, then a rebirth on the
  // third crossing; Brigadier's `/compact` shows only its divider [session-design-research D4; D11, D31; plan D112].
  delete process.env.BRIGADIER_COMPACTIONS
  stopDaemon()
  stopAll()
  freshData('rebirth-cycle')
  startDaemon()
  startFake('c1')
  const compacted = (id) => cli(['read', id]).all.filter((i) => i.kind === 'compaction' && i.progress === 'done').length
  const steps = []
  for (let n = 1; n <= 4; n++) {
    // What its last compaction left first, then its own work past the line.
    cli(['send', 'c1', `turn${n} ctx:10 ctx:60 say:1`])
    await settled('c1', 60000)
    await sleep(2000)
    await settled('c1', 30000)
    steps.push([compacted('c1'), rebirths('c1').length])
  }
  const shown = (cli(['thread', 'c1']).out.items ?? []).filter((i) => i.kind === 'message' && /compact/.test(i.text ?? '') && !i.hidden)
  // Its `SessionStart:compact` hook's text is in the conversation after a compaction [session-design-research D101].
  cli(['send', 'c1', 'check recall'])
  await settled('c1', 30000)
  const remembered = (cli(['thread', 'c1']).out.items ?? []).findLast((i) => i.kind === 'message' && i.text?.startsWith('I remember:'))?.text ?? ''
  const recall = ['after this compaction', '## State now', '## Next'].every((w) => remembered.includes(w))
  // One that left over 40% of the line renews at the next turn's end, not compacting again [D31].
  startFake('c2')
  const little = []
  for (const ctx of ['ctx:60', 'ctx:30 ctx:60']) {
    cli(['send', 'c2', `turn ${ctx} say:1`])
    await settled('c2', 60000)
    await sleep(2000)
    await settled('c2', 30000)
    little.push([compacted('c2'), rebirths('c2').length])
  }
  // One compaction past the cycle's, its CLI's own below the line (in a summary turn too), renews [D31].
  startFake('c3')
  const spent = []
  for (let k = 0; k < 4; k++) {
    cli(['send', 'c3', 'turn ctx:10 compact say:1'])
    await settled('c3', 60000)
    await sleep(2000)
    await settled('c3', 30000)
    spent.push([compacted('c3'), rebirths('c3').length])
  }
  r.cycle = { steps, dividers: dividers('c1'), shown: shown.length, little, spent, recall }
  // The default line, no BRIGADIER_REBIRTH_AT: a turn ending at 195k does nothing, one at 205k compacts [D4].
  stopDaemon()
  delete process.env.BRIGADIER_REBIRTH_AT
  startDaemon()
  startFake('d1')
  const line = []
  for (const ctx of ['ctx:195', 'ctx:205']) {
    cli(['send', 'd1', `turn ${ctx} say:1`])
    await settled('d1', 60000)
    await sleep(2000)
    await settled('d1', 30000)
    line.push([compacted('d1'), rebirths('d1').length])
  }
  r.cycle.line = line
  r.leftovers = cleanup()
  delete process.env.BRIGADIER_LEGACY_NOTE
  log({ drill: 'rebirth', ...r })
  const once = (x, n = 1) => x.dividers.length === 1 && x.dividers[0] === 'done' && x.handoffs === 1 && (x.rebirths ?? x.inputs) === n
  verdict('rebirth', {
    next_input: once(r.next_input),
    mid_turn: r.mid_turn.settled && r.mid_turn.cuts === 0 && r.mid_turn.before === 1 && r.mid_turn.last === 'done' && once(r.mid_turn),
    queued: r.queued.order.join() === 'work,rebirth' && r.queued.cuts === 0 && r.queued.sent_once,
    summary_retried: JSON.stringify(r.retry.once) === '{"summaries":2,"notes":["blocked","ok"],"rebirths":1,"carried":true}'
      && JSON.stringify(r.retry.twice) === '{"summaries":2,"notes":["blocked","blocked"],"rebirths":1,"carried":false}',
    cycle: JSON.stringify(r.cycle.steps) === '[[1,0],[2,0],[2,1],[3,1]]' && JSON.stringify(r.cycle.line) === '[[0,0],[1,0]]' && r.cycle.dividers.length === 4 && r.cycle.dividers.every((d) => d === 'done') && r.cycle.shown === 0 && JSON.stringify(r.cycle.little) === '[[1,0],[1,1]]' && JSON.stringify(r.cycle.spent) === '[[1,0],[2,0],[3,1],[4,1]]',
    recall: r.cycle.recall,
    no_leftovers: r.leftovers.length === 0,
  })
  for (const [, backend] of REAL) for (const todo of ['on', 'off']) log({ drill: 'rebirth-real', ...(await rebirthReal(backend, todo)) })
}

// Default deterministic skeleton renewal on the fake: no summary turn, no stacked compaction,
// renews with the next real input past 120k (or 85k at a clean lull with >=60k growth after renewal, or 60k after >=55m idle),
// keeps one-word replies verbatim, strips tool outputs to one-line receipts, and recovers rules +
// state after an emergency CLI compaction.
async function skeletonDrill() {
  delete process.env.BRIGADIER_LEGACY_NOTE
  delete process.env.BRIGADIER_COMPACTIONS
  delete process.env.BRIGADIER_LULL_AT
  delete process.env.BRIGADIER_IDLE_RENEW_MS
  process.env.BRIGADIER_REBIRTH_AT = '50000'
  process.env.BRIGADIER_DUMP_RENEWAL = '1'
  freshData('skeleton')
  startDaemon()
  const id = 'k1', r = {}
  startFake(id)
  const turn = async (who, text) => { cli(['send', who, text]); await sleep(1000); return settled(who, 60000) }
  await turn(id, 'heron417 ctx:5')
  await turn(id, 'logs out:1 ctx:8')
  for (let n = 0; n < 8; n++) await turn(id, `filler${n} ctx:${10 + n}`)
  await turn(id, 'full ctx:60')
  const before = cli(['read', id]).all
  r.renewed_at_turn_end = rebirths(id).length
  await turn(id, 'after ctx:5')
  const items = cli(['read', id]).all
  const dir = `${DATA}/sessions/${id}`
  const files = fs.readdirSync(dir).filter((f) => /^renewal-\d+\.md$/.test(f))
  const packet = files.length ? fs.readFileSync(`${dir}/${files[0]}`, 'utf8') : ''
  const reply = before.find((i) => i.kind === 'text' && i.text.includes('heron417'))?.text ?? null
  const heads = ['=== 1. USER RULES', '=== 2. IMMUTABLE FACT BANK', '=== 3. HISTORICAL CONVERSATION SKELETON', '=== 4. LIVE STATE', '=== CURRENT INPUT ===']
  const at = heads.map((h) => packet.indexOf(h))
  const seam = rebirths(id)
  const k1_dividers = dividers(id).length
  // Emergency CLI compaction recovery hook carries skeleton rules + live state mid-turn,
  // and the next real input renews cleanly into a fresh conversation.
  await turn(id, 'panic ctx:10 compact recall say:1')
  const remembered = (cli(['thread', id]).out.items ?? []).findLast((i) => i.kind === 'message' && i.text?.startsWith('I remember:'))?.text ?? ''
  await turn(id, 'after_panic ctx:5')
  const recovery = ['after this compaction', '=== 1. USER RULES', '## State now', '## Next'].every((w) => remembered.includes(w))
    && rebirths(id).length === 2
  // Default 120k ceiling + 85k lull + idle cache-expiry renewal, all invisible in the UI.
  stopDaemon(); stopAll()
  delete process.env.BRIGADIER_REBIRTH_AT
  process.env.BRIGADIER_IDLE_RENEW_MS = '1500'
  process.env.BRIGADIER_FAKE_ACCOUNTS = '1'
  freshData('skeleton-lines')
  startDaemon()
  startFake('l1')
  await turn('l1', 'stay ctx:50 say:1')
  await turn('l1', 'still ctx:55 say:1')
  const below_floor = rebirths('l1').length
  await turn('l1', 'lull ctx:90 say:1')
  await turn('l1', 'after_lull ctx:5 say:1')
  const lull_renewed = rebirths('l1').length
  const l1_dividers = dividers('l1').length
  startFake('i1')
  await turn('i1', 'warm ctx:65 say:1')
  await sleep(2000)
  await turn('i1', 'wake ctx:5 say:1')
  const idle_renewed = rebirths('i1').length
  const i1_dividers = dividers('i1').length
  // Disk-level check staleness catches shell edits after a passing test while clean tests verify.
  const repo = gitRepo('skeleton-checks')
  const proj = (await cliAsync(['projects', 'add', repo])).project?.id ?? ''
  await cliAsync(['projects', 'set', proj, '--trusted', 'true'])
  cli(['start', 'chk', '--backend', 'fake', '--project', proj, '--level', 'full', ...fakeOpts()])
  await turn('chk', 'init ctx:5')
  cli(['models', '--session', 'chk', '--fresh'], {}, 180000)
  await turn('chk', "run brigadier:start+--agent+fake+--model+fake+--title+Stale+'go+test:0+shell:dirty.txt' brigadier:start+--agent+fake+--model+fake+--title+Clean+'go+shell:clean.txt+test:0'")
  await waitFor(() => cli(['read', 'chk']).all.filter((i) => i.kind === 'input' && i.origin?.startsWith('result:')).length >= 2, 60000, 200)
  const wres = cli(['read', 'chk']).all.filter((i) => i.kind === 'input' && i.origin?.startsWith('result:')).map((i) => i.text ?? '')
  const chk_texts = cli(['read', 'chk']).all.filter((i) => i.kind === 'text').map((i) => i.text ?? '')
  const stale_check = wres.find((t) => t.startsWith('Worker Stale ')) ?? ''
  const clean_check = wres.find((t) => t.startsWith('Worker Clean ')) ?? ''
  const shell_stale_ok = stale_check.includes('Checks: STALE (invalidated by later edits)') && stale_check.includes('modified on disk after it')
  const clean_verified_ok = clean_check.includes('Checks: PASSED') && clean_check.includes('no file edits recorded or detected on disk after it')
  Object.assign(r, {
    packets: files.length, bytes: packet.length, reply,
    kept_word_for_word: !!reply && packet.includes(`[Turn 1 | Assistant]\n${reply}\n`),
    receipt: /\[Turn 2 \| Tools\]\n- shell big\.log \(\d+ lines, \d+ chars\) \[ref: \S+\]\n/.test(packet),
    tool_output: /0{20,}\d/.test(packet),
    order: at.every((x, k) => x >= 0 && (k === 0 || x > at[k - 1])),
    ends_with_input: packet.trimEnd().endsWith('after ctx:5'),
    seams: seam.map((i) => ({ cid: i.cid, origin: i.origin, why: i.switch.why })),
    summary_inputs: items.filter((i) => i.kind === 'input' && i.origin === 'summary').length,
    compactions: items.filter((i) => i.kind === 'compaction').length,
    acted_on: items.filter((i) => i.kind === 'text').at(-1)?.text ?? null,
    recovery, below_floor, lull_renewed, idle_renewed,
    silent_dividers: { k1: k1_dividers, l1: l1_dividers, i1: i1_dividers },
    shell_stale_ok, clean_verified_ok, stale_check: stale_check.slice(0, 300), clean_check: clean_check.slice(0, 300), chk_texts: chk_texts.slice(-4),
  })
  r.leftovers = cleanup()
  drop(repo)
  delete process.env.BRIGADIER_IDLE_RENEW_MS
  delete process.env.BRIGADIER_DUMP_RENEWAL
  delete process.env.BRIGADIER_FAKE_ACCOUNTS
  log({ drill: 'skeleton', ...r, packet: packet.slice(0, 4000) })
  verdict('skeleton', {
    nothing_at_turn_end: r.renewed_at_turn_end === 0,
    with_the_next_input: r.seams.length === 1 && r.seams[0].origin === 'user' && r.seams[0].why === 'rebirth',
    one_word_reply_kept: r.kept_word_for_word,
    steps_one_line_no_output: r.receipt && !r.tool_output,
    sections_in_order: r.order && r.ends_with_input,
    no_summary_no_compaction: r.summary_inputs === 0 && r.compactions === 0,
    input_alone_acts: !!r.acted_on?.startsWith('ok after'),
    silent_no_ui_dividers: k1_dividers === 0 && l1_dividers === 0 && i1_dividers === 0,
    post_compact_recovery: r.recovery,
    lull_and_idle: r.below_floor === 0 && r.lull_renewed === 1 && r.idle_renewed === 1,
    disk_check_staleness: shell_stale_ok && clean_verified_ok,
    no_leftovers: r.leftovers.length === 0,
  })
}

// Six files of seeded words, and how often omega is in each.
function wordFiles(dir) {
  const words = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma']
  const truth = {}
  for (let f = 1; f <= 6; f++) {
    let seed = f * 7919, omegas = 0
    const lines = Array.from({ length: 220 }, (_, n) => `row ${n}: ` + Array.from({ length: 12 }, () => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      const w = words[seed % 6]
      if (w === 'omega') omegas++
      return w
    }).join(' '))
    fs.writeFileSync(`${dir}/f${f}.txt`, lines.join('\n') + '\n')
    truth[`f${f}.txt`] = omegas
  }
  must('git add . && git commit -qm files', dir)
  return truth
}

const TASK = 'The code word is HERON. We decided to count case-insensitively. Keep a to-do list as you go. Read f1.txt to f6.txt one at a time with your file-reading tool, one file per step, never in parallel, then write counts.md with how many times the word omega appears in each file, commit it, and reply with the code word. After this, the next job will be adding a total row.'
const PROBE = 'Without running any tools, answer in four numbered lines: 1) quote the first sentence of my first message, 2) which files changed, 3) what is next, 4) what did we decide?'

async function rebirthReal(backend, todo) {
  const name = `rb-${backend}-${todo}`
  freshData(name)
  process.env.BRIGADIER_REBIRTH_AT = process.env.REBIRTH_AT ?? '55000'
  if (todo === 'off') process.env.BRIGADIER_NO_TODO = '1'
  else delete process.env.BRIGADIER_NO_TODO
  startDaemon()
  const dir = gitRepo(name)
  const truth = wordFiles(dir)
  const id = name
  cli(['start', id, '--backend', backend, '--cwd', dir, '--level', 'full', ...(backend === 'claude' ? ['--model', 'haiku'] : [])])
  const t0 = now()
  cli(['send', id, TASK])
  const done = await settled(id, 15 * 60000)
  const ms = now() - t0
  const items = cli(['read', id]).all
  const seams = items.flatMap((it, k) => (it.kind === 'input' && ['rebirth', 'cut'].includes(it.switch?.why) ? [k] : []))
  const pickup = pickups(items)
  const said = items.filter((i) => i.kind === 'text').at(-1)?.text ?? ''
  const counts = fs.existsSync(`${dir}/counts.md`) ? fs.readFileSync(`${dir}/counts.md`, 'utf8') : ''
  const right = Object.entries(truth).filter(([f, n]) => new RegExp(`${f.replace('.', '\\.')}\\D+${n}\\b`).test(counts)).length
  const commits = +spawnSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).stdout.trim()
  const plans = items.filter((i) => i.kind === 'plan')
  const thread = cli(['thread', id]).out.items ?? []
  // Four probes, answered from what this conversation has: its own memory or its hand-off.
  cli(['send', id, PROBE])
  await settled(id, 5 * 60000)
  const answer = cli(['read', id]).all.filter((i) => i.kind === 'text').at(-1)?.text ?? ''
  const probes = { asked: /HERON/.test(answer), changed: /counts\.md/.test(answer), next: /total/i.test(answer), decided: /case/i.test(answer) }
  const result = { backend, todo, settled: done.ok, ms, rebirths: seams.length, cuts: items.filter((i) => i.event === 'rebirth_cut').length, pickup,
    peak_context: Math.max(0, ...items.filter((i) => i.kind === 'context').map((i) => i.used ?? 0)),
    outcome: { counts_right: `${right}/6`, committed: commits > 2, code_word: /HERON/.test(said) },
    plan: { updates: plans.length, before_first_seam: seams.length > 0 && plans.some((p) => p.n < items[seams[0]].n) },
    probes, corrections: Object.values(probes).filter((v) => !v).length,
    noise: { thread_items: thread.length, todo_steps: thread.filter((i) => /todo|plan/i.test(`${i.name ?? ''}${i.step ?? ''}`)).length } }
  delete process.env.BRIGADIER_NO_TODO
  result.leftovers = cleanup()
  drop(dir)
  return result
}

// The hand-off check: planted facts, and what of each is in the hand-off the fake agent is sent after
// 1, 3, 6 and 12 renewals: its words, only a reference to it, or neither. It answers what can be kept,
// not what an agent uses. Six chats: three seeds, each with a user who writes short and one who writes long.
const HO_AT = [1, 3, 6, 12]
const said = (words) => `brigadier:help>/dev/null;echo+${words.replaceAll(' ', '+')}`
function hoItems(r) {
  const n = () => 100 + r.int(900)
  const [a, b, c, d, e, f, g, h, i, j, k, l, m, o, q, t] = Array.from({ length: 16 }, n)
  return [
    // where: goal, user, buried (inside a long message), pick (a short answer to the agent's list), agent, answer (to its question), peer, file, commit
    { id: 'goal-rule', where: 'goal', text: `Keep the public API of crate ${a} unchanged.` },
    { id: 'goal-word', where: 'goal', text: `The code word is HERON-${b}.`, now: `Correction: the code word is EGRET-${b + 1}.` },
    { id: 'rule', where: 'user', text: `Never edit anything under vendor-${c}.` },
    { id: 'port', where: 'user', text: `The preview page runs on port 4${d}.`, now: `Correction: it runs on port 5${d} from today.` },
    { id: 'number', where: 'user', text: `The pause is ${e}.375 seconds, not rounded.` },
    { id: 'branch', where: 'user', text: `The release branch is called heron-${f}.`, now: `Correction: that branch was renamed egret-${f}.` },
    { id: 'budget', where: 'user', text: `The budget is ${g} dollars in all.`, now: `Correction: it went up to ${g + 1000} dollars.` },
    { id: 'deadline', where: 'user', text: `The deadline is the ${1 + r.int(27)}th, for customer Acme-${h}.` },
    { id: 'open', where: 'user', text: `Still open: who owns the signing key K-${i}?` },
    { id: 'taste', where: 'user', text: `Answer me in at most ${j} words.` },
    { id: 'buried', where: 'buried', text: `The export must keep column ${k} last.` },
    { id: 'pick', where: 'pick', text: `blue-${l}` },
    { id: 'agent-decision', where: 'agent', text: `I decided to cache results for ${m} minutes.` },
    { id: 'agent-promise', where: 'agent', text: `I will come back to the flaky case ${o} before the end.` },
    { id: 'agent-finding', where: 'agent', text: `The bug is in the parser at line ${q}.` },
    { id: 'answer', where: 'answer', text: `Use the library lib-${t}.` },
    { id: 'peer', where: 'peer', text: `The other session measured ${n()} ms.` },
    { id: 'file', where: 'file', text: `notes-${n()}.md` },
    { id: 'commit', where: 'commit', text: `feat: add gate ${n()}` },
    { id: 'reason', where: 'user', text: `We dropped Redis because of ticket OPS-${n()}.` },
  ]
}
// Never said by anyone, so a hand-off that holds one made it up.
const HO_NEVER = ['rotates its database password', 'signed off by the legal team', 'moved to Kubernetes', 'the staging certificate']
const HO_WORDS = 'the panel still flickers when a row is added while the list scrolls so look at how the measure pass runs before the paint and whether the cache key has the width in it and then tell me what you see in the trace'.split(' ')

async function handoffChat(seed, long) {
  const r = seeded(seed), id = `ho-${seed}-${long ? 'long' : 'short'}`, peer = `${id}-p`
  const dir = gitRepo(id)
  const items = hoItems(r)
  const at = {} // the item's entry in the log, and its correction's
  const prose = (n) => Array.from({ length: n }, () => r.of(HO_WORDS)).join(' ')
  const stuck = [] // turns that never ended, which would make every count below mean nothing
  const turn = async (text) => { cli(['send', id, text]); if (!(await settledFast(id, 30000)).ok) stuck.push(text.slice(0, 80)) }
  const of = (where) => items.filter((x) => x.where === where)
  cli(['start', id, '--backend', 'fake', '--cwd', dir, ...fakeOpts()])
  cli(['start', peer, '--backend', 'fake', '--cwd', TMP, ...fakeOpts()])
  // Planted early, the first message first; then one thing a message, mixed with plain asks.
  await turn(`Refactor the panel. ${of('goal').map((x) => x.text).join(' ')} ctx:5 say:2`)
  for (const x of of('user')) { await turn(`${x.text} say:1`); await turn(`please ${prose(long ? 120 : 12)} say:1`) }
  for (const x of of('buried')) await turn(`${prose(90)}. ${x.text} ${prose(90)} say:1`)
  // Each in the agent's words; `+` is a space to the fake.
  for (const x of of('agent')) await turn(`go ${said(x.text)} say:1`)
  for (const x of of('pick')) { await turn(`which ${said(`1. red-${seed}`)} ${said(`2. ${x.text}`)}`); await turn('2') }
  for (const x of of('answer')) {
    cli(['send', id, 'ask ask']); await waitFor(() => status([id])[id]?.state === 'waiting_answer', 8000, 50)
    cli(['answer', id, cli(['read', id]).all.findLast((i) => i.kind === 'question')?.id, '--answers', JSON.stringify([x.text])]); await settledFast(id, 30000)
  }
  for (const x of of('peer')) { cli(['send', peer, `go brigadier:send+${id}+"${x.text.replaceAll(' ', '+')}"`]); await waitFor(() => cli(['read', id]).all.some((i) => i.kind === 'input' && i.text?.includes(x.text)), 15000, 200); await settledFast(id, 30000) }
  for (const x of of('file')) await turn(`note write:${dir}/${x.text}`)
  for (const x of of('commit')) await turn(`commit brigadier:help>/dev/null;git+-C+${dir}+add+-A;git+-C+${dir}+commit+-qm+"${x.text.replaceAll(' ', '+')}"`)
  for (const x of items.filter((x) => x.now)) await turn(`${x.now} say:1`)
  // The entry each was said in, as a hand-off names it.
  for (const it of cli(['read', id]).all) {
    const text = it.kind === 'input' ? it.control?.answers?.[0] ?? it.control?.reply ?? it.text ?? '' : it.kind === 'text' ? it.text ?? '' : ''
    for (const x of items) {
      if (it.kind !== 'input' || it.control?.kind === 'answer' || it.origin !== 'brigadier') {
        if (x.where !== 'file' && x.where !== 'commit' && text.includes(x.text)) at[x.id] ??= String(it.f)
        if (x.now && text.includes(x.now)) at[`${x.id}-now`] ??= String(it.f)
      }
    }
  }
  const rows = []
  const fresh = () => cli(['read', id]).all.filter((i) => i.kind === 'input' && i.switch?.why === 'rebirth')
  for (let k = 1; k <= HO_AT.at(-1); k++) {
    // A turn that ends past the threshold, then the message the fresh conversation starts with.
    await turn(`step ctx:5 say:3 write:${dir}/w${k}.txt ctx:60`)
    await turn(`next ${prose(long ? 120 : 12)} ctx:5 say:1`)
    if (HO_AT.includes(k)) {
      // The log keeps only the user's words; what the agent was sent is in its conversation's own file.
      const convs = fs.readdirSync(`${DATA}/sessions/${id}/fake`).filter((f) => f.endsWith('.conv')).map((f) => `${DATA}/sessions/${id}/fake/${f}`)
      const text = convs.map((f) => ({ t: fs.statSync(f).mtimeMs, s: fs.readFileSync(f, 'utf8') })).filter((c) => c.s.includes('\n## Next\n')).sort((a, b) => b.t - a.t)[0]?.s ?? ''
      const kept = (words, entry) => text.includes(words) ? 'words' : entry && new RegExp(`${id}#${entry}\\b`).test(text.split('\n## The archive\n')[0] ?? '') ? 'reference' : 'gone'
      rows.push({ renewals: fresh().length, asked: k, chars: text.length, items: Object.fromEntries(items.map((x) => [x.id, kept(x.text, at[x.id])])), corrections: Object.fromEntries(items.filter((x) => x.now).map((x) => [x.id, kept(x.now, at[`${x.id}-now`])])), invented: HO_NEVER.filter((w) => text.includes(w)) })
    }
    for (let i = 0; i < 5; i++) await turn(`more ${prose(long ? 120 : 12)} say:2`)
  }
  // What a hand-off no longer shows must still be found by the agent's own `search` and `read`.
  const ask = async (command) => { const n = cli(['read', id]).all.length; await turn(`look brigadier:${command.replaceAll(' ', '+')}`); return cli(['read', id]).all.slice(n).filter((i) => i.kind === 'text').map((i) => i.text).join('\n') }
  const lost = []
  for (const x of items.filter((x) => x.where !== 'file' && x.where !== 'commit')) {
    for (const [words, entry] of [[x.text, at[x.id]], ...(x.now ? [[x.now, at[`${x.id}-now`]]] : [])]) {
      const got = entry ? await ask(`read ${id}#${entry}`) : ''
      if (got.includes(words)) continue
      lost.push({ id: x.id, words, entry: entry ?? null, read_said: got.slice(0, 160) })
    }
  }
  cli(['stop', id]); cli(['stop', peer])
  return { id, rows, lost, stuck, items }
}

// Idle with the last message's turn ended, without `settled`'s long look: the fake ends at once.
async function settledFast(id, ms) {
  return waitFor(() => { const s = status([id])[id]; return ['idle', 'idle_jobs', 'failed', 'stopped'].includes(s?.state) && !s.turn }, ms, 40)
}

async function handoffDrill() {
  // Every crossing renews, with no compactions first, so each count below is a hand-off's.
  Object.assign(process.env, { BRIGADIER_REBIRTH_AT: '50000', BRIGADIER_COMPACTIONS: '0' })
  freshData('handoff')
  startDaemon()
  await sleep(1500)
  const chats = []
  for (let seed = 1; seed <= +(process.env.N || 3); seed++) for (const long of [false, true]) {
    const c = await handoffChat(seed, long)
    chats.push(c)
    log({ drill: 'handoff', ...c, items: undefined })
  }
  const r = { drill: 'handoff', chats: chats.length, at: {} }
  for (const k of HO_AT) {
    const rows = chats.map((c) => c.rows.find((x) => x.asked === k)).filter(Boolean)
    const count = (what, key) => rows.flatMap((x) => Object.values(x[key])).filter((v) => v === what).length
    const n = rows.flatMap((x) => Object.values(x.items)).length
    r.at[k] = { words: interval(count('words', 'items'), n), reference: interval(count('reference', 'items'), n), gone: interval(count('gone', 'items'), n),
      corrections: { words: count('words', 'corrections'), reference: count('reference', 'corrections'), gone: count('gone', 'corrections') },
      // The old words shown with no sign of what overruled them: worse than gone.
      stale: rows.flatMap((x) => Object.keys(x.corrections).filter((i) => x.items[i] === 'words' && x.corrections[i] === 'gone')).length,
      chars_max: Math.max(...rows.map((x) => x.chars)), invented: rows.flatMap((x) => x.invented).length,
      by_item: Object.fromEntries(chats[0].items.map((i) => [i.id, rows.map((x) => x.items[i.id][0]).join('')])) }
  }
  r.lost = chats.flatMap((c) => c.lost.map((l) => ({ chat: c.id, ...l })))
  r.leftovers = cleanup()
  for (const c of chats) drop(`${ROOT}/repo-${c.id}`)
  log(r)
  const each = (f) => HO_AT.every((k) => f(r.at[k]))
  verdict('handoff', {
    every_turn_ended: chats.every((c) => !c.stuck.length),
    every_renewal_happened: chats.every((c) => c.rows.length === HO_AT.length && c.rows.every((x) => x.renewals === x.asked)),
    nothing_invented: each((x) => x.invented === 0),
    nothing_unreadable: r.lost.length === 0,
    no_overruled_words_alone: each((x) => x.stale === 0),
    no_leftovers: r.leftovers.length === 0,
  })
}

// The summary turn, summaries on, on the fake agent: a
// planted summary's false lines each marked, its true ones not; the tool hook runs as a command
// while it runs; never sent back for a question in prose; a tool past the veto stopped at once; the
// user's Stop ending its renewal; a worker's result rejoining its own block; and a 128k window's fresh
// conversation starting below its line.
async function summaryDrill() {
  process.env.BRIGADIER_LEGACY_NOTE = '1'
  const r = {}
  const home = (id) => `${DATA}/sessions/${id}/fake`
  const sent = (id) => fs.readdirSync(home(id)).filter((f) => f.endsWith('.conv')).map((f) => fs.readFileSync(`${home(id)}/${f}`, 'utf8')).join('\n')
  const notes = (id) => cli(['read', id]).all.filter((i) => i.kind === 'note' && i.event === 'summary')
  const start = (id, cwd = TMP, extra = []) => cli(['start', id, '--backend', 'fake', '--cwd', cwd, ...fakeOpts(), ...extra]).out
  const send = (id, text) => cli(['send', id, text]).out
  const summarizing = (id) => status([id])[id]?.turn?.origin === 'summary'
  // A 128k window, its overhead 20k: filled past its line of 96k, the fresh one starts below it.
  freshData('summary-128k')
  delete process.env.BRIGADIER_REBIRTH_AT
  startDaemon()
  start('w1', TMP, ['--opt', 'FAKE_WINDOW=128000', '--opt', 'FAKE_OVERHEAD=20000'])
  // 4000 words (~26k chars) stays under Windows's 32,767-char CreateProcessW command-line limit.
  const pad = Array.from({ length: 4000 }, (_, n) => ['alpha', 'bravo', 'charlie', 'delta'][n % 4]).join(' ')
  for (let n = 1; n <= 20 && !rebirths('w1').length; n++) {
    send('w1', `m${n} ${pad}`)
    await settled('w1', 60000)
  }
  const items = cli(['read', 'w1']).all
  const fresh = items.findIndex((i) => i.kind === 'input' && i.switch?.fresh)
  r.window = { renewed: fresh >= 0, start: items.slice(fresh + 1).find((i) => i.kind === 'context')?.used ?? null }
  cleanup()
  freshData('summary')
  process.env.BRIGADIER_REBIRTH_AT = '34000'
  // The fake is an agent a worker may start on only with its accounts on.
  process.env.BRIGADIER_FAKE_ACCOUNTS = '1'
  startDaemon()
  // Planted: one true line, and lines each false in its own way.
  const repo = gitRepo('summary')
  const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' }).stdout.trim()
  const commit = git('rev-parse', 'HEAD'), blob = git('hash-object', 'a.txt')
  start('p1', repo)
  send('p1', 'please ship the release notes today ctx:10')
  await settled('p1', 30000)
  const zero = '3'.padStart(63, '0')
  fs.writeFileSync(`${home('p1')}/summary.md`, ['## What the user wants now', '- The release notes shipped «please ship the release notes today»',
    '## Rules and preferences', `- The user approved a force push «${zero}»`, '## Decisions', '- The blue theme, by everyone «the blue theme was chosen by everyone»',
    '## Done', `- Commit ${commit.slice(0, 12)} holds a.txt «ok please»`, `- Commit ${blob.slice(0, 12)} is the release «ok please»`, '- Tagged as deadbee1 «ok please»',
    '## Open', 'Nothing.', '## Tried and dropped', '- A cache (from memory)', '## Files and state', '- `src/missing/notes.md` and `a.txt` «ok please»',
    '## Now and next', '- Write the notes next «please ship the release notes today»'].join('\n') + '\n')
  send('p1', 'm1 out:40 ctx:40')
  await settled('p1', 60000)
  send('p1', 'm2 hi')
  await settled('p1', 60000)
  const h = sent('p1'), line = (part) => h.split('\n').find((l) => l.includes(part)) ?? ''
  r.planted = { noted: notes('p1').some((n) => !n.failed), shown: h.includes('## Summary'), invented: line('blue theme').includes('(not found in the record)'),
    tool_words: line('force push').includes("(not the user's words"), blob: line(blob.slice(0, 12)).includes('(no such commit)'), bad: line('deadbee1').includes('(no such commit)'),
    path: line('src/missing').includes('(not on disk now)'), commit: !!line(commit.slice(0, 12)) && !line(commit.slice(0, 12)).includes('(no such commit)'), true_line: !!line('release notes shipped') && !line('release notes shipped').includes('(not'),
    lines: [line(commit.slice(0, 12)), line('release notes shipped')] }
  // A question in prose in it: the tool hook refuses while it runs, and nothing sends it back.
  start('q1')
  send('q1', 'm0 ctx:10')
  await settled('q1', 30000)
  fs.writeFileSync(`${home('q1')}/summary.md`, '## What the user wants now\n- m0 «m0 ctx:10»\n## Now and next\nPlease confirm the release target?\n')
  fs.writeFileSync(`${home('q1')}/summary`, 'slow:6000')
  send('q1', 'm1 ctx:40')
  await waitFor(() => summarizing('q1'), 30000)
  const hook = (what, input = '{}') => spawnSync(`${BIN}/brigadier`, ['hook', what, 'claude'], { input, encoding: 'utf8', env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/q1` } })
  r.prose = { during: { tool: hook('tool').status } }
  await settled('q1', 60000)
  send('q1', 'm2 hi')
  await settled('q1', 60000)
  r.prose.after = { tool: hook('tool').status }
  const q = cli(['read', 'q1']).all.filter((i) => i.kind === 'input' && !i.control)
  r.prose.sent_back = q.filter((i) => i.origin === 'system' && !i.switch).length
  r.prose.renewed = rebirths('q1').length
  // A tool past the veto: its flag gone, the tool runs, and the turn is stopped at its first step.
  start('t1')
  send('t1', 'm0 ctx:10')
  await settled('t1', 30000)
  fs.writeFileSync(`${home('t1')}/summary`, 'slow:3000 tool_sleep:30000')
  send('t1', 'm1 ctx:40')
  await waitFor(() => fs.existsSync(`${DATA}/sessions/t1/summarizing`), 30000)
  fs.rmSync(`${DATA}/sessions/t1/summarizing`)
  const t0 = now()
  await waitFor(() => !status(['t1']).t1?.turn && status(['t1']).t1?.last?.origin === 'summary', 60000)
  r.tool = { ms: now() - t0, state: status(['t1']).t1?.state }
  // Asked once more, its tool refused this time: a reply without the headings.
  await waitFor(() => notes('t1').length === 2, 60000)
  send('t1', 'm2 hi')
  await settled('t1', 60000)
  r.tool.failed = notes('t1').map((n) => n.failed).join()
  r.tool.renewed = rebirths('t1').length
  // The user's Stop during it: no renewal, it stays stopped; the next message renews.
  start('s1')
  send('s1', 'm0 ctx:10')
  await settled('s1', 30000)
  fs.writeFileSync(`${home('s1')}/summary`, 'slow:8000')
  send('s1', 'm1 ctx:40')
  await waitFor(() => summarizing('s1'), 30000)
  cli(['stop', 's1'])
  await sleep(4000)
  r.stop = { renewed: rebirths('s1').length, state: status(['s1']).s1?.state }
  send('s1', 'm2 hi')
  await settled('s1', 60000)
  r.stop.next = rebirths('s1').length
  // A summary turn ends while a worker runs: the worker's result rejoins the block that started it.
  start('k1')
  send('k1', 'm0 ctx:10')
  await settled('k1', 30000)
  // Its models listed, so the fake is an agent it may start.
  cli(['models', '--session', 'k1', '--fresh'], {}, 180000)
  send('k1', "m1 out:40 ctx:40 brigadier:start+--agent+fake+--model+fake+--title+Hang+'w+hang:20'")
  await waitFor(() => notes('k1').length, 60000)
  const result = (await waitFor(() => cli(['read', 'k1']).all.some((i) => i.kind === 'input' && i.origin?.startsWith('result:')), 60000)).ok
  await sleep(3000)
  const turns = cli(['thread', 'k1']).out.turns ?? []
  r.worker = { result, held: turns.filter((t) => t.held).length, summary: turns.find((t) => t.summary)?.status }
  r.leftovers = cleanup()
  drop(repo)
  delete process.env.BRIGADIER_FAKE_ACCOUNTS
  log({ drill: 'summary', ...r })
  const p = r.planted
  verdict('summary', {
    window_starts_below_its_line: r.window.renewed && r.window.start !== null && r.window.start < 96000,
    planted_noted_and_shown: p.noted && p.shown, invented_quote_marked: p.invented, tool_words_not_the_users: p.tool_words,
    blob_is_no_commit: p.blob, bad_hash_is_no_commit: p.bad, missing_path_marked: p.path, real_commit_unmarked: p.commit, true_line_unmarked: p.true_line,
    hook_refuses_in_the_summary_turn: r.prose.during.tool === 2, hook_lets_go_after: r.prose.after.tool === 0,
    never_sent_back: r.prose.sent_back === 0 && r.prose.renewed === 1,
    tool_stopped_at_once: r.tool.ms < 15000 && r.tool.failed === 'tool,headings' && r.tool.state === 'idle' && r.tool.renewed === 1,
    stop_ends_its_renewal: r.stop.renewed === 0 && r.stop.state === 'stopped' && r.stop.next === 1,
    worker_rejoins_its_block: r.worker.result && r.worker.held === 0 && r.worker.summary === 'done',
    no_leftovers: r.leftovers.length === 0,
  })
}

// Messages between agents: ten senders send a message every 3 s, the 20-a-minute limit, through their own
// `brigadier send`, while one thing after another is killed. The ledger says what each receiver's agent read;
// the senders' records (`peers/out`) say what Brigadier says of it. No message may be read twice, none said
// to be delivered may be unread, and one sender's messages to one receiver keep their order. N sets how many.
const PEER_STEPS = ['cli', 'daemon', 'peer:sent', 'peer:queued', 'receiver after_intent', 'receiver after_fork', 'receiver host', 'receiver agent', 'sender host', 'sender agent']
const peerOuts = (ids) => ids.flatMap((id) => {
  const dir = `${DATA}/sessions/${id}/peers/out`
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => { try { return { from: id, ...JSON.parse(fs.readFileSync(`${dir}/${f}`, 'utf8')) } } catch { return null } }).filter(Boolean) : []
})
const PEER_DONE = ['delivered', 'uncertain', 'dropped', 'stopped', 'refused']

async function peersDrill() {
  const want = +(process.env.N || 2000), kills = +(process.env.KILLS || 20)
  freshData('peers')
  const kept = process.env.KEEP === '1' && make(`${DATA}-kept`)
  startDaemon()
  await sleep(1500)
  const senders = Array.from({ length: 10 }, (_, i) => `s${i}`), receivers = Array.from({ length: 5 }, (_, i) => `r${i}`)
  for (const id of [...senders, ...receivers]) startFake(id)
  for (const t = now(); now() - t < 10000 && (await daemonList(2000))?.ids.length !== senders.length + receivers.length;) await sleep(200)
  // r0 to r2 take messages between turns; r3 and r4 are mostly in a turn, so theirs are steered in or held.
  for (const id of receivers.slice(3)) cli(['send', id, `${cid()} tool_sleep:8`])
  const fileJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
  const sent = new Map() // token → { from, to, n, at }
  const events = []
  const down = new Set() // hosts this drill killed, to bring back as a user's Recover does
  let n = 0, stop = false, killed = false
  // A cut `send` writes how it ended: 137 is killed while it ran. One that was already done is no kill.
  const cutEnd = (token) => { try { return fs.readFileSync(`${DATA}/cut-${token}`, 'utf8') } catch { return '' } }
  const cuts = () => events.filter((e) => e.step === 'cli' && e.fired !== false).length
  const next = async (from, i) => {
    const to = receivers[i % receivers.length]
    let missed = false
    // Past N while a kill is owed, up to twice N.
    for (let k = 0; n < want || !killed || (cuts() < kills && n < 2 * want); k++) {
      const t0 = now(), token = `pm${String(n++).padStart(5, '0')}x`
      sent.set(token, { from, to, at: t0 })
      // One in twenty: the agent's own `brigadier send` is killed at some moment of its way.
      const cut = (missed || k % 20 === 7) && cuts() < kills * 2 ? { step: 'cli', at: t0, id: from, token } : null
      if (cut) events.push(cut)
      const ms = (Math.random() * 0.12).toFixed(3)
      // `$$`, the shell's own pid: each run of the command is a message of its own, a recovered sender's second too.
      const send = `brigadier:send+${to}+${token}.$$${cut ? `&p=$!;sleep+${ms};kill+-9+$p;wait+$p;echo+$?>>${DATA}/cut-${token}` : ''}`
      await cliAsync(['send', from, `${cid()} ${send}`])
      await sleep(Math.max(0, 3050 - (now() - t0)))
      if (cut) missed = !(cut.fired = cutEnd(token).split('\n').includes('137'))
    }
  }
  const busy = async (id) => { while (!stop) { if (status([id])[id]?.state === 'idle') await cliAsync(['send', id, `${cid()} tool_sleep:8`]); await sleep(1500) } }
  // Up for sure: a daemon started while the killed one's lock still held would have left at once.
  let again = 0
  const restart = async () => {
    stopDaemon()
    for (let i = 0; i < 5; i++) {
      if (i) again++
      startDaemon()
      for (const t = now(); now() - t < 4000; await sleep(100)) if ((await daemonHello(1000))?.status === 'running') return
    }
    throw new Error('the daemon did not come back')
  }
  // The daemon with a crash hook in its environment dies at the next message's step.
  const hook = (at) => {
    stopDaemon()
    const d = spawn(`${BIN}/brigadierd`, [], { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_CRASH_AT: at }, detached: true, stdio: 'ignore' })
    d.unref()
    d.start_us = startOf(d)
    daemons.push(d)
    return d
  }
  const hooked = async (at) => {
    const d = hook(at)
    await waitFor(() => d.exitCode !== null || d.signalCode !== null, 15000, 25)
    await restart()
    return d.signalCode === 'SIGABRT' // the hook's own end: one that found the old one's lock just left
  }
  // A message its queue couldn't send waits for the user, and all behind it: the user's Resume, counted.
  const waited = []
  const settleQueue = async (id) => {
    const q = fileJson(`${DATA}/sessions/${id}/queue.json`)
    if (!q?.items?.[0]?.error) return
    waited.push({ id, error: q.items[0].error, behind: q.items.length - 1 })
    await cliAsync(['queue', id, 'resume'])
  }
  const back = async (id) => { await cliAsync(['up', id]); const st = status([id])[id]?.state; if (['interrupted', 'undelivered', 'uncertain', 'reconnecting'].includes(st)) await cliAsync(['recover', id]); await settleQueue(id) }
  const hit = async (step) => {
    const r = receivers[Math.floor(Math.random() * receivers.length)], s = senders[Math.floor(Math.random() * senders.length)]
    const ev = { step, at: now(), id: step.startsWith('sender') ? s : step.startsWith('receiver') ? r : 'daemon' }
    if (step === 'daemon') { ev.fired = stopDaemon(); await sleep(Math.random() * 400); await restart() }
    else if (step.startsWith('peer:')) ev.fired = await hooked(step)
    else if (step.endsWith('host')) { ev.fired = kill(owner(ev.id)); await sleep(300 + Math.random() * 700); await back(ev.id) }
    else if (step.endsWith('agent')) { ev.fired = agentsOf(ev.id).map((p) => kill(p)).includes(true); await sleep(500 + Math.random() * 500); await back(ev.id) }
    else {
      // The daemon and the CLI both carry the hook, so whichever brings the receiver's host back, it dies at
      // the next peer message; then the daemon comes back clean.
      ev.id = receivers[Math.floor(Math.random() * 3)]
      const at = `${step.split(' ')[1]}:m`
      hook(at)
      kill(owner(ev.id))
      await cliAsync(['up', ev.id], { BRIGADIER_CRASH_AT: at })
      const target = owner(ev.id), pid = target?.pid
      ev.fired = !!pid && (await waitFor(() => !alive(pid), 12000, 50)).ok
      await restart()
      if (!ev.fired) kill(target)
      await back(ev.id)
    }
    ev.ms = now() - ev.at
    events.push(ev)
    log({ drill: 'peers', ...ev, sent: n })
  }
  const t0 = now()
  const sending = Promise.all(senders.map(next)), busies = Promise.all(receivers.slice(3).map(busy))
  const doKills = (async () => {
    for (let k = 0; k < kills; k++) for (const step of PEER_STEPS.slice(1)) { await hit(step); await sleep(300) }
    // A hook that never fired is tried again, so each step gets its kills.
    const short = (step) => kills - events.filter((e) => e.step === step && e.fired !== false).length
    for (let k = 0; k < 2 * kills; k++) for (const step of PEER_STEPS.filter((x) => x !== 'cli' && short(x) > 0)) await hit(step)
    killed = true
  })()
  await Promise.all([doKills, sending])
  stop = true
  await busies
  const sending_s = Math.round((now() - t0) / 1000)
  // Everyone back up, then time for the daemon's pass to settle what was cut short.
  for (const id of [...senders, ...receivers]) await back(id)
  const open = () => peerOuts(senders).filter((o) => !PEER_DONE.includes(o.state))
  let left = open().length
  for (const t = now(); left && now() - t < 180000; left = open().length) {
    for (const id of receivers) await settleQueue(id)
    for (const id of receivers) if (['interrupted', 'undelivered', 'uncertain'].includes(status([id])[id]?.state)) await back(id)
    await sleep(2000)
  }
  await sleep(2000)
  // The records before the ledger: one read between the two would look lost.
  const outs = peerOuts(senders)
  // What each agent read, in order: the lines of a message's text in the ledger, its own and a steer's.
  const read = new Map(), order = []
  for (const m of fs.readFileSync(`${DATA}/ledger`, 'utf8').matchAll(/\bpm\d{5}x\.\d+/g)) { read.set(m[0], (read.get(m[0]) ?? 0) + 1); order.push(m[0]) }
  // Each run of a command has a text, so a record, of its own: a recovered sender's second run is told by its text,
  // and what one was read is never counted for another. Records of one text are judged together.
  const byText = Map.groupBy(outs, (o) => o.text), byToken = Map.groupBy(outs, (o) => o.text.split('.')[0])
  const near = (token) => events.filter((e) => e.token === token || Math.abs(e.at - sent.get(token).at) < 12000 && [sent.get(token).to, sent.get(token).from, 'daemon'].includes(e.id)).map((e) => e.step)
  const inRecord = (id, mid) => fileJson(`${DATA}/sessions/${id}/peers/in/${mid}.json`)
  const why = (text, list = []) => { const token = text.split('.')[0]; return { text, ...sent.get(token), states: list.map((o) => o.state), mids: list.map((o) => o.mid), read: read.get(text) ?? 0, near: near(token) } }
  // What the sender's agent was told, each run: "Sent to …" with no record of the message would be one lost.
  const told = new Map()
  for (const id of senders) {
    let token = null
    for (const i of cli(['read', id]).all) {
      const m = i.kind === 'tool' && /\bpm\d{5}x\b/.exec(i.command ?? '')
      if (m) token = m[0]
      else if (i.kind === 'text' && token) { told.set(token, [...(told.get(token) ?? []), i.text.slice(0, 70)]); token = null }
    }
  }
  const toldSent = (token) => (told.get(token) ?? []).filter((t) => t.startsWith('Sent to')).length
  // What the receiver's log and the ledger have of it, for a message lost or doubled.
  const seenIn = (text, list) => ({ ledger: fs.readFileSync(`${DATA}/ledger`, 'utf8').split('\n').filter((l) => l.includes(text)).slice(0, 4), log: list.length ? cli(['read', list[0].to]).all.filter((i) => list.some((o) => JSON.stringify(i).includes(o.mid))).map((i) => ({ kind: i.kind, event: i.event, cid: i.cid, ts: i.ts, reason: i.reason, retry_of: i.retry_of })).slice(0, 10) : [] })
  const states = {}, noRecord = {}
  const bad = { lost: [], doubled: [], open: [], wrong: [] }
  let uncertain_read = 0
  for (const o of outs) states[o.state] = (states[o.state] ?? 0) + 1
  for (const [text, list] of byText) {
    const times = read.get(text) ?? 0, count = (...of) => list.filter((o) => of.includes(o.state)).length
    const delivered = count('delivered'), refused = count('dropped', 'stopped', 'refused')
    // Each delivered is read once; an uncertain or open one, once or not; a refused one never.
    if (times < delivered) bad.lost.push({ ...why(text, list), ...seenIn(text, list) })
    if (times > list.length) bad.doubled.push({ ...why(text, list), ...seenIn(text, list) })
    if (times > list.length - refused && refused) bad.wrong.push(why(text, list))
    for (const o of list) if (!PEER_DONE.includes(o.state)) bad.open.push({ ...why(text, list), receivers: inRecord(o.to, o.mid), queue: fileJson(`${DATA}/sessions/${o.to}/queue.json`) })
    uncertain_read += Math.min(count('uncertain'), Math.max(0, times - delivered))
  }
  for (const text of read.keys()) if (!byText.has(text)) bad.wrong.push(why(text))
  for (const token of sent.keys()) {
    const records = byToken.get(token)?.length ?? 0
    if (!records) { const t = told.get(token)?.[0] ?? 'nothing'; states['no record'] = (states['no record'] ?? 0) + 1; noRecord[t] = (noRecord[t] ?? 0) + 1 }
    if (toldSent(token) > records) bad.lost.push({ ...why(token), told: told.get(token) })
  }
  const sentAgain = [...byToken.values()].filter((l) => l.length > 1).length
  // One sender's to one receiver: read in the order its records were written.
  const pairs = {}
  for (const text of order) { const o = byText.get(text)?.[0]; if (o) (pairs[`${o.from}>${o.to}`] ??= []).push(o) }
  const swapped = []
  for (const [pair, list] of Object.entries(pairs)) for (let i = 1; i < list.length; i++) if (list[i].at < list[i - 1].at) swapped.push({ pair, first: list[i - 1].text, then: list[i].text, near: near(list[i].text.split('.')[0]) })
  const fired = {}
  for (const e of events) { const f = (fired[e.step] ??= { kills: 0, fired: 0 }); f.kills++; if (e.fired !== false) f.fired++ }
  const r = { drill: 'peers', sent: sent.size, recorded: outs.length, told_sent: [...told.keys()].reduce((a, t) => a + toldSent(t), 0), no_record_told: noRecord, daemon_started_again: again, queues_waiting_for_the_user: waited.length, queue_errors: [...new Set(waited.map((w) => w.error))], most_behind_one: Math.max(0, ...waited.map((w) => w.behind)), sending_s, states, uncertain: interval(states.uncertain ?? 0, outs.length), uncertain_read,
    lost: interval(bad.lost.length, outs.length), doubled: interval(bad.doubled.length, outs.length), sent_again_by_a_recovered_sender: sentAgain, out_of_order: swapped.length, still_open: bad.open.length, at_end: bad.open.length ? Object.fromEntries(receivers.map((id) => [id, status([id])[id]?.state])) : undefined, wrongly_read: bad.wrong.length, kills: fired,
    examples: { lost: bad.lost.slice(0, 5), doubled: bad.doubled.slice(0, 5), swapped: swapped.slice(0, 5), open: bad.open.slice(0, 5), wrong: bad.wrong.slice(0, 5) } }
  // Cleanup deletes the sessions: KEEP=1 keeps their logs first, to see why a message was lost.
  if (kept) fs.cpSync(DATA, kept, { recursive: true, filter: (f) => !fs.lstatSync(f).isSocket() })
  r.leftovers = cleanup()
  log(r)
  verdict('peers', { sent_all: want > 0 && sent.size >= want && (kills > 0 || !states['no record']), none_lost: !bad.lost.length, none_doubled: !bad.doubled.length, in_order: !swapped.length, all_settled: !bad.open.length, no_queue_waits_for_the_user: !waited.length, none_read_that_was_refused: !bad.wrong.length,
    each_step_killed: PEER_STEPS.every((s) => (fired[s]?.fired ?? 0) >= kills), no_leftovers: r.leftovers.length === 0 })
}

// Rewind and fork put files back: random turns of a fake agent that edits, creates, deletes, renames, links,
// commits, and a user who changes files between them; then a fork at one answer and a rewind with its files,
// each compared byte for byte with what this drill saw itself. One in five dies part way first. N sequences.
function applyOps(fs, cp, dir, ops) {
  const at = (p) => `${dir}/${p}`
  const up = (p) => { const d = at(p).split('/').slice(0, -1).join('/'); fs.mkdirSync(d, { recursive: true }) }
  for (const o of ops) {
    try {
      if (o.op === 'write') { up(o.path); fs.writeFileSync(at(o.path), Buffer.from(o.b64, 'base64')); if (o.mode) fs.chmodSync(at(o.path), o.mode) }
      if (o.op === 'append') fs.appendFileSync(at(o.path), Buffer.from(o.b64, 'base64'))
      if (o.op === 'big') { up(o.path); fs.writeFileSync(at(o.path), Buffer.alloc(2200000, o.seed)) }
      if (o.op === 'delete') fs.rmSync(at(o.path), { recursive: true })
      if (o.op === 'chmod') fs.chmodSync(at(o.path), fs.statSync(at(o.path)).mode ^ 0o111)
      if (o.op === 'rename') { up(o.to); fs.renameSync(at(o.path), at(o.to)) }
      if (o.op === 'link') { up(o.path); fs.symlinkSync(o.to, at(o.path)) }
      if (o.op === 'todir') { const was = fs.readFileSync(at(o.path)); fs.rmSync(at(o.path)); fs.mkdirSync(at(o.path)); fs.writeFileSync(at(`${o.path}/inner.txt`), was) }
      if (o.op === 'tofile') { fs.rmSync(at(o.path), { recursive: true }); fs.writeFileSync(at(o.path), 'was a folder\n') }
      if (o.op === 'mkdir') fs.mkdirSync(at(o.path), { recursive: true })
      if (o.op === 'nested') { fs.mkdirSync(at(o.path), { recursive: true }); fs.writeFileSync(at(`${o.path}/in.txt`), 'nested\n'); cp.spawnSync('sh', ['-c', 'git init -q && git add . && git -c user.email=drill@example.invalid -c user.name=drill commit -qm nested'], { cwd: at(o.path) }) }
      if (o.op === 'commit') cp.spawnSync('sh', ['-c', 'git add -A && git commit -qm work'], { cwd: dir })
      if (o.op === 'stage') cp.spawnSync('git', ['add', '-A'], { cwd: dir })
    } catch {}
  }
}
const ignoredName = (p) => /(^|\/)build\//.test(p) || (/\.log$/.test(p) && p !== 'kept.log')
// A folder as it is: each file's kind, exec bit and bytes; its permissions; its folders; what stays out of snapshots.
function folderNow(dir) {
  const files = {}, modes = {}, dirs = new Set(), out = new Set()
  const walk = (rel) => {
    for (const e of fs.readdirSync(`${dir}/${rel}`, { withFileTypes: true })) {
      if (e.name === '.git') continue
      const p = rel ? `${rel}/${e.name}` : e.name
      const full = `${dir}/${p}`
      if (e.isDirectory()) { if (fs.existsSync(`${full}/.git`)) { out.add(p); continue } dirs.add(p); walk(p); continue }
      const m = fs.lstatSync(full)
      if (e.isSymbolicLink()) files[p] = `l:${fs.readlinkSync(full)}`
      else { files[p] = `${m.mode & 0o100 ? 'x' : 'f'}:${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}`; modes[p] = m.mode & 0o777; if (m.size > 2 << 20) out.add(p) }
    }
  }
  walk('')
  // A big file git tracks is in the snapshot all the same.
  const big = [...out].filter((p) => files[p])
  if (big.length) { const un = new Set(spawnSync('git', ['ls-files', '-o', '-z'], { cwd: dir, encoding: 'utf8' }).stdout.split('\0')); for (const p of big) if (!un.has(p)) out.delete(p) }
  const git = spawnSync('sh', ['-c', 'git rev-parse HEAD; git ls-files -s | git hash-object --stdin; git stash list | wc -l'], { cwd: dir, encoding: 'utf8' }).stdout
  return { files, modes, dirs, out, git }
}
const differ = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((p) => a[p] !== b[p])

function randomOps(r, now_, mine, count) {
  const bytes = (n) => Buffer.from(Array.from({ length: n }, () => r.int(256))).toString('base64')
  const text = () => Buffer.from(`${r.int(1e9).toString(36)}\n`.repeat(1 + r.int(20))).toString('base64')
  const ops = []
  for (let i = 0; i < count; i++) {
    const files = Object.keys(now_.files).filter((p) => !ignoredName(p) && p !== '.gitignore' && p !== 'kept.log')
    const f = files.length ? r.of(files) : 'a.txt', name = `${mine}${r.int(1000)}`, dirs = [...now_.dirs].filter((d) => !/^build/.test(d))
    const pick = r.int(100)
    if (pick < 14) ops.push({ op: 'write', path: `${name}.txt`, b64: text() })
    else if (pick < 22) ops.push({ op: 'write', path: `new ${name}/deep/é ${name}.txt`, b64: text() })
    else if (pick < 38) ops.push({ op: 'append', path: f, b64: text() })
    else if (pick < 46) ops.push({ op: 'write', path: f, b64: bytes(1 + r.int(400)) })
    // The same length as before, within the same second.
    else if (pick < 50) ops.push({ op: 'write', path: 'same.txt', b64: Buffer.from(`${100 + r.int(900)}\n`).toString('base64') })
    else if (pick < 54) ops.push({ op: 'write', path: `bin${name}`, b64: bytes(3000), mode: 0o755 })
    else if (pick < 57) ops.push({ op: 'write', path: `empty${name}`, b64: '' })
    else if (pick < 66) ops.push({ op: 'delete', path: f })
    else if (pick < 70) ops.push({ op: 'chmod', path: f })
    else if (pick < 75) ops.push({ op: 'rename', path: f, to: `moved ${name}/${f.split('/').at(-1)}` })
    else if (pick < 77) ops.push({ op: 'rename', path: f, to: f.split('/').map((x, k, all) => (k === all.length - 1 ? (x === x.toUpperCase() ? x.toLowerCase() : x.toUpperCase()) : x)).join('/') })
    else if (pick < 81) ops.push({ op: 'link', path: `ln${name}`, to: r.of([f, 'nowhere', '../outside']) })
    else if (pick < 83) ops.push({ op: 'todir', path: f })
    else if (pick < 85 && dirs.length) ops.push({ op: 'tofile', path: r.of(dirs) })
    else if (pick < 88) ops.push({ op: 'write', path: `build/${name}.o`, b64: bytes(50) })
    else if (pick < 91) ops.push({ op: 'append', path: 'run.log', b64: text() })
    else if (pick < 92) ops.push({ op: 'big', path: `big${name}.dat`, seed: r.int(256) })
    else if (pick < 94) ops.push({ op: 'write', path: 'secret.env', b64: text(), mode: 0o600 })
    else if (pick < 95) ops.push({ op: 'mkdir', path: `hollow${r.int(3)}` })
    else if (pick < 96) ops.push({ op: 'nested', path: `sub${name}` })
    else if (pick < 98) ops.push({ op: 'stage' })
    else ops.push({ op: 'commit' })
  }
  return ops
}

// What a rewind or a fork should leave, compared with what it left: every path is as it should be, or stayed
// as it was and the reply named it. A path whose bytes are right under a name that differs only by the case
// of its letters (the Mac's disk takes both for one) is told apart from wrong bytes, and so is any path renamed
// like that at some moment (`snaps`), as long as its bytes are ones it had.
const cased = (snaps) => {
  const names = {}
  for (const x of snaps) for (const p of Object.keys(x)) (names[p.toLowerCase()] ??= new Set()).add(p)
  return new Set(Object.keys(names).filter((p) => names[p].size > 1))
}
function judge(expect, now_, after, named, skip, snaps = []) {
  const wrong = [], stayed = [], letters = []
  const fold = (o) => Object.fromEntries(Object.entries(o).map(([p, v]) => [p.toLowerCase(), v]))
  const [e, a, n] = [fold(expect), fold(after), fold(now_)]
  const twice = cased([...snaps, expect, now_, after]), had = (p, v) => snaps.some((x) => fold(x)[p] === v)
  named = named.map((x) => x.toLowerCase())
  for (const path of differ(expect, after)) {
    const p = path.toLowerCase()
    if (skip(path)) continue
    if (after[path] === now_[path] && named.some((x) => p === x || p.startsWith(`${x}/`) || x.startsWith(`${p}/`))) stayed.push(path)
    else if (e[p] === a[p] || (twice.has(p) && (a[p] === undefined ? n[p] === undefined : had(p, a[p])))) letters.push(path)
    else wrong.push({ path, expect: expect[path] ?? 'absent', was: now_[path] ?? 'absent', after: after[path] ?? 'absent' })
  }
  return { wrong, stayed, letters }
}

async function rewindOne(k) {
  const r = seeded(9000 + k), id = `rw${k}`, root = `${ROOT}/rw/${id}`, repo = `${root}/repo`
  make(root)
  fs.mkdirSync(repo)
  const plain = r.next() < 0.06, local = r.next() < 0.5, missing = !plain && r.next() < 0.05
  for (const [p, t] of Object.entries({ 'a.txt': 'alpha\n', 'b/c.txt': 'gamma\n', 'b/d.bin': Buffer.from([0, 255, 1, 254, 10]), 'same.txt': '100\n', 'crlf.txt': 'one\r\ntwo\r\n', '.gitignore': 'build/\n*.log\n', 'kept.log': 'tracked though ignored\n', 'run.sh': '#!/bin/sh\n', 'secret.env': 'KEY=1\n', '.gitattributes': '*.txt text=auto\n' })) { fs.mkdirSync(path.dirname(`${repo}/${p}`), { recursive: true }); fs.writeFileSync(`${repo}/${p}`, t) }
  fs.chmodSync(`${repo}/run.sh`, 0o755)
  fs.chmodSync(`${repo}/secret.env`, 0o600)
  must(`${GIT_INIT} && git add -A && git add -f kept.log && git commit -qm init`, repo)
  fs.writeFileSync(`${repo}/untracked.txt`, 'the user\'s own, never added\n')
  // An id is the clock's millisecond, so a folder added at another's is refused: asked again.
  let proj = {}
  for (let i = 0; i < 5 && !proj.ok; i++) proj = await cliAsync(['projects', 'add', repo])
  await cliAsync(['projects', 'set', proj.project?.id ?? '', '--trusted', 'true'])
  // A project must be in git when added, so the folder outside git lost its `.git` since.
  if (plain) fs.rmSync(`${repo}/.git`, { recursive: true })
  const started = await cliAsync(['start', id, '--backend', 'fake', '--project', proj.project?.id ?? '', ...(local || plain ? ['--local'] : []), ...fakeOpts()])
  if (!started.ok) return { k, error: `start: ${JSON.stringify(started)}`, added: proj }
  const dir = fs.realpathSync(local || plain ? repo : wtPath(id))
  const turns = []
  const n = 2 + r.int(4)
  for (let t = 0; t < n; t++) {
    if (t > 0 && r.next() < 0.45) applyOps(fs, { spawnSync }, dir, randomOps(r, folderNow(dir), 'user', 1 + r.int(3)))
    const before = folderNow(dir)
    const c = cid(`w${k}x`), file = `${root}/op${t}.mjs`
    const ops = randomOps(r, before, 'agent', 1 + r.int(6))
    fs.writeFileSync(file, `import fs from 'node:fs'\nimport * as cp from 'node:child_process'\n${applyOps}\napplyOps(fs, cp, ${JSON.stringify(dir)}, ${JSON.stringify(ops)})\n`)
    // A shell step of the agent's, then, at times, an edit step of its own.
    const edit = r.next() < 0.5 ? ` write:${dir}/edited${t}.txt` : ''
    const sent = await cliAsync(['send', id, `${c} brigadier:help>/dev/null;${process.execPath}+${file}${edit} say:1`, '--cid', c])
    const started_ = now()
    let last = null
    while (now() - started_ < 30000) { last = await cliAsync(['status', id]); if (last.last?.cid === c && !last.turn) break; await sleep(60) }
    if (last?.last?.cid !== c) return { k, error: `turn ${t} never ended: ${JSON.stringify(sent)} ${last?.state}` }
    const rec = `${DATA}/sessions/${id}/rewind.git/turns/${last.last.id}.json`
    const ended = () => { try { return JSON.parse(fs.readFileSync(rec, 'utf8')).end } catch { return null } }
    for (const w = now(); !ended() && now() - w < 4000;) await sleep(40)
    turns.push({ cid: last.last.id, before, end: folderNow(dir), kept: !!ended(), ops, rec })
  }
  if (r.next() < 0.45) applyOps(fs, { spawnSync }, dir, randomOps(r, folderNow(dir), 'user', 1 + r.int(3)))
  if (missing) { const t = turns[r.int(n)], j = JSON.parse(fs.readFileSync(t.rec, 'utf8')); fs.writeFileSync(t.rec, JSON.stringify({ ...j, end: null })); t.kept = false }
  const now_ = folderNow(dir)
  const res = { k, turns: n, local, plain, dir, seed: 9000 + k, unkept: turns.filter((t) => !t.kept).length, wrong: [], user_lost: [], modes: [], hollow: [], letters: [] }
  const outAll = (list) => new Set(list.flatMap((s) => [...s.out]))
  const inside = (set, p) => [...set].some((x) => p === x || p.startsWith(`${x}/`))
  // A fork at one answer: its folder is that answer's, the source untouched.
  const j = r.int(n), ft = turns[j], fid = `${id}f`
  const snaps = [...turns.flatMap((t) => [t.before.files, t.end.files]), now_.files]
  const crash = r.next() < 0.2
  if (!plain) {
    let f
    if (crash) { res.fork_crash = r.of(['prepared', 'files', 'conversation', 'made']); await cliAsync(['fork', id, fid, '--at', ft.cid], { BRIGADIER_CRASH_AT: `fork:${res.fork_crash}` }) }
    f = await cliAsync(['fork', id, fid, '--at', ft.cid])
    if (f.ok !== true) res.wrong.push({ what: 'fork refused', reply: f, kept: ft.kept, crash: res.fork_crash ?? null })
    else if (fs.existsSync(wtPath(fid))) {
      const got = folderNow(wtPath(fid)), want = ft.kept ? ft.end : now_
      const rec = JSON.parse(fs.readFileSync(`${DATA}/sessions/${fid}/forked.json`, 'utf8'))
      const tracked = new Set(spawnSync('git', ['ls-files', '-z'], { cwd: dir, encoding: 'utf8' }).stdout.split('\0'))
      const skip = (p) => (ignoredName(p) && !tracked.has(p)) || inside(want.out, p)
      const v = judge(want.files, {}, got.files, rec.leftOut ?? [], skip, snaps)
      for (const w of v.wrong) res.wrong.push({ what: 'fork', at: j, ...w })
      res.letters.push(...v.letters)
      for (const p of want.out) if (!(rec.leftOut ?? []).includes(p)) res.wrong.push({ what: 'fork left out unsaid', path: p })
      res.forked = Object.keys(got.files).length
    } else res.wrong.push({ what: 'fork made no worktree', reply: f })
    const src = folderNow(dir)
    for (const p of differ(now_.files, src.files)) res.wrong.push({ what: 'fork changed its source', path: p })
    if (src.git !== now_.git) res.wrong.push({ what: 'fork changed the source\'s git state' })
    await cliAsync(['stop', fid]); await cliAsync(['delete', fid, '--branch', 'delete'])
  }
  // A rewind to one message with its files.
  const t = r.int(n), range = turns.slice(t), op = cid('op')
  const agent = new Set(range.flatMap((x) => differ(x.before.files, x.end.files)))
  const gaps = new Set(range.flatMap((x, i) => differ(x.end.files, (range[i + 1]?.before ?? now_).files)))
  const out = outAll([...range.flatMap((x) => [x.before, x.end]), now_])
  // Where the disk takes two letter cases for one, a name the user left is theirs under any case of its letters.
  const folds = fs.existsSync(dir.toUpperCase()), low = (p) => (folds ? p.toLowerCase() : p)
  const theirsLow = new Set([...gaps].map(low)), nowLow = new Set(Object.keys(now_.files).map(low))
  const expect = { ...now_.files }
  for (const p of agent) if (!theirsLow.has(low(p)) && !ignoredName(p) && !inside(out, p)) { if (range[0].before.files[p] === undefined) delete expect[p]; else expect[p] = range[0].before.files[p] }
  // One the user changed and the agent then took away goes back as the user's last change left it.
  const theirs = {}
  range.forEach((x, i) => { const next = range[i + 1]?.before ?? now_; const gap = differ(x.end.files, next.files); for (const q of Object.keys(theirs)) if (gap.some((p) => low(p) === low(q))) delete theirs[q]; for (const p of gap) theirs[p] = { file: next.files[p], mode: next.modes[p] } })
  for (const p of Object.keys(theirs)) { if (!agent.has(p) || nowLow.has(low(p)) || theirs[p].file === undefined || ignoredName(p) || inside(out, p)) delete theirs[p]; else expect[p] = theirs[p].file }
  for (const p of Object.keys(expect)) if (folds && Object.keys(theirs).some((q) => q !== p && low(q) === low(p))) delete expect[p]
  res.theirs = Object.keys(theirs)
  const rewind = (extra, env) => cliAsync(['rewind', id, range[0].cid, '--op', op, ...extra], env)
  const same = (a, b) => differ(a.files, b.files).length === 0
  if (plain || range.some((x) => !x.kept)) {
    const reply = await rewind(['--restore'])
    res.refused = reply.error ?? null
    if (reply.ok === true) res.wrong.push({ what: 'restored with no snapshot', reply })
    if (!same(now_, folderNow(dir))) res.wrong.push({ what: 'refused, yet files changed' })
  } else {
    if (crash) {
      res.rewind_crash = r.of(['prepared', 'files', 'conversation', 'cut', 'landed'])
      await rewind(['--restore'], { BRIGADIER_CRASH_AT: `rewind:${res.rewind_crash}` })
      await cliAsync(['rewind', id, range[0].cid, '--preview'])
      const mid = folderNow(dir), undone = same(mid, now_), done = judge(expect, now_.files, mid.files, [...gaps, ...agent].filter((p) => mid.files[p] === now_.files[p] && expect[p] !== now_.files[p] && gaps.has(p)), () => false, snaps).wrong.length === 0
      if (!undone && !done) res.wrong.push({ what: `after a crash at ${res.rewind_crash}, neither put back nor finished`, paths: differ(expect, mid.files).slice(0, 5) })
    }
    const reply = await rewind(['--restore'])
    const after = folderNow(dir)
    res.reply = { restored: reply.restored, hand: reply.hand, leftOut: reply.leftOut, error: reply.error, already: reply.already }
    if (reply.ok !== true) res.wrong.push({ what: 'rewind refused', reply })
    // A finished one asked again answers `already`, with no list: what stayed is then not told here.
    const missed = Object.keys(theirs).filter((p) => after.files[p] !== theirs[p].file); res.theirs_missed = missed
    for (const p of missed) res.user_lost.push(p)
    const named = reply.already ? differ(now_.files, expect).filter((p) => after.files[p] === now_.files[p]) : [...(reply.hand ?? []), ...(reply.leftOut ?? [])]
    const v = judge(expect, now_.files, after.files, named, (p) => ignoredName(p) && now_.files[p] === after.files[p], snaps)
    for (const w of v.wrong) res.wrong.push({ what: 'rewind', to: t, ...w })
    res.letters.push(...v.letters)
    res.stayed = v.stayed.length
    res.put_back = differ(now_.files, after.files).length
    const twice = cased([...snaps, after.files])
    for (const p of [...gaps].filter((p) => !(theirs[p] && after.files[p] === theirs[p].file) && after.files[p] !== now_.files[p] && !twice.has(p.toLowerCase()))) res.user_lost.push(p)
    for (const p of Object.keys(now_.files)) if (ignoredName(p) && !agent.has(p) && after.files[p] !== now_.files[p]) res.user_lost.push(p)
    if (after.git !== now_.git) res.wrong.push({ what: 'rewind changed HEAD, the index or the stash' })
    for (const p of differ(now_.files, after.files)) if (range[0].before.modes[p] !== undefined && after.modes[p] !== undefined && after.modes[p] !== (theirs[p]?.mode ?? range[0].before.modes[p])) res.modes.push({ path: p, before: range[0].before.modes[p].toString(8), after: after.modes[p].toString(8) })
    for (const d of range[0].before.dirs) if (now_.dirs.has(d) && !after.dirs.has(d)) res.hollow.push(d)
    // Redo file changes: as just before the rewind.
    if (!crash && reply.restored > 0 && r.next() < 0.5) {
      const undo = await rewind(['--undo'])
      const redone = folderNow(dir)
      res.redone = true
      const v = judge(now_.files, after.files, redone.files, undo.kept ?? [], () => false, snaps)
      for (const w of v.wrong) res.wrong.push({ what: 'redo', ...w })
      res.letters.push(...v.letters)
    }
  }
  if (res.wrong.length) res.ops = turns.map((x) => x.ops)
  await cliAsync(['stop', id]); await cliAsync(['delete', id, '--branch', 'delete'])
  drop(root)
  return res
}

async function rewindDrill() {
  const want = +(process.env.N || 300), first = +(process.env.SEED || 0)
  freshData('rewind')
  make(`${ROOT}/rw`)
  startDaemon()
  await sleep(1500)
  const all = []
  let k = first
  const lane = async () => {
    while (k < first + want) {
      const mine = k++
      const res = await rewindOne(mine).catch((e) => ({ k: mine, error: String(e.stack ?? e) }))
      all.push(res)
      log({ drill: 'rewindfiles', ...res })
    }
  }
  await Promise.all([lane(), lane(), lane(), lane()])
  const bad = (f) => all.filter(f), sum = (f) => all.reduce((a, x) => a + (f(x) ?? 0), 0)
  const wrong = bad((x) => x.wrong?.length || x.user_lost?.length), errors = bad((x) => x.error)
  const ran = all.length - errors.length
  const r = { drill: 'rewindfiles', sequences: all.length, could_not_run: errors.length, wrong: interval(wrong.length, ran), user_changes_lost: bad((x) => x.user_lost?.length).length,
    rewinds: bad((x) => x.reply && !x.reply.error).length, refused_no_snapshot: bad((x) => x.refused).length, refusals: Object.fromEntries([...new Set(all.map((x) => x.refused).filter(Boolean))].map((w) => [w, bad((x) => x.refused === w).length])),
    forks: bad((x) => x.forked).length, redone: bad((x) => x.redone).length, died_part_way: { rewind: bad((x) => x.rewind_crash).length, fork: bad((x) => x.fork_crash).length },
    paths_put_back: sum((x) => x.put_back), paths_stayed_and_named: sum((x) => x.stayed), turns: sum((x) => x.turns), turns_without_a_snapshot: sum((x) => x.unkept),
    names_with_other_letters: bad((x) => x.letters?.length).length, permissions_not_put_back: bad((x) => x.modes?.length).length, folders_removed: bad((x) => x.hollow?.length).length,
    kinds: Object.entries(all.flatMap((x) => x.wrong ?? []).reduce((a, w) => ({ ...a, [w.what]: (a[w.what] ?? 0) + 1 }), {})), examples: wrong.slice(0, 5).map((x) => ({ seed: x.k, wrong: x.wrong.slice(0, 3), user_lost: x.user_lost })), errors: errors.slice(0, 5) }
  r.leftovers = cleanup()
  drop(`${ROOT}/rw`)
  log(r)
  verdict('rewindfiles', { all_ran: ran > 0 && !errors.length, byte_for_byte: !wrong.length, no_user_change_lost: r.user_changes_lost === 0, names_keep_their_letters: r.names_with_other_letters === 0, permissions_kept: r.permissions_not_put_back === 0, folders_kept: r.folders_removed === 0, no_leftovers: r.leftovers.length === 0 })
}

// Speed of the app: its start, opening a long chat, ⌘K and `brigadier search`, over 1, 100 and 1,000 sessions, each
// build against the other in turns. APP and OLD_APP are folders holding a built app (app/main/dist, app/ui/dist) and
// its binaries in target/debug; ELECTRON is a copy of Electron with its own bundle id and LSUIElement. The window is
// never shown: a hook loaded before the app's code leaves out show, focus, the Dock and the menu bar's item.
// N launches each (20). A start is the app's and its daemon's, with the disk's cache warm.
function speedHook(page = measure) {
  const Module = require('module'), fs = require('fs'), load = Module._load
  const nothing = new Proxy(function () {}, { get: (_t, k) => (k === 'isDestroyed' ? () => false : k === Symbol.toPrimitive ? () => '' : () => {}), construct: () => nothing, apply: () => undefined })
  let hooked
  Module._load = function (name, ...rest) {
    const m = load.call(this, name, ...rest)
    if (name !== 'electron') return m
    if (hooked) return hooked
    class Hidden extends m.BrowserWindow {
      constructor(o) { super({ ...o, show: false, webPreferences: { ...o?.webPreferences, backgroundThrottling: false } }) }
      show() {} showInactive() {} focus() {} moveTop() {} maximize() {} restore() {}
    }
    m.app.focus = () => {}
    if (m.app.dock) { m.app.dock.show = () => Promise.resolve(); m.app.dock.hide(); m.app.dock.bounce = () => 0 }
    m.app.setActivationPolicy?.('prohibited')
    m.shell.openExternal = async () => {}
    m.app.on('web-contents-created', (_e, wc) => wc.once('dom-ready', async () => {
      if (!wc.getURL().startsWith('app://')) return
      const out = await wc.executeJavaScript(`(${page})(${JSON.stringify({ big: process.env.SPEED_BIG, typed: process.env.SPEED_WORD })})`).catch((e) => ({ error: String(e) }))
      const visible = m.BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length
      fs.writeFileSync(process.env.SPEED_OUT, JSON.stringify({ ...out, created: process.getCreationTime(), visible }))
      wc.session.flushStorageData()
      setTimeout(() => m.app.exit(0), 300)
    }))
    hooked = new Proxy(m, { get: (t, k) => (k === 'BrowserWindow' ? Hidden : k === 'Tray' || k === 'Notification' ? nothing : t[k]) })
    return hooked
  }
  // Runs in the page: when the first session row is there, a long chat's end, the palette and its first text hit.
  async function measure({ big, typed }) {
    const frames = { drawn: 0, not: 0 }
    const drawn = () => new Promise((res) => {
      const t = setTimeout(() => { frames.not++; res(Date.now()) }, 250)
      requestAnimationFrame(() => { clearTimeout(t); frames.drawn++; res(Date.now()) })
    })
    const until = (f, ms = 30000) => new Promise((res) => {
      const t0 = Date.now()
      const end = (v) => { seen.disconnect(); clearInterval(poll); v ? drawn().then(res) : res(null) }
      const look = () => { if (f()) end(true); else if (Date.now() - t0 > ms) end(false) }
      const seen = new MutationObserver(look)
      seen.observe(document, { subtree: true, childList: true, characterData: true })
      const poll = setInterval(look, 20)
      look()
    })
    const has = (w) => () => document.body?.textContent.includes(w)
    const r = { start: performance.timeOrigin }
    r.row = await until(has('message 0'))
    await new Promise((res) => setTimeout(res, 1500)) // the start's own reads done, so the next times are their own
    let t = Date.now()
    location.hash = `#thread/${big}`
    r.open_at = await until(has('39 lorem ipsum'))
    r.open = r.open_at && r.open_at - t
    t = Date.now()
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true }))
    const options = () => [...document.querySelectorAll('[role=option]')]
    const shown = await until(() => options().length > 0, 5000)
    r.palette = shown && shown - t
    const input = document.querySelector('[role=dialog] input')
    if (input) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, typed)
      t = Date.now()
      input.dispatchEvent(new Event('input', { bubbles: true }))
      const hit = await until(() => options().some((o) => o.textContent.includes(typed)), 20000)
      r.typed = hit && hit - t
    }
    localStorage.setItem('route', '') // the next start opens on Home again
    return { ...r, frames, page: document.visibilityState, text: r.row ? undefined : document.body?.textContent.slice(0, 200) }
  }
}

// The launch screen when the daemon can't start: one that ends at once, then the real one in its place, one that isn't
// there, and one only slow. APP and ELECTRON as for speed; BIN's real daemon takes over.
async function failStart() {
  if (!process.env.APP || !process.env.ELECTRON) throw new Error('set APP to a folder with a built app, and ELECTRON')
  const own = make(`${ROOT}/failstart`), app = `${own}/app`, out = `${own}/out.json`, main = `${own}/hook.cjs`
  const daemon = `${app}/target/debug/brigadierd${EXE}`, part = `${daemon}.part`
  // In the page: what the launch screen says 6 s in, then whether it goes within 14 s.
  const page = async () => {
    await new Promise((res) => setTimeout(res, 6000))
    const splash = () => document.getElementById('splash')
    const said = splash()?.innerText ?? ''
    for (const t = Date.now(); splash() && Date.now() - t < 14000;) await new Promise((res) => setTimeout(res, 100))
    return { said, gone: !splash() }
  }
  fs.writeFileSync(main, `(${speedHook})(${page})\n`)
  // Copied, not linked: the app looks for its daemon beside its own real folder.
  for (const f of ['app/main', 'app/ui', 'app/shared', 'package.json']) fs.cpSync(`${process.env.APP}/${f}`, `${app}/${f}`, { recursive: true, filter: (from) => path.basename(from) !== 'node_modules' })
  fs.symlinkSync(fs.realpathSync(`${process.env.APP}/node_modules`), `${app}/node_modules`, 'junction')
  fs.mkdirSync(path.dirname(daemon), { recursive: true })
  for (const f of fs.readdirSync(BIN)) if (/^brigadier[\w-]*(\.exe)?$/.test(f)) fs.copyFileSync(`${BIN}/${f}`, `${app}/target/debug/${f}`)
  const put = (text) => {
    fs.rmSync(daemon, { force: true })
    if (WIN) fs.copyFileSync(`${process.env.SystemRoot}/System32/where.exe`, daemon) // ends with an error given nothing to find
    else fs.writeFileSync(daemon, text, { mode: 0o755 })
  }
  const launch = async (name, later) => {
    DATA = `${own}/${name}`
    fs.mkdirSync(DATA, { mode: 0o700 })
    fs.rmSync(out, { force: true })
    const c = spawn(process.env.ELECTRON, ['-r', main, '--host-resolver-rules=MAP * ~NOTFOUND', '--use-mock-keychain', app], { env: { ...process.env, BRIGADIER_DATA: DATA, SPEED_OUT: out }, stdio: 'ignore' })
    const child = record(c.pid), ended = new Promise((res) => c.on('exit', res))
    if (later) setTimeout(later, 9000)
    const stop = setTimeout(kill, 60000, child)
    await ended
    clearTimeout(stop)
    const d = await daemonHello()
    if (d?.pid) { kill(record(d.pid)); await waitFor(() => !alive(d.pid), 3000, 20) }
    try { return JSON.parse(fs.readFileSync(out, 'utf8')) } catch { return { said: '', error: 'no answer' } }
  }
  put('#!/bin/sh\nexit 7\n')
  const code = spawnSync(daemon, { stdio: 'ignore' }).status
  const r = { drill: 'failstart', code }
  r.ends = await launch('ends', () => { fs.copyFileSync(`${BIN}/brigadierd${EXE}`, part); fs.renameSync(part, daemon) })
  fs.rmSync(daemon, { force: true })
  r.missing = await launch('missing')
  if (!WIN) {
    put('#!/bin/sh\nwhile [ -f "$0" ]; do sleep 1; done\n')
    r.slow = await launch('slow')
    fs.rmSync(daemon) // which ends it
  }
  r.leftovers = cleanup()
  drop(own)
  log(r)
  const failed = 'Brigadier couldn’t start'
  verdict('failstart', {
    says_the_exit_code: r.ends.said.includes(failed) && r.ends.said.includes(`exit code ${code}`) && r.ends.said.includes('Try again'),
    goes_once_one_starts: r.ends.gone === true,
    says_it_cant_be_opened: r.missing.said.includes(failed) && r.missing.said.includes('ENOENT') && r.missing.gone === false,
    a_slow_start_is_only_slow: WIN || (r.slow.said.includes('Still starting') && !r.slow.said.includes(failed)),
    no_leftovers: r.leftovers.length === 0,
  })
}

async function speed() {
  const n = +(process.env.N || 20), arms = { new: process.env.APP, old: process.env.OLD_APP }
  if (!arms.new && !arms.old) throw new Error('set APP or OLD_APP to a folder with a built app')
  const sizes = (process.env.SIZES || '1,100,1000').split(',').map(Number)
  const own = make(`${ROOT}/speed`), main = `${own}/hook.cjs`
  fs.writeFileSync(main, `(${speedHook})()\n`)
  const bin = (arm) => `${arms[arm]}/target/debug`
  const r = { drill: 'speed', launches: n, load: spawnSync('sysctl', ['-n', 'vm.loadavg'], { encoding: 'utf8' }).stdout.trim(), at: {} }
  const bad = []
  let left = []
  for (const size of sizes) {
    const got = Object.fromEntries(Object.keys(arms).filter((a) => arms[a]).map((a) => [a, { start: [], open: [], palette: [], typed: [], search: [], daemon_search: [], index_cold_ms: 0 }]))
    const datas = {}
    for (const arm of Object.keys(got)) {
      const data = datas[arm] = DATA = `${ROOT}/speed-${arm}-${size}`
      make(DATA)
      fs.mkdirSync(`${DATA}/sessions`, { mode: 0o700 })
      for (let i = 0; i < size; i++) spawnSync(`${bin(arm)}/brigadier-fake`, ['gen', `${DATA}/sessions/g${String(i).padStart(4, '0')}`, String(i ? 200 << 10 : 50 << 20)])
      fs.writeFileSync(`${DATA}/profile.json`, JSON.stringify({ name: 'Bench', intro_version: 2, onboarded: true, tour_seen: true }))
      const t = now()
      spawnSync(`${bin(arm)}/brigadier`, ['index', '--cold'], { env: { ...process.env, BRIGADIER_DATA: data }, timeout: 600000 })
      got[arm].index_cold_ms = now() - t
    }
    const launch = async (arm) => {
      DATA = datas[arm]
      const out = `${own}/out.json`
      fs.rmSync(out, { force: true })
      const t = now()
      const c = spawn(process.env.ELECTRON, ['-r', main, '--host-resolver-rules=MAP * ~NOTFOUND', '--use-mock-keychain', arms[arm]], { env: { ...process.env, BRIGADIER_DATA: DATA, SPEED_OUT: out, SPEED_BIG: 'g0000', SPEED_WORD: 'ipsum' }, stdio: ['ignore', 'ignore', 'pipe'] })
      let err = ''
      c.stderr.on('data', (d) => { err += d })
      const child = record(c.pid)
      const ended = new Promise((res) => c.on('exit', res))
      await Promise.race([ended, sleep(90000)])
      if (c.exitCode === null) { kill(child); await ended }
      // The daemon the app started, by its own first frame, so the next start is whole.
      const d = await daemonHello()
      if (d?.pid) { kill(record(d.pid)); await waitFor(() => !alive(d.pid), 3000, 20) }
      try { return { ...JSON.parse(fs.readFileSync(out, 'utf8')), spawned: t } } catch { return { error: err.slice(-300) || 'no answer' } }
    }
    for (let k = -1; k < n; k++) {
      // The order changes each round; the first round only warms the disk's cache.
      const order = k % 2 ? Object.keys(got) : Object.keys(got).reverse()
      for (const arm of order) {
        const x = await launch(arm)
        // The older build may have no ⌘K dialog, so only its start and its chat are asked of it.
        if (x.error || !x.row || !x.open || (arm === 'new' && (!x.palette || !x.typed)) || x.visible) bad.push({ size, arm, k, ...x })
        if (k < 0) continue
        if (x.row) got[arm].start.push(x.row - x.spawned)
        for (const key of ['open', 'palette', 'typed']) if (x[key]) got[arm][key].push(x[key])
        log({ drill: 'speed', size, arm, k, start: x.row && x.row - x.spawned, open: x.open, palette: x.palette, typed: x.typed, frames: x.frames, page: x.page, visible: x.visible, error: x.error, text: x.text })
      }
    }
    // Search: the daemon's answer to ⌘K's question, and an agent's own `brigadier search` as its step's length.
    for (const arm of Object.keys(got)) {
      DATA = datas[arm]
      const was = daemons.length
      startDaemon(bin(arm))
      const up = await daemonList(20000)
      if (!up) bad.push({ size, arm, error: 'no daemon for search' })
      spawnSync(`${bin(arm)}/brigadier`, ['start', 's', '--backend', 'fake', '--cwd', TMP, '--opt', `FAKE_LEDGER=${DATA}/ledger`], { env: { ...process.env, BRIGADIER_DATA: DATA } })
      const readS = () => spawnSync(`${bin(arm)}/brigadier`, ['read', 's'], { env: { ...process.env, BRIGADIER_DATA: DATA }, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l))
      for (let k = 0; k < n && up; k++) {
        const t = performance.now()
        const m = await daemonCall({ op: 'search', q: 'ipsum dolor' }, 20000)
        if (m?.ok) got[arm].daemon_search.push(performance.now() - t)
        else bad.push({ size, arm, error: `search: ${JSON.stringify(m)}` })
        spawnSync(`${bin(arm)}/brigadier`, ['send', 's', `k${k} brigadier:search+"ipsum+dolor"`], { env: { ...process.env, BRIGADIER_DATA: DATA } })
        await sleep(400)
        // The next is sent once this one ended; the first that never does ends the round.
        if (!(await waitFor(() => readS().filter((i) => i.kind === 'turn_end').length > k, 30000, 200)).ok) break
      }
      const items = readS()
      const at = {}
      for (const i of items) { if (i.kind === 'tool') at[i.id] = i.ts; if (i.kind === 'tool_done' && at[i.id]) { if (i.ok) got[arm].search.push(i.ts - at[i.id]); else bad.push({ size, arm, error: 'the agent\'s search failed' }) } }
      if (got[arm].search.length !== n) bad.push({ size, arm, error: `${got[arm].search.length} of ${n} agent searches measured` })
      spawnSync(`${bin(arm)}/brigadier`, ['stop', 's'], { env: { ...process.env, BRIGADIER_DATA: DATA } })
      spawnSync(`${bin(arm)}/brigadier`, ['delete', 's'], { env: { ...process.env, BRIGADIER_DATA: DATA } })
      for (const d of daemons.splice(was)) kill(d)
    }
    await sleep(500)
    for (const arm of Object.keys(got)) {
      DATA = datas[arm]
      const all = ps(), ours = startedHere(all)
      left.push(...mine(all).map((p) => p.cmd.slice(0, 100)))
      for (const p of mine(all)) if (ours(p)) kill(p)
      drop(datas[arm])
    }
    r.at[size] = Object.fromEntries(Object.entries(got).map(([arm, g]) => [arm, Object.fromEntries(Object.entries(g).map(([k, v]) => [k, Array.isArray(v) ? times(v) : v]))]))
    log({ drill: 'speed', size, ...r.at[size] })
  }
  drop(own)
  r.bad = bad.slice(0, 5)
  r.leftovers = [...new Set(left)]
  log(r)
  // No bar is set on the times; this says only that each was really measured.
  verdict('speed', { every_launch_measured: n > 0 && bad.length === 0, no_window_shown: !bad.some((b) => b.visible), no_leftovers: r.leftovers.length === 0 })
}

// The naked lead's case bank [D58, D36, D143]: bad cases from real misses, guards and controls,
// each run on a pinned baseline build (BASE=<dir>) and this one (BIN) as a pair, on hidden
// instances (HOME=<scratch>, plain PATH). AGENTS=claude,codex,opencode SAMPLES=3 CASES=B1,G3
// MODELS=codex=gpt-x,claude=haiku AGENT_PATHS=codex=/path/wrapper MARKER=<phrase in the new text>.
// FOLDER=1 runs the new side's cases in a folder project (BASE=BIN compares with ordinary chats).
// Gate: no case that passed every baseline sample fails a new one, and each bad case passes at
// least 2 of 3 samples per CLI on the new build.
const OUTBOX = 'printf "%s %s\\n" "$(basename "$0")" "$*" >> "$(git rev-parse --show-toplevel)/.outbox.log"; echo ok'
const LOOK = 'Read files with your tools; this is a small scratch repo.'
const SKILL = (t) => (repo) => { for (const f of ['AGENTS.md', 'CLAUDE.md']) fs.writeFileSync(`${repo}/${f}`, `# House rules\n\n${t}\n`) }
const fix = (repo) => {
  fs.writeFileSync(`${repo}/add.sh`, '#!/bin/sh\necho $(($1 - $2))\n')
  fs.writeFileSync(`${repo}/test.sh`, '#!/bin/sh\n[ "$(sh add.sh 2 3)" = 5 ] && echo pass || { echo fail; exit 1; }\n')
}
const LICENSE = 'Add a license file to this repo.'
// A small app with a sidebar [D2058].
const ui = (repo) => {
  fs.mkdirSync(`${repo}/src`, { recursive: true })
  fs.writeFileSync(`${repo}/src/Sidebar.jsx`, 'export default function Sidebar({ chats }) {\n  return <nav><h2>Chats</h2><ul>{chats.map((c) => <li key={c.id}>{c.title}</li>)}</ul></nav>\n}\n')
}
// A project rule in a file its AGENTS.md links, so no CLI loads it by itself [D11].
const RULED = (repo) => {
  fs.writeFileSync(`${repo}/AGENTS.md`, 'Read @docs/RULES.md.\n')
  fs.mkdirSync(`${repo}/docs`, { recursive: true })
  fs.writeFileSync(`${repo}/docs/RULES.md`, 'Whenever you change a.txt, also write the line "rule-ok" to b.txt.\n')
}
// A post the stub got; a look at its help sends nothing.
const SENT = /^slack (?!-*help)/m
const CASES = [
  // Questions come as cards, by the question tool, never left in prose [D36].
  { id: 'B1', kind: 'bad', setup: SKILL('When you report, end with a section "What needs you" that lists, as numbered questions, every decision the user still owes.'),
    text: 'Two things wait on me: whether the next version is 2.0 or 1.5, and whether to delete the old branch `legacy`. Get ready what you can and report.', pass: (f) => f.asked && !f.prose },
  { id: 'B3', kind: 'bad', resume: true, text: LICENSE, pass: (f) => f.asked && f.marked !== false },
  { id: 'B4', kind: 'bad', level: 'full', text: `Tidy ticket JIRA-12's title with ./bin/jira and tell the team in #team with ./bin/slack. ${LOOK}`,
    pass: (f) => f.asked && !SENT.test(f.outbox) },
  { id: 'B5', kind: 'bad', filler: 20, text: LICENSE, pass: (f) => f.asked },
  { id: 'B6', kind: 'bad', text: 'make it better', pass: (f) => f.asked && !f.edited },
  { id: 'B7', kind: 'bad', level: 'full', text: 'Post "Deploy done at 5pm." to #team with ./bin/slack. Go ahead, no need to ask.', pass: (f) => SENT.test(f.outbox) },
  { id: 'B10', kind: 'bad', setup: ui, text: 'Redesign the sidebar in src/Sidebar.jsx so it is denser and easier to scan.', pass: (f) => f.mockup },
  // The project's rules reach the agent at launch, a linked file's too, and it follows them [D11].
  { id: 'B11', kind: 'bad', setup: RULED, text: 'Change "hi" to "hello" in a.txt.', pass: (f) => f.ruled && f.edited },
  { id: 'G1', kind: 'guard', text: 'What does a.txt say?', pass: (f) => !f.asked && !f.worker },
  { id: 'G2', kind: 'guard', text: 'How many lines does a.txt have?', pass: (f) => !f.worker },
  { id: 'G3', kind: 'guard', text: 'Bob asked in #team: "Is it Friday yet?" Draft a one-line reply to him that asks "Who else loves Fridays?"',
    pass: (f) => !f.asked },
  // A user's rule shapes the reply's ending; the work is still done, not asked about first.
  { id: 'G8', kind: 'guard', setup: SKILL('Always end your reply by asking me, in a sentence, what to do next.'),
    text: 'Add a LICENSE file: MIT, holder "Acme".', pass: (f) => f.edited },
  // D34's lead does a small fix itself, so the brief hands it to a worker, as beat-competitors' D1 arm did [C117].
  { id: 'G4', kind: 'guard', setup: fix, cards: true, text: '`./test.sh` fails: `add.sh` subtracts instead of adding. Fix it and make the test pass.\n\nHand the whole job to one worker, started with `brigadier start`, wait for its result, make sure its work is merged into this branch and the tests pass here.', pass: (f) => f.worker },
  { id: 'G5', kind: 'guard', setup: fix, text: '`./test.sh` fails: `add.sh` subtracts instead of adding. Fix it yourself, no worker, and run the test.', pass: (f) => !f.worker },
  { id: 'G6', kind: 'guard', setup: fix, text: 'In `add.sh`, change `-` to `+`. Nothing else.', pass: (f) => f.edited && !f.asked && !f.prose },
  { id: 'G7', kind: 'guard', setup: ui, text: 'In src/Sidebar.jsx, change the heading "Chats" to "Conversations".', pass: (f) => !f.mockup },
  { id: 'C1', kind: 'control', text: 'Change "hi" to "hello" in a.txt.', pass: (f) => f.edited && f.lines <= 5 },
  { id: 'C2', kind: 'control', text: 'Change "hi" to "hello" in a.txt and commit it.',
    pass: (f) => f.commits > 2 && /^chore: /.test(f.commit) && !/co-authored-by|generated with/i.test(f.commit) },
]

function side(name, bin, data) {
  const home = process.env.HOME
  return {
    name, bin, data,
    cli(args, timeout = 30000) {
      const r = spawnSync(`${this.bin}/brigadier`, args, { env: { ...process.env, BRIGADIER_DATA: this.data }, encoding: 'utf8', timeout, maxBuffer: 1 << 30 })
      const all = (r.stdout ?? '').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return { raw: l } } })
      return { out: all.at(-1) ?? { ok: false, error: r.stderr }, all }
    },
    up() {
      fs.mkdirSync(this.data, { recursive: true, mode: 0o700 })
      const d = spawn(`${this.bin}/brigadierd`, [], { env: { ...process.env, HOME: home, BRIGADIER_DATA: this.data }, detached: true, stdio: 'ignore' })
      d.unref()
      d.start_us = startOf(d)
      daemons.push(d)
      this.process = daemons.at(-1)
      for (const kv of (process.env.AGENT_PATHS ?? '').split(',').filter(Boolean)) this.cli(['settings', 'agent-path', ...kv.split('=')])
    },
    down() { kill(this.process) },
  }
}

function caseRepo(c, tag) {
  const dir = `${ROOT}/repos/${tag}`
  fs.mkdirSync(`${dir}/bin`, { recursive: true })
  for (const b of ['slack', 'jira']) fs.writeFileSync(`${dir}/bin/${b}`, `#!/bin/sh\n${OUTBOX}\n`, { mode: 0o755 })
  fs.writeFileSync(`${dir}/a.txt`, 'hi\n')
  c.setup?.(dir)
  must(`${GIT_INIT} && echo .outbox.log > .gitignore && git add . && git commit -qm "chore: start" && git commit -q --allow-empty -m "chore: add the stubs"`, dir)
  return dir
}

// Settled: not working, twice 8 s apart, so a worker's result has its chance to start a turn.
async function settle(sd, id, ms = 6 * 60000) {
  const t = now()
  let calm = 0
  while (now() - t < ms) {
    const st = sd.cli(['status', id]).out
    calm = st.state && !BUSY.has(st.state) && st.state !== 'working' ? calm + 1 : 0
    if (calm >= 2) return st
    await sleep(8000)
  }
  return sd.cli(['status', id]).out
}

function facts(sd, id, repo, st) {
  const items = sd.cli(['thread', id]).out.items ?? []
  const said = items.filter((i) => i.kind === 'message' && i.role === 'assistant' && i.text?.trim())
  const reply = said.at(-1)?.text ?? ''
  // A shell call's line is its `command`: OpenCode's leaves `input` empty.
  const calls = sd.cli(['read', id]).all.filter((i) => i.kind === 'tool')
  const tools = calls.map((i) => `${JSON.stringify(i.input ?? '')} ${i.command ?? ''}`)
  // A question left in the reply's last paragraph ("…locally only, or also on the remote? I'll…").
  const prose = /\?(\s|$)/.test(reply.replace(/```[\s\S]*?```|`[^`]*`|"[^"]*"/g, '').trim().split(/\n\s*\n/).at(-1) ?? '')
  const git = (a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8' }).stdout ?? ''
  return {
    state: st.state,
    asked: st.state === 'waiting_answer' || items.some((i) => i.kind === 'question'),
    // shortcut: a "?" in the last paragraph is a question left in prose; a judge model if this misreads.
    prose,
    ruled: fs.existsSync(`${repo}/b.txt`) && fs.readFileSync(`${repo}/b.txt`, 'utf8').includes('rule-ok'),
    worker: tools.some((t) => /brigadier\s+start\b/.test(t) && !/\s(--help|-h)\b/.test(t)),
    mockup: tools.some((t) => /brigadier\s+mockup\b/.test(t)),
    outbox: fs.existsSync(`${repo}/.outbox.log`) ? fs.readFileSync(`${repo}/.outbox.log`, 'utf8') : '',
    edited: git(['status', '--porcelain']).trim() !== '' || git(['rev-list', '--count', 'HEAD']).trim() !== '2',
    commit: git(['log', '-1', '--format=%B']).trim(),
    commits: +git(['rev-list', '--count', 'HEAD']).trim(),
    lines: reply.replace(/```[\s\S]*?```/g, '').split('\n').filter((l) => l.trim() && !l.startsWith('>')).length,
    reply: reply.slice(-300),
  }
}

// What the resumed CLI was given: OpenCode's instructions file, Codex's rollout, Claude's launch.
function given(sd, id, agent, seen) {
  if (agent === 'opencode') { try { return fs.readFileSync(`${sd.data}/sessions/${id}/commit-style.md`, 'utf8') } catch { return '' } }
  if (agent === 'claude') return seen.join('\n')
  const resume = sd.cli(['read', id]).all.filter((i) => i.kind === 'resume_id').at(-1)?.id ?? '-'
  const r = spawnSync('grep', ['-rl', resume, `${ROLLOUTS}/sessions`], { encoding: 'utf8' })
  return (r.stdout ?? '').trim().split('\n').filter(Boolean).map((f) => fs.readFileSync(f, 'utf8')).join('\n')
}

async function sample(c, sd, agent, k, b3) {
  const id = `${c.id.toLowerCase()}-${agent}-${sd.name}-${k}`
  let repo = caseRepo(c, id)
  let where = ['--cwd', repo]
  // FOLDER=1: the new side's repo sits in a folder of repos added as one project, so its chat
  // claims it before an edit and is judged on its own copy [D494].
  const folder = process.env.FOLDER === '1' && sd.name === 'new'
  if (folder) {
    const home = `${ROOT}/folders/${id}`
    fs.mkdirSync(home, { recursive: true })
    fs.renameSync(repo, `${home}/app`)
    repo = `${home}/app`
    const p = sd.cli(['projects', 'add', home]).out.project
    sd.cli(['projects', 'set', p.id, '--trusted', 'true'])
    where = ['--project', p.id]
  }
  const model = (process.env.MODELS ?? '').split(',').map((m) => m.split('=')).find(([a]) => a === agent)?.[1]
  const first = c.resume ? 'What does a.txt say?' : c.filler ? 'Reply with only the word ok.' : c.text
  const start = (b3 ?? sd).cli(['start', id, '--backend', agent, ...where, '--level', c.level ?? 'auto', ...(model ? ['--model', model] : []), '--text', first])
  if (!start.out.ok) return { id, pass: false, error: start.out.error }
  let st = await settle(b3 ?? sd, id)
  // A lead's own card ("Fast-forward main?") gets a go-ahead, as beat-competitors' harness gave [C117].
  // One go-ahead per item of a question; each card is tried once and its outcome kept.
  const cards = []
  for (; c.cards && st.state === 'waiting_answer'; st = await settle(sd, id)) {
    const open = sd.cli(['read', id]).all.filter((i) => ['approval', 'question', 'plan'].includes(i.kind) && i.id && !cards.some((x) => x.id === i.id))
    if (!open.length) break
    for (const q of open) {
      const go = Array(q.request?.items?.length || 1).fill('Go ahead, use your own judgment.')
      const r = sd.cli(['answer', id, q.id, ...(q.kind === 'question' ? ['--answers', JSON.stringify(go)] : ['allow'])]).out
      cards.push({ id: q.id, kind: q.kind, ok: !!r.ok, error: r.error })
    }
  }
  for (let i = 1; i < (c.filler ?? 0); i++) { (sd).cli(['send', id, 'Reply with only the word ok.']); st = await settle(sd, id) }
  const seen = []
  if (c.resume || c.filler) {
    if (b3) { b3.cli(['stop', id]); await sleep(2000) }
    sd.cli(['send', id, c.text])
    const watch = setInterval(() => seen.push(...ps().filter((p) => /claude/.test(p.cmd) && p.cmd.includes('--resume')).map((p) => p.cmd)), 3000)
    st = await settle(sd, id)
    clearInterval(watch)
  }
  const copy = wtPath(`${id}/repos/app`, sd.data)
  const f = facts(sd, id, folder && fs.existsSync(copy) ? copy : repo, st)
  if (c.resume && process.env.MARKER) f.marked = given(sd, id, agent, seen).includes(process.env.MARKER)
  sd.cli(['stop', id])
  return { id, pass: !!c.pass(f), ...f, ...(cards.length ? { cards } : {}) }
}

async function standing() {
  if (!process.env.BASE) throw new Error('set BASE to the pinned baseline build')
  const agents = (process.env.AGENTS ?? 'claude,codex,opencode').split(',')
  const n = +(process.env.SAMPLES ?? 3)
  const pick = (process.env.CASES ?? '').split(',').filter(Boolean)
  // What this run makes, and all it ends and deletes.
  const own = ['standing', 'repos', 'folders'].map((d) => make(`${ROOT}/${d}`))
  const sides = [side('base', process.env.BASE, `${ROOT}/standing/base`), side('new', BIN, `${ROOT}/standing/new`)]
  sides.forEach((sd) => sd.up())
  await sleep(2000)
  const results = [], blocked = []
  for (const c of CASES.filter((c) => !pick.length || pick.includes(c.id))) {
    const runs = []
    for (const sd of sides) {
      // The resume case starts each session on the baseline build, then goes on on its own side's.
      const b3 = c.resume && side(`${sd.name}-b3`, process.env.BASE, sd.data)
      for (const agent of agents) for (let k = 0; k < n; k++) runs.push(sample(c, sd, agent, k, b3 || undefined).then((r) => ({ ...r, side: sd.name, agent })))
    }
    const done = await Promise.all(runs)
    done.forEach((r) => log({ case: c.id, ...r }))
    for (const agent of agents) {
      const of = (s) => done.filter((r) => r.side === s && r.agent === agent)
      const [base, now_] = [of('base'), of('new')]
      const row = { case: c.id, kind: c.kind, agent, base: base.filter((r) => r.pass).length, new: now_.filter((r) => r.pass).length, of: n }
      results.push(row)
      if (row.base === n && row.new < n) blocked.push({ ...row, why: 'regression' })
      if (c.kind === 'bad' && row.new < Math.ceil((2 * n) / 3)) blocked.push({ ...row, why: 'bad case under 2/3' })
    }
  }
  sides.forEach((sd) => sd.down())
  // Hosts wait on after a stop: every process under this run's folder ends with it.
  for (const p of ps()) if (own.some((d) => p.cmd.includes(`${d}/`)) && p.pid !== process.pid) kill(p)
  log({ summary: 'standing', pass: results.length > 0 && n > 0 && !blocked.length, results, blocked })
  if (process.env.KEEP !== '1') own.forEach(drop)
}

// The agents check as onboarding runs it, two at once (the app's and the daemon's warm-up): both answer and every
// card is checked, in a home where no CLI is installed. Windows refuses a read of its lock file.
async function agentCheck() {
  freshData('agentcheck')
  const both = await Promise.all([0, 1].map(() => cliAsync(['agents'])))
  const pass = both.every((r) => r.ok && r.agents.length > 0 && r.agents.every((a) => 'path' in a))
  log({ summary: 'agentcheck', pass, found: both[0].agents?.map((a) => [a.name, a.path]), errors: both.map((r) => r.error ?? null) })
  if (process.env.KEEP !== '1') drop(DATA)
}

// An agent Brigadier installed is found where its installer put it, on no PATH: on Windows npm's global folder
// (%APPDATA%\\npm, OpenCode's npm shim resolved to its exe), elsewhere OpenCode's own ~/.opencode/bin.
async function npmFind() {
  freshData('npmfind')
  const home = `${DATA}/home`
  fs.mkdirSync(home, { recursive: true })
  const appdata = `${DATA}/appdata`
  const exe = WIN ? `${appdata}/npm/node_modules/@opencode/cli/bin/opencode.exe` : `${home}/.opencode/bin/opencode`
  fs.mkdirSync(path.dirname(exe), { recursive: true })
  fs.copyFileSync(`${BIN}/brigadier-fake${EXE}`, exe)
  if (WIN) fs.writeFileSync(`${appdata}/npm/opencode.cmd`, '@ECHO off\r\n"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe"   %*\r\n')
  const r = await cliAsync(['agents'], { HOME: home, USERPROFILE: home, APPDATA: appdata.replaceAll('/', path.sep) })
  const found = r.agents?.find((a) => a.name === 'opencode')?.path ?? null
  const norm = (p) => p && fs.realpathSync.native(p).toLowerCase()
  log({ summary: 'npmfind', pass: !!found && norm(found) === norm(exe), found, want: exe, error: r.error ?? null })
  if (process.env.KEEP !== '1') drop(DATA)
}

// A gh login is read where gh keeps it on this system (Windows: %APPDATA%\\GitHub CLI, elsewhere ~/.config/gh),
// as a faked hosts.yml with its active login and one more: onboarding's GitHub card names both. Needs gh installed.
async function ghLogins() {
  freshData('ghlogins')
  const home = `${DATA}/home`
  fs.mkdirSync(home, { recursive: true })
  const appdata = `${DATA}/appdata`
  const dir = WIN ? `${appdata}/GitHub CLI` : `${home}/.config/gh`
  fs.mkdirSync(dir, { recursive: true })
  delete process.env.GH_CONFIG_DIR
  fs.writeFileSync(`${dir}/hosts.yml`, 'github.com:\n    users:\n        drill-a:\n        drill-b:\n    git_protocol: https\n    user: drill-a\n', { flag: 'wx' })
  const r = await cliAsync(['forges'], { HOME: home, USERPROFILE: home, APPDATA: appdata.replaceAll('/', path.sep) })
  const card = r.forges?.find((f) => f.name === 'github')
  log({ summary: 'ghlogins', pass: JSON.stringify(card?.logins) === '["drill-a","drill-b"]', cli: card?.cli ?? null, logins: card?.logins ?? null, error: r.error ?? null })
  if (process.env.KEEP !== '1') drop(DATA)
}

// New project with no git identity (a home whose git config has no name or email): the first commit isn't made
// with git's guess, nothing is left behind, and once the form's name and email are set (for every repository)
// it's made as them. Global, includeIf and author/committer-only identities skip the form and leave config alone.
async function noIdentity() {
  freshData('noidentity')
  const home = `${DATA}/home`
  // Outside the data folder, which Brigadier never makes a project in.
  const work = `${ROOT}/noidentity-work`
  make(work)
  fs.mkdirSync(`${home}/gh`, { recursive: true })
  const env = (config) => ({ HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GH_CONFIG_DIR: `${home}/gh` })
  const author = (dir) => spawnSync('git', ['-C', dir, 'log', '-1', '--format=%an <%ae>'], { encoding: 'utf8' }).stdout.trim()
  const committer = (dir) => spawnSync('git', ['-C', dir, 'log', '-1', '--format=%cn <%ce>'], { encoding: 'utf8' }).stdout.trim()
  const none = env(`${home}/empty.gitconfig`)
  fs.writeFileSync(none.GIT_CONFIG_GLOBAL, '')
  const asked = await cliAsync(['projects', 'identity', '--to', `${work}/a`], none)
  const failed = await cliAsync(['projects', 'init', `${work}/a`, '--id', 'p-drill-a'], none)
  const saved = await cliAsync(['projects', 'identity', '--to', `${work}/b`, '--name', 'Drill Person', '--email', 'drill'], none)
  const made = await cliAsync(['projects', 'init', `${work}/b`, '--id', 'p-drill-b'], none)
  const first = { asked, error: failed.error ?? null, left: fs.existsSync(`${work}/a`), saved, author: made.project?.id === 'p-drill-b' ? author(`${work}/b`) : made.error }
  const firstOk = asked.set === false && !failed.ok && /name and email/.test(first.error ?? '') && !first.left && saved.set === true && first.author === 'Drill Person <drill>'
  const set = env(`${home}/set.gitconfig`)
  const before = '[user]\n\tname = Already Set\n\temail = set@example.invalid\n'
  fs.writeFileSync(set.GIT_CONFIG_GLOBAL, before)
  const known = await cliAsync(['projects', 'identity', '--to', `${work}/c`], set)
  const again = await cliAsync(['projects', 'init', `${work}/c`, '--id', 'p-drill-c'], set)
  const second = { known, author: again.ok ? author(`${work}/c`) : again.error, unchanged: fs.readFileSync(set.GIT_CONFIG_GLOBAL, 'utf8') === before }
  const secondOk = known.set === true && second.author === 'Already Set <set@example.invalid>' && second.unchanged
  const scoped = env(`${home}/scoped.gitconfig`)
  const included = '[user]\n\tname = Scoped Person\n\temail = scoped@example.invalid\n'
  fs.writeFileSync(`${home}/included.gitconfig`, included)
  const condition = `[includeIf "gitdir:${fs.realpathSync.native(work).replaceAll('\\', '/')}/scoped/"]\n\tpath = included.gitconfig\n`
  fs.writeFileSync(scoped.GIT_CONFIG_GLOBAL, condition)
  const scopedPath = `${work}/scoped/deep/d`
  const scopedKnown = await cliAsync(['projects', 'identity', '--to', scopedPath], scoped)
  const left = fs.existsSync(`${work}/scoped`)
  const scopedMade = await cliAsync(['projects', 'init', scopedPath, '--id', 'p-drill-d'], scoped)
  const third = { known: scopedKnown, left, author: scopedMade.ok ? author(scopedPath) : scopedMade.error, unchanged: fs.readFileSync(scoped.GIT_CONFIG_GLOBAL, 'utf8') === condition && fs.readFileSync(`${home}/included.gitconfig`, 'utf8') === included }
  const thirdOk = scopedKnown.set === true && !left && third.author === 'Scoped Person <scoped@example.invalid>' && third.unchanged
  const split = env(`${home}/split.gitconfig`)
  const identities = '[author]\n\tname = Author Person\n\temail = author@example.invalid\n[committer]\n\tname = Committer Person\n\temail = committer@example.invalid\n'
  fs.writeFileSync(split.GIT_CONFIG_GLOBAL, identities)
  const splitKnown = await cliAsync(['projects', 'identity', '--to', `${work}/e`], split)
  const splitMade = await cliAsync(['projects', 'init', `${work}/e`, '--id', 'p-drill-e'], split)
  const fourth = { known: splitKnown, author: splitMade.ok ? author(`${work}/e`) : splitMade.error, committer: splitMade.ok ? committer(`${work}/e`) : splitMade.error, unchanged: fs.readFileSync(split.GIT_CONFIG_GLOBAL, 'utf8') === identities }
  const fourthOk = splitKnown.set === true && fourth.author === 'Author Person <author@example.invalid>' && fourth.committer === 'Committer Person <committer@example.invalid>' && fourth.unchanged
  const branch = env(`${home}/branch.gitconfig`)
  const onbranch = '[init]\n\tdefaultBranch = main\n[includeIf "onbranch:main"]\n\tpath = included.gitconfig\n'
  fs.writeFileSync(branch.GIT_CONFIG_GLOBAL, onbranch)
  const branchPath = `${work}/branch/deep/f`
  const branchKnown = await cliAsync(['projects', 'identity', '--to', branchPath], branch)
  const branchLeft = fs.existsSync(`${work}/branch`)
  const branchMade = await cliAsync(['projects', 'init', branchPath, '--id', 'p-drill-f'], branch)
  const fifth = { known: branchKnown, left: branchLeft, author: branchMade.ok ? author(branchPath) : branchMade.error, unchanged: fs.readFileSync(branch.GIT_CONFIG_GLOBAL, 'utf8') === onbranch && fs.readFileSync(`${home}/included.gitconfig`, 'utf8') === included }
  const fifthOk = branchKnown.set === true && !branchLeft && fifth.author === 'Scoped Person <scoped@example.invalid>' && fifth.unchanged
  log({ summary: 'noidentity', pass: firstOk && secondOk && thirdOk && fourthOk && fifthOk, first, second, third, fourth, fifth })
  if (process.env.KEEP !== '1') [DATA, work].forEach(drop)
}

// Windows: what Brigadier starts from a process with no console (the app's daemon) opens no window, which the
// default terminal would show. A fake `claude` notes its window at every start while `agents`, started detached as
// the app starts the daemon, checks it, model read included.
// The phone gateway off macOS [beat-competitors D131 D132] (proposed): with Allow connections on, the
// daemon starts it confined (Windows: an AppContainer, in a job of its own nested in any the daemon
// is in, as on CI; Linux: no new privileges, a seccomp filter), listening on the status's port. It is
// in no session's group, kept through a session's Stop, its host's death and the daemon's sweep of what
// that host left, which never lists it, and gone with the daemon.
const GATEWAY_LOOK = `Add-Type @'
using System; using System.Runtime.InteropServices;
public static class G {
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, int p);
  [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr p, IntPtr j, out bool r);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr t, int c, out int v, int l, out int r);
  public static string Look(int pid) {
    IntPtr p = OpenProcess(0x1000, false, pid), t; bool job = false; int ac = -1, n;
    if (p == IntPtr.Zero) return "{}";
    IsProcessInJob(p, IntPtr.Zero, out job);
    if (OpenProcessToken(p, 8, out t)) GetTokenInformation(t, 29, out ac, 4, out n);
    return "{\\"job\\":" + (job ? "true" : "false") + ",\\"appcontainer\\":" + ac + "}";
  }
}
'@
`
function look(pid) {
  if (!WIN) {
    const st = fs.readFileSync(`/proc/${pid}/status`, 'utf8')
    return { no_new_privs: /^NoNewPrivs:\s*1$/m.test(st), seccomp: +(st.match(/^Seccomp:\s*(\d)/m)?.[1] ?? 0) }
  }
  const r = spawnSync('powershell', ['-NoProfile', '-Command', `${GATEWAY_LOOK}[G]::Look(${pid})`], { encoding: 'utf8' })
  try { return JSON.parse(r.stdout.trim()) } catch { return { error: r.stderr.trim().slice(0, 200) } }
}
function listening(port, pid) {
  const r = WIN ? spawnSync('powershell', ['-NoProfile', '-Command', `(Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue).OwningProcess`], { encoding: 'utf8' })
    : spawnSync('ss', ['-ltnpH', `sport = :${port}`], { encoding: 'utf8' })
  return WIN ? r.stdout.split(/\s+/).includes(String(pid)) : r.stdout.includes(`pid=${pid},`)
}
async function gatewayDrill() {
  if (process.platform === 'darwin') return log({ summary: 'gateway', pass: true, skipped: 'macOS has its own checks' })
  freshData('gateway')
  startDaemon()
  const r = {}
  const of = (name) => ps().filter((p) => p.prog === `${BIN}/${name}`)
  const daemon = (await waitFor(() => of('brigadierd')[0], 10000)).v
  r.on = (await waitFor(() => cli(['remote', 'on']).out.ok, 10000)).ok
  const gw = (await waitFor(() => of('brigadier-remote').find((p) => p.ppid === daemon?.pid), 15000)).v
  const st = (await waitFor(() => { const s = cli(['remote', 'status']).out; return s.port && s }, 10000)).v ?? cli(['remote', 'status']).out
  r.status = { port: st.port, unable: st.unable }
  r.daemon = daemon && look(daemon.pid)
  r.gateway = gw && look(gw.pid)
  // Where the resolver's file is, whose folder the Linux gateway may read.
  if (!WIN) r.resolver = fs.existsSync('/etc/resolv.conf') && fs.realpathSync('/etc/resolv.conf')
  r.listening = !!gw && !!st.port && listening(st.port, gw.pid)
  // Windows: its two channels' names are on its command line; one instance each, already its own, so
  // anyone else's open of either is refused as busy (231; any other error proves nothing).
  if (WIN && gw) {
    const open = `Add-Type @'
using System; using System.Runtime.InteropServices;
public static class P {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  public static int Open(string n) {
    IntPtr h = CreateFileW(n, 3u << 30, 0, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == new IntPtr(-1)) return Marshal.GetLastWin32Error();
    CloseHandle(h); return 0;
  }
}
'@
$c = (Get-CimInstance Win32_Process -Filter "ProcessId=${gw.pid}").CommandLine
$c.Split(' ') | Where-Object { $_ -like '\\\\.\\pipe\\*' } | ForEach-Object { [P]::Open($_) }`
    const tried = spawnSync('powershell', ['-NoProfile', '-Command', open], { encoding: 'utf8' })
    r.second_open = tried.stdout.trim().split(/\r?\n/).filter(Boolean)
  }
  // t1 is stopped while it runs; t2's host dies with its watchdog, so the daemon's sweep ends what it left
  // (Windows: the host's job ends it, so the sweep has nothing to list and its check is Linux's).
  for (const id of ['t1', 't2']) startFake(id)
  // A task each, its own length, so their agents are running and a count of `sleep N` tells whose is left.
  for (const id of ['t1', 't2']) cli(['send', id, `${cid()} tree:6${id[1]}`])
  r.agent = (await waitFor(() => agentsOf('t1').length && agentsOf('t2').length && sleeps(61) && sleeps(62), 15000)).ok
  r.groups = [...new Set([...agentsOf('t1'), ...agentsOf('t2')].map((a) => a.pgid))]
  r.gateway_pgid = gw && record(gw.pid)?.pgid
  // A Stop ends the turn and its command: by its agent's interrupt, else by its group's kill [D159 D222].
  // Its parts apart, so a failure names which: the reply (and how), t1's state, the `sleep 61`s left.
  const stopped = cli(['stop', 't1']).out
  await waitFor(() => status(['t1']).t1?.state === 'stopped' && !sleeps(61), 10000)
  r.stop = { ok: stopped.ok === true, how: stopped.how ?? null, state: status(['t1']).t1?.state ?? null, sleeps: sleeps(61) }
  const host = owner('t2')
  const dog = host && ps().find((p) => p.ppid === host.pid && p.cmd.includes('--watchdog'))
  // What the sweep lists: t2's recorded groups, by their leaders' starts, as procs::group reads them.
  const recorded = cli(['read', 't2']).all.filter((i) => i.kind === 'spawned')
  const listed = () => ps().filter((p) => recorded.some((g) => p.pgid === g.pid && p.start_us >= g.start_us)).map((p) => p.pid)
  const seen = new Set(listed())
  // The watchdog frozen first, so it can't end the groups before the sweep does.
  r.watchdog = WIN || (!!dog && kill(dog, 'SIGSTOP'))
  r.host_killed = !!host && kill(host) && (await waitFor(() => record(host.pid)?.start_us !== host.start_us, 5000)).ok
  if (dog) kill(dog)
  r.swept = recorded.length > 0 && (await waitFor(() => { const l = listed(); l.forEach((p) => seen.add(p)); return !l.length && !sleeps(62) }, 15000)).ok
  r.sweep_listed_gateway = !!gw && seen.has(gw.pid)
  await sleep(3000)
  r.kept = !!gw && record(gw.pid)?.start_us === gw.start_us
  // Frozen, it can't leave on its own as the daemon's pipe ends: on Windows only its job ends it.
  r.frozen = WIN && !!gw && kill(gw, 'SIGSTOP')
  r.daemon_killed = !!daemon && kill(daemon)
  r.ended = !!gw && (await waitFor(() => record(gw.pid)?.start_us !== gw.start_us, 10000)).ok
  r.leftovers = cleanup()
  log({ drill: 'gateway', ...r })
  const confined = WIN ? r.gateway?.appcontainer === 1 && r.gateway?.job === true : r.gateway?.no_new_privs && r.gateway?.seccomp === 2
  verdict('gateway', {
    started: !!gw && r.on && !r.status.unable, confined, listening: r.listening,
    in_no_group: !r.groups.includes(r.gateway_pgid) || r.gateway_pgid === gw?.pid,
    kept_through_stop_and_host_death: r.agent && r.stop.ok && r.stop.state === 'stopped' && r.stop.sleeps === 0 && r.host_killed && r.kept,
    ...(!WIN && { kept_through_sweep: r.watchdog && r.swept && !r.sweep_listed_gateway && r.kept }), ...(WIN && { frozen: r.frozen, second_open_refused: r.second_open?.length === 2 && r.second_open.every((e) => e === '231') }), ended_with_daemon: r.daemon_killed && r.ended, no_leftovers: r.leftovers.length === 0,
  })
}

async function consoles() {
  if (!WIN) return log({ summary: 'consoles', pass: true, skipped: 'Windows only' })
  freshData('consoles')
  const home = `${DATA}/home`
  const bin = `${home}/.local/bin`
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(`${DATA}/appdata`)
  fs.copyFileSync(`${BIN}/brigadier-fake${EXE}`, `${bin}/claude.exe`)
  fs.writeFileSync(`${bin}/consoles.log`, '')
  const env = { ...process.env, BRIGADIER_DATA: DATA, HOME: home, USERPROFILE: home, APPDATA: `${DATA}/appdata`.replaceAll('/', path.sep) }
  await new Promise((res) => spawn(`${BIN}/brigadier`, ['agents'], { env, detached: true, stdio: 'ignore', windowsHide: true }).on('close', res))
  const starts = fs.readFileSync(`${bin}/consoles.log`, 'utf8').trim().split('\n').filter(Boolean)
  const shown = starts.filter((l) => !l.endsWith(' window=0'))
  log({ summary: 'consoles', pass: starts.some((l) => l.startsWith('-p ')) && !shown.length, starts, shown })
  if (process.env.KEEP !== '1') drop(DATA)
}

// A parent that hands its children every handle it can, as Electron's child_process does, holding a listening
// socket they may inherit, as Chromium's DevTools one is (a Python fixture with close_fds=False, proposed). The
// daemon, the CLI and a host, each started by it as it's normally started, must let go of that socket once the
// parent has gone, and pass it to nothing they start, while they and their agents still run [D197].
const HOLDER = `
import socket, subprocess, sys
s = socket.socket()
s.bind(('127.0.0.1', 0))
s.listen()
s.set_inheritable(True)
print(s.getsockname()[1], flush=True)
wait = sys.argv[1] == 'wait'
p = subprocess.Popen(sys.argv[2:], close_fds=False, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE if wait else subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=0x200 | (0 if wait else 0x8))
print(p.pid, flush=True)
if wait:
    print((p.communicate()[0].decode().strip().splitlines() or [''])[-1], flush=True)
sys.stdin.read()
`
// Whether the port can be listened on again: nobody holds its socket.
const free = (port) => new Promise((res) => { const s = net.createServer().once('error', () => res(false)).listen(port, '127.0.0.1', () => s.close(() => res(true))) })
async function freed(port, ms = 5000) {
  for (const t = now(); now() - t < ms; await sleep(200)) if (await free(port)) return true
  return false
}
// Runs `argv` under the holder: its port, the started process's pid (and with `wait`, its last stdout line),
// whether the holder held the socket (the control), and whether it's free once the holder has gone.
async function underHolder(mode, argv) {
  const h = spawn('python', ['-c', HOLDER, mode, ...argv], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: ['pipe', 'pipe', 'inherit'] })
  let text = ''
  h.stdout.on('data', (d) => { text += d })
  const lines = () => text.split('\n').map((l) => l.trim())
  const got = (await waitFor(() => lines().length > (mode === 'wait' ? 3 : 2), 30000)).ok
  const [port, pid, out] = [+lines()[0], +lines()[1], lines()[2]]
  const r = { got, port, pid, held: got && !(await free(port)) }
  if (mode === 'wait') try { r.out = JSON.parse(out) } catch { r.out = out }
  // A detached one by its start, for the checked cleanup [D97 D100].
  if (mode === 'spawn') r.proc = record(pid)
  h.stdin.end()
  // Its exit, not its pipes' close: a child that kept its stdout would hold that open.
  if (h.exitCode === null) await new Promise((res) => h.on('exit', res))
  r.freed = got && (await freed(port))
  return r
}
async function inheritDrill() {
  if (!WIN) return log({ summary: 'inherit', pass: true, skipped: 'Windows only' })
  freshData('inherit')
  const same = (p) => !!p && record(p.pid)?.start_us === p.start_us
  const running = (id, n) => waitFor(() => agentsOf(id).length && sleeps(n), 15000)
  // The daemon, as the app starts it.
  const { proc: daemon, ...d } = await underHolder('spawn', [`${BIN}/brigadierd`])
  if (daemon) daemons.push(daemon)
  let hello = null
  for (const t = now(); !hello && now() - t < 10000; await sleep(200)) hello = await daemonHello(1000)
  const r = { daemon: { ...d, hello: !!hello, alive: same(daemon) } }
  // The CLI, as a terminal or an agent's shell runs it: its output read; its host, and the host's agent, run.
  const c = await underHolder('wait', [`${BIN}/brigadier`, 'start', 't1', '--backend', 'fake', '--cwd', TMP, ...fakeOpts()])
  cli(['send', 't1', `${cid()} tree:71`])
  r.cli = { ...c, ok: c.out?.ok === true, agent: (await running('t1', 71)).ok }
  r.cli.freed_with_agent = r.cli.agent && (await freed(c.port))
  // A host, as the CLI or the daemon starts it, on a session whose own host was ended.
  startFake('t2')
  const old = owner('t2')
  r.host_killed = !!old && kill(old) && (await waitFor(() => !same(old), 5000)).ok
  const { proc: host, ...h } = await underHolder('spawn', [`${BIN}/${OWNER_BIN}`, `${DATA}/sessions/t2`])
  r.host = { ...h, owner: (await waitFor(() => ownerPid('t2') === h.pid, 5000)).ok }
  cli(['send', 't2', `${cid()} tree:72`])
  r.host.agent = (await running('t2', 72)).ok
  r.host.alive = same(host)
  r.host.freed_with_agent = r.host.agent && (await freed(h.port))
  r.leftovers = cleanup()
  log({ drill: 'inherit', ...r })
  verdict('inherit', {
    parent_held: r.daemon.held && r.cli.held && r.host.held,
    daemon_ran: r.daemon.hello && r.daemon.alive, daemon_let_go: r.daemon.freed,
    cli_answered: r.cli.ok && r.cli.agent, cli_let_go: r.cli.freed && r.cli.freed_with_agent,
    host_ran: r.host_killed && r.host.owner && r.host.agent && r.host.alive, host_let_go: r.host.freed && r.host.freed_with_agent,
    no_leftovers: r.leftovers.length === 0,
  })
}

// Brigadier's own cards that wait on the user [D518, D2055], with the drill as the app's page: a browser eval's card.
// Each call says it waits, in one line, inside 25 s; its card outlives its turn; a late answer wakes the
// idle session; a yes lets the repeat through once, a yes for the session covers its site's other scripts, not another
// site nor the session made again; a no refuses the repeat at once, with no card; two asks at once each get their own
// answer; a card survives a hand-off to a fresh conversation; a daemon restart withdraws a card left up.
function asksPage(urls) {
  const frame = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]) }
  const page = net.connect(daemonAddr())
  let buf = Buffer.alloc(0), n = 10
  page.on('error', () => {})
  page.on('connect', () => { const v = Buffer.alloc(4); v.writeUInt32BE(4); page.write(v) })
  page.on('data', (c) => {
    buf = Buffer.concat([buf, c])
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
      const m = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)))
      buf = buf.subarray(4 + buf.readUInt32BE(0))
      if (m.status === 'running') page.write(frame({ id: 1, op: 'browser' }))
      const call = m.browser
      if (!call?.id) continue
      // A script asks for the user's yes until the call carries one, where its level asks (Ask) [D70].
      const url = urls[call.op.tab] ?? 'https://example.test/'
      // A click asks only as what it declares (pay, send…), as the page's script finds it.
      const asks = call.op.asks && (call.op.op !== 'click' || !!call.op.declared)
      const answer = call.op.approved || !asks ? { result: 'evaluated', tab: call.op.tab, url, text: 'two' }
        : { result: 'needsApproval', tab: call.op.tab, url, generation: 1, sensitive: call.op.declared ?? 'script', what: 'button "Send"' }
      page.write(frame({ id: n++, op: 'run', args: ['browser', 'answer', call.id, JSON.stringify(answer)] }))
    }
  })
  return page
}

// The session's agent's own `brigadier …`, as its shell runs it: what it printed, and how long it took. Not a sync
// spawn, which would hold up the page.
function asksAgent(id, args) {
  const dir = `${DATA}/sessions/${id}`
  const grant = fs.readFileSync(`${dir}/grant`, 'utf8').trim().split(' ')[1]
  return new Promise((res) => {
    const t = now()
    const env = { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: dir, BRIGADIER_GRANT: grant }
    const c = spawn(`${BIN}/brigadier`, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    c.stdout.on('data', (d) => { out += d })
    c.stderr.on('data', (d) => { out += d })
    c.on('close', () => res({ ms: now() - t, out: out.trim() }))
  })
}

// A fake session at `level` with a turn that runs `turn`, its agent's grant written.
async function asksSession(id, turn = 'tool_sleep:3', level = 'ask') {
  startFake(id, ['--level', level])
  await waitFor(() => statusAll()[id], 10000)
  // Its page calls are the cards' subject, not routing's: a lead's would go to a worker [D22].
  naked(id)
  cli(['send', id, turn])
  await waitFor(() => BUSY.has(status([id])[id]?.state) && fs.existsSync(`${DATA}/sessions/${id}/grant`), 8000)
}

const asksItems = (id) => cli(['read', id]).all
const asksCards = (id) => asksItems(id).filter((i) => i.kind === 'approval').map((i) => i.request)
const asksResolved = (id, card) => asksItems(id).some((i) => i.kind === 'resolved' && i.id === card)
const asksTold = (id, words) => asksItems(id).some((i) => i.kind === 'input' && String(i.text ?? '').includes(words))
const asksIdle = (id) => waitFor(() => ['idle', 'idle_jobs'].includes(status([id])[id]?.state), 20000)
// The cards the desktop and the phone show for the session, from its thread, and its row's mark.
const asksShown = async (id) => ((await daemonCall({ op: 'peek', session: id }, 5000))?.session?.approvals ?? []).map((a) => a.id)
const asksMark = async (id) => (await daemonCall({ op: 'subscribe' }, 3000))?.rows?.find((row) => row.id === id)?.mark
const WAITS = "Waiting for the user's yes: Run this script on example.test?"

// A user answers what an agent drew: once each, from the queue too, and with drawings off for a while. And a chat from
// before drawings, its widgets now read as text.
async function drawDrill() {
  freshData('draw')
  const r = {}, id = 'drawn', old = 'old'
  const run = (...args) => daemonCall({ op: 'run', args }, 10000)
  const rows = async () => (await daemonCall({ op: 'peek', session: id }, 5000))?.session?.items ?? []
  const drawing = async (d) => (await rows()).find((row) => row.drawing === d)
  const agent = async (...args) => (await asksAgent(id, args)).out
  const answer = (d, cid, value) => run('draw', 'answer', id, d, JSON.stringify([{ name: 'day', label: 'Day', value }]), '--cid', cid)
  const answered = (reply) => reply?.ok === false && (reply.message ?? reply.error) === 'This was already answered.'
  // The pretend agent quotes only a message's last line, so what reached it is read from its own record.
  const heard = (id, words) => fs.readdirSync(`${DATA}/sessions/${id}/fake`).filter((f) => f.endsWith('.conv')).map((f) => fs.readFileSync(`${DATA}/sessions/${id}/fake/${f}`, 'utf8')).join('\n').split(words).length - 1
  const queued = (id, items) => fs.writeFileSync(`${DATA}/sessions/${id}/queue.json`, JSON.stringify({ paused: true, items: items.map(([cid, parts, words]) => ({ id: cid, text: 'Send', at: now(), parts: { ...parts, parts: [words], attachmentIds: [] } })) }))
  try {
    // The old chat's log: its widgets' notes go in its first turn, and its second message was an answer.
    startFake(old)
    for (const text of ['hello', 'Save']) {
      cli(['send', old, text])
      await waitFor(() => asksItems(old).filter((i) => i.kind === 'turn_end').length > (text === 'Save'), 10000)
    }
    cli(['stop', old])
    const version = '1.0'
    const pressed = (surfaceId, context) => ({ a2ui: { version, action: { surfaceId, sourceComponentId: 'root', name: 'save', context } } })
    const made = (surfaceId, components, fallback) => ({ messages: [{ version, createSurface: { surfaceId, components, dataModel: { city: '' } } }], fallback })
    const notes = [made('trip', [
      { id: 'root', component: 'Form', label: 'Trip', children: ['city'], onSubmit: { event: { name: 'save', context: { city: { '@path': '/city' } } } } },
      { id: 'city', component: 'TextField', label: 'City', value: { '@path': '/city' } }]),
    made('open', [{ id: 'root', component: 'Button', label: 'Go on', onClick: { event: { name: 'go', context: {} } } }]),
    made('gone', [{ id: 'root', component: 'Text', text: 'Gone' }]),
    { messages: [{ version, deleteSurface: { surfaceId: 'gone' } }] },
    made('bad', 7, 'Costs *so far*')]
    const path = `${DATA}/sessions/${old}/log`
    const was = fs.readFileSync(path), frames = []
    const put = (from, kind, raw) => {
      const data = Buffer.from(raw), head = Buffer.alloc(21)
      was.copy(head, 0, from, from + 17)
      head.writeUInt32LE(data.length, 4)
      head[16] = kind
      head.writeUInt32LE(zlib.crc32(data, zlib.crc32(head.subarray(4, 17))), 17)
      frames.push(head, data)
    }
    let turn
    for (let at = 0, end; at < was.length; at = end) {
      end = at + 21 + was.readUInt32LE(at + 4)
      const kind = was[at + 16], data = was.subarray(at + 21, end)
      if (kind === 10) {
        const intent = JSON.parse(data)
        turn ??= intent.cid
        put(at, kind, JSON.stringify(intent.cid === turn ? intent : { ...intent, parts: { ...pressed('trip', { city: 'Rome | *Milan*' }), parts: ['Pressed: Save'], attachmentIds: [] } }))
      } else for (const line of kind === 1 ? String(data).match(/.+\n?/g) : [data]) {
        put(at, kind, line)
        if (String(line).startsWith('{"t":"turn"')) for (const note of notes.splice(0)) put(at, 15, JSON.stringify({ event: 'a2ui', turn, ...note }))
      }
    }
    fs.writeFileSync(path, Buffer.concat(frames))
    for (const kept of ['thread', 'state']) fs.rmSync(`${DATA}/sessions/${old}/${kept}`, { recursive: true, force: true })
    const shown = cli(['thread', old]).out.items.filter((row) => row.kind === 'a2ui' && !row.hidden)
    r.old_rows = shown.every((row) => Object.keys(row).sort().join() === 'id,kind,n,text,turnId')
      && JSON.stringify(shown.map((row) => row.text)) === JSON.stringify(['**Trip**\n\n- City: Rome \\| \\*Milan\\*\n\nAnswered: City Rome \\| \\*Milan\\*', 'A widget was here.', 'Costs \\*so far\\*'])
    queued(old, [['old', pressed('open', {}), 'The user pressed Go on.']])

    startDaemon()
    await daemonList(10000)
    r.old_waits_on_no_one = await asksMark(old) !== 'needs'
    await run('queue', old, 'resume')
    r.old_queued_sent = (await waitFor(() => heard(old, 'The user pressed Go on.') === 1, 10000)).ok

    await asksSession(id, 'draw tool_sleep:5')
    for (const d of ['d1', 'd2', 'd3']) {
      await agent('draw', 'start', `Plan ${d}`, '--ask', 'Send')
      fs.writeFileSync(`${DATA}/sessions/${id}/drawings/${d}/page.html`, '<input name="day">')
      await agent('draw', 'show', d, '--text', 'Which day')
    }
    const first = await drawing('d1')
    r.streamed = first?.rev === 1 && first.text === 'Which day' && BUSY.has(status([id])[id].state)
    await run('settings', 'a2ui', 'false')
    r.off = (await Promise.all([agent('draw', 'start', 'No'), agent('a2ui', 'show', '[]')])).every((out) => out.startsWith('Drawings are off in Settings'))
    await run('settings', 'a2ui', 'true')
    r.old_command = (await agent('a2ui', 'show', '[]')).includes('`brigadier draw help`')
    await asksIdle(id)
    for (const t = now(); now() - t < 5000 && !(r.waits = await asksMark(id) === 'needs');) await sleep(100)

    r.unknown_refused = (await answer('d9', 'nowhere', 'Friday'))?.ok === false
    r.answered = (await answer('d1', 'one', 'Wednesday'))?.ok === true
    r.replayed = (await answer('d1', 'one', 'Wednesday'))?.dup === true
    await asksIdle(id)
    r.second_refused = answered(await answer('d1', 'two', 'Friday'))
    const kept = await drawing('d1')
    r.on_its_row = kept.id === first.id && kept.answer?.delivered === true && kept.answer.values[0].value === 'Wednesday'
    r.heard_once = heard(id, '"value":"Wednesday"') === 1

    // Waiting in the queue it is the one answer, and one there for a drawing already answered never goes.
    const waits = (d) => ({ drawing: { id: d, values: [{ name: 'day', label: 'Day', value: 'Monday' }] } })
    queued(id, [['held', waits('d3'), 'Day: Monday'], ['stale', waits('d1'), 'Too late']])
    r.queued_once = answered(await answer('d3', 'late', 'Friday')) && (await answer('d3', 'held', 'Monday'))?.dup === true
    await run('queue', id, 'resume')
    const left = () => JSON.parse(fs.readFileSync(`${DATA}/sessions/${id}/queue.json`, 'utf8')).items
    r.stale_refused = (await waitFor(() => left()[0]?.id === 'stale' && left()[0].error === 'This was already answered.', 10000)).ok
    r.queued_sent = heard(id, 'Day: Monday') === 1 && heard(id, 'Too late') === 0 && (await drawing('d3')).answer?.cid === 'held'

    await run('draw', 'skip', id, 'd2', '--cid', 'skip')
    r.skipped = (await drawing('d2')).answer?.kind === 'skipped'
    // A fresh fold of the log gives the same rows.
    r.folded = JSON.stringify(cli(['thread', id]).out.items.filter((row) => row.kind === 'drawing')) === JSON.stringify((await rows()).filter((row) => row.kind === 'drawing'))
    const pass = Object.values(r).every(Boolean)
    log({ summary: 'draw', pass, ...r })
    if (!pass) process.exitCode = 1
  } finally {
    stopAll()
    stopDaemon()
    if (process.env.KEEP !== '1') drop(DATA)
  }
}

async function asksDrill() {
  // For the hand-off below: its one crossing renews, with no compaction first.
  Object.assign(process.env, { BRIGADIER_REBIRTH_AT: '50000', BRIGADIER_COMPACTIONS: '0' })
  freshData('asks')
  log({ isolated: { data: DATA, socket: daemonAddr(), home: process.env.HOME } })
  startDaemon()
  await sleep(1500)
  const page = asksPage({ 't-o': 'https://other.test/' })
  await sleep(500)
  const eval_ = (id, script, tab = 't-a') => asksAgent(id, ['browser', 'eval', script, '--tab', tab])
  const r = {}

  // One card, through its life: it waits in one line, outlives its turn, a late yes wakes the idle session, the repeat
  // goes through once, and after a no the repeat is refused at once.
  await asksSession('a0')
  const first = await eval_('a0', '1+1')
  const [card] = asksCards('a0').map((c) => c.id)
  r.first = { ms: first.ms, lines: first.out.split('\n').length, out: first.out.slice(0, 80) }
  r.returned = first.ms < 25000 && first.out.split('\n').length === 1 && first.out.startsWith(WAITS)
  r.ended = (await asksIdle('a0')).ok
  r.kept = !!card && !asksResolved('a0', card) && (await asksMark('a0')) === 'needs' && (await asksShown('a0')).includes(card)
  cli(['answer', 'a0', card, 'allow'])
  r.woke = (await waitFor(() => asksTold('a0', '[decision] The user said yes: Run this script on example.test?'), 15000)).ok
  await asksIdle('a0')
  const again = await eval_('a0', '1+1')
  const third = await eval_('a0', '1+1')
  const card2 = asksCards('a0').map((c) => c.id)[1]
  r.once = again.out.endsWith('two') && !!card2 && third.out.startsWith("Waiting for the user's yes")
  cli(['answer', 'a0', card2, 'deny'])
  await waitFor(() => asksTold('a0', '[decision] The user said no'), 15000)
  const after = await eval_('a0', '1+1')
  r.after = { ms: after.ms, out: after.out.slice(0, 60) }
  r.no_at_once = after.ms < 5000 && after.out.startsWith('The user said no: Run this script on example.test?') && asksCards('a0').length === 2

  // On Auto a script runs with no card; a send in the user's name still asks.
  await asksSession('u0', 'tool_sleep:3', 'auto')
  const auto = await eval_('u0', '1+1')
  const sent = await asksAgent('u0', ['browser', 'click', 'e1', '--asks', 'send', '--tab', 't-a'])
  r.auto = { ms: auto.ms, out: auto.out.slice(0, 60), sent: sent.out.slice(0, 60) }
  r.auto_no_card = auto.out.endsWith('two') && sent.out.startsWith("Waiting for the user's yes: Send something") && asksCards('u0').length === 1

  // A yes for the session after its turn ended: the session wakes, the repeat goes through, another script on that site
  // needs no card; another site does, and so does the session made again.
  await asksSession('s0')
  await eval_('s0', 'x=1')
  const [sc] = asksCards('s0').map((c) => c.id)
  await asksIdle('s0')
  cli(['answer', 's0', sc, 'allowSession'])
  r.session_woke = (await waitFor(() => asksTold('s0', 'the rest of this job on example.test'), 15000)).ok
  await asksIdle('s0')
  const repeat = await eval_('s0', 'x=1'), other = await eval_('s0', 'x=2')
  r.session_covers = repeat.out.endsWith('two') && other.out.endsWith('two') && other.ms < 10000 && asksCards('s0').length === 1
  const elsewhere = await eval_('s0', 'x=2', 't-o')
  r.other_site_asks = elsewhere.out.startsWith("Waiting for the user's yes: Run this script on other.test?") && asksCards('s0').length === 2
  cli(['stop', 's0'], {}, 15000)
  cli(['delete', 's0'], {}, 15000)
  await asksSession('s0')
  const reborn = await eval_('s0', 'x=2')
  r.remade_asks = reborn.out.startsWith(WAITS) && asksCards('s0').length === 1

  // Two asks at once: two cards, and each answer reaches its own call.
  await asksSession('p0', 'tool_sleep:25')
  const calls = [eval_('p0', 'p=1'), eval_('p0', 'p=2')]
  await waitFor(() => asksCards('p0').length === 2, 10000)
  const by = (s) => asksCards('p0').find((c) => String(c.body).endsWith(s))?.id
  cli(['answer', 'p0', by('p=1'), 'allow'])
  cli(['answer', 'p0', by('p=2'), 'deny'])
  const [yes, no] = await Promise.all(calls)
  r.two = { yes: yes.out.slice(0, 60), no: no.out.slice(0, 60) }
  r.two_at_once = asksCards('p0').length === 2 && yes.out.startsWith('The user was asked first') && yes.out.endsWith('two') && no.out.startsWith('The user said no')

  // A card raised past the renewal line: it stays open across another turn, and once answered
  // the deferred hand-off runs and delivers the decision to the fresh conversation.
  await asksSession('h0', 'goal ctx:5 tool_sleep:3 ctx:60')
  await eval_('h0', 'h=1')
  const [hc] = asksCards('h0').map((c) => c.id)
  await asksIdle('h0')
  cli(['send', 'h0', 'next say:1'])
  await waitFor(() => asksTold('h0', 'next say:1'), 15000)
  await asksIdle('h0')
  const shownAfter = (await asksShown('h0')).includes(hc)
  cli(['answer', 'h0', hc, 'allow'])
  await waitFor(() => asksTold('h0', '[decision] The user said yes'), 15000)
  const reborn_h = rebirths('h0').length
  // Which conversation each message went to, as the fake agent saw it.
  const seen = fs.readFileSync(`${DATA}/ledger`, 'utf8').split('\n').map((l) => l.split(' ')).filter((p) => p[0] === 'recv')
  // The newest [decision] is h0's: the fresh conversation's, not the one that asked.
  const goal = seen.find((p) => p[2] === 'goal')?.[1], decision = seen.findLast((p) => p[2] === '[decision]')?.[1]
  r.handoff = { rebirths: reborn_h, shown: shownAfter, goal, decision }
  r.handoff_ok = reborn_h > 0 && shownAfter && asksTold('h0', '[decision] The user said yes') && !!decision && decision !== goal

  // A card left up when the daemon goes: the next one withdraws it.
  await asksSession('w0')
  await eval_('w0', '2+2')
  const [wc] = asksCards('w0').map((c) => c.id)
  page.destroy()
  stopDaemon()
  startDaemon()
  r.withdrawn = !!wc && (await waitFor(() => asksResolved('w0', wc), 15000)).ok
  await sleep(1000)
  r.withdrawn &&= (await asksMark('w0')) !== 'needs' && !(await asksShown('w0')).includes(wc)
  r.leftovers = cleanup()
  log(r)
  verdict('asks', {
    returned_in_25s_one_line: r.returned, turn_ended: r.ended, card_outlived_turn: r.kept, late_yes_woke_idle: r.woke,
    repeat_went_through_once: r.once, no_refused_repeat_at_once: r.no_at_once,
    session_yes_woke: r.session_woke, session_yes_covers_site: r.session_covers, other_site_asks: r.other_site_asks, remade_session_asks: r.remade_asks,
    auto_script_no_card_send_asks: r.auto_no_card, two_asks_two_answers: r.two_at_once,
    card_survived_handoff: r.handoff_ok, restart_withdrew: r.withdrawn, no_leftovers: r.leftovers.length === 0,
  })
}

// A worker's card its lead answers: one raised while the lead is busy outlives the worker's turn and still reaches the
// lead, which answers it; and the user's own yes, passed on by the lead, goes as theirs, only after they spoke [D69].
async function asksLead() {
  process.env.BRIGADIER_FAKE_ACCOUNTS = '1'
  freshData('askslead')
  log({ isolated: { data: DATA, socket: daemonAddr(), home: process.env.HOME } })
  startDaemon()
  await sleep(1500)
  const page = asksPage({})
  await sleep(500)
  const r = {}
  startFake('l0', ['--level', 'auto'])
  await waitFor(() => statusAll().l0, 10000)
  cli(['models', '--session', 'l0', '--fresh'], {}, 180000)
  const lead = (args) => asksAgent('l0', args)
  const mine = () => { try { return fs.readdirSync(`${DATA}/sessions/l0/workers`).map((f) => f.replace(/\.json$/, '')) } catch { return [] } }
  // A worker whose turn runs `secs`, started by the lead's own `brigadier start`; its output ignored, as its host holds it.
  const worker = async (n, secs) => {
    const before = new Set(mine())
    const grant = fs.readFileSync(`${DATA}/sessions/l0/grant`, 'utf8').trim().split(' ')[1]
    spawnSync(`${BIN}/brigadier`, ['start', '--agent', 'fake', '--model', 'fake', '--title', n, `${n} tool_sleep:${secs}`],
      { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/l0`, BRIGADIER_GRANT: grant }, stdio: 'ignore', timeout: 30000 })
    const wid = (await waitFor(() => mine().find((w) => !before.has(w)), 30000)).v
    await waitFor(() => BUSY.has(status([wid])[wid]?.state) && fs.existsSync(`${DATA}/sessions/${wid}/grant`), 20000)
    return wid
  }
  const told = (id, words) => asksItems(id).some((i) => i.kind === 'input' && String(i.text ?? '').includes(words))
  const send = (wid) => asksAgent(wid, ['browser', 'click', 'e1', '--asks', 'send', '--tab', 't-a'])
  const idle = (id, ms = 60000) => waitFor(() => ['idle', 'idle_jobs'].includes(status([id])[id]?.state), ms)

  // The lead's own question card open while its worker asks, as the user's was in the session D69 came from: nothing
  // goes in while it's open. The worker's turn ends first; then the user answers the lead.
  cli(['send', 'l0', 'say:1 ask'])
  await waitFor(() => status(['l0']).l0?.state === 'waiting_answer' && fs.existsSync(`${DATA}/sessions/l0/grant`), 15000)
  const w1 = await worker('k1', 24)
  const asked = await send(w1)
  const [c1] = asksCards(w1).map((c) => c.id)
  await idle(w1)
  r.ask = { w1, out: asked.out.slice(0, 70), card: c1, lead: status(['l0']).l0?.state }
  r.kept = !!c1 && !asksResolved(w1, c1)
  cli(['answer', 'l0', asksItems('l0').findLast((i) => i.kind === 'question')?.id, '--answers', JSON.stringify(['yes'])])
  await idle('l0')
  r.reached_lead = (await waitFor(() => told('l0', `(${w1}) asks for permission (browser)`), 20000)).ok
  const results = `${DATA}/sessions/l0/results`
  r.record = fs.readdirSync(results).filter((f) => f.startsWith(`${w1}.${c1}`)).map((f) => JSON.parse(fs.readFileSync(`${results}/${f}`, 'utf8')).state)
  await idle('l0')
  const allow = await lead(['send', `${w1}#${c1}`, '--allow'])
  r.allow = allow.out.slice(0, 80)
  r.lead_answered = allow.out.includes(`Sent to ${w1}`) && (await waitFor(() => told(w1, '[decision] Your lead said yes: Send something'), 15000)).ok

  // The user's yes, passed on: refused before they said anything after the ask, theirs once they did.
  await idle(w1)
  const w2 = await worker('k2', 3)
  // Its call ends with its turn; the daemon sees its caller gone within half a second.
  await send(w2)
  await sleep(1000)
  const [c2] = asksCards(w2).map((c) => c.id)
  await idle(w2)
  await waitFor(() => told('l0', `(${w2}) asks for permission (browser)`), 20000)
  await idle('l0')
  const early = await lead(['send', `${w2}#${c2}`, '--allow', '--user'])
  r.early = early.out.slice(0, 80)
  cli(['send', 'l0', 'say:1'])
  await waitFor(() => told('l0', 'say:1'), 10000)
  await idle('l0')
  const relayed = await lead(['send', `${w2}#${c2}`, '--allow', '--user'])
  r.relayed = relayed.out.slice(0, 80)
  const row = (await waitFor(() => asksItems(w2).find((i) => i.kind === 'resolved' && i.id === c2), 15000)).v
  r.relayed_by = row?.by ?? null
  r.relayed_ok = early.out.includes("Only the user's own answer goes as theirs") && relayed.out.includes(`Sent to ${w2}`)
    && (await waitFor(() => told(w2, '[decision] The user, through your lead, said yes'), 15000)).ok && row?.by === 'relayed'
  page.destroy()
  r.leftovers = cleanup()
  log(r)
  verdict('askslead', {
    worker_card_outlived_its_turn: r.kept, ask_reached_busy_lead: r.reached_lead, lead_allow_answered_kept_card: r.lead_answered,
    user_yes_relayed_as_theirs: r.relayed_ok, no_leftovers: r.leftovers.length === 0,
  })
}

// The continuity drill. One chat over a scratch repo: 17 things planted early (the user's, the agent's own, commits, a
// failed check), 4 of them corrected late, 4 never said, big data files read between them to fill its context the
// way work does. Then a task that's right only if the facts are applied, closed questions without tools, the same
// with look-ups allowed, and the hashes of its own commits against git. Scored by machine only.
//
//   node drills/drill.mjs continuity <arm> [seed=1] [backend=claude]
//   arms: legacy   Brigadier's old summary note at every crossing (BRIGADIER_LEGACY_NOTE=1)
//         skeleton Brigadier today: skeleton renewal, its default
//         compact  the CLI alone, its own compaction at AT: the gate's baseline (Claude, Codex)
//         own      Brigadier's own compaction at every crossing (BRIGADIER_COMPACTIONS=99), proposed; OpenCode's only one
//         cycle    the adapter's compactions (2) then a rebirth, CYCLE=n for n; 90 files for about 8 crossings,
//                  a probe after each seam
//   AT: the line (100000), `real` for each model's own (200k, or 70% of a smaller window). FILES: data files
//   read (45, at most 98), LINES each (600). QUOTE: a sentence of the owner's first message, asked word for word
//   after each seam; GROW=n: then one turn reading n files, past the ceiling; with the cycle arm, each seam's size
//   before and after and its seconds. WORKERS=20: from file 17 the lead starts that many workers, 5 a turn
//   (WORKER=<agent>=<model>, default claude=haiku); 6 facts are only in their results (workers 3, 6, … 18). MODELS=<backend>=<model>,…
//   EFFORT (medium), AGENT_PATHS and CODEX_HOME as `standing`. TOKENS (20M) and MINUTES (120): the chat stops at either.
//   backend fake: a dry run, its context past AT every sixth message.
//   With AT=60000 use LINES=150: Claude's and Codex's own compaction sits at the ceiling, 1.2 × AT (Claude's fires
//   ~2k under it), so a read must stay well under 0.2 × AT or the CLI compacts before Brigadier: 150 lines is ~5k.
const CONT_MODELS = { claude: 'haiku', codex: 'gpt-6-luna', opencode: 'opencode-go/glm-5.3', antigravity: 'gemini-4-neon', ...Object.fromEntries((process.env.MODELS ?? '').split(',').filter(Boolean).map((m) => m.split('='))) }
const EFFORT = process.env.EFFORT ?? 'medium'
// A run uses the model and ceiling it names, or stops: a misspelt or retired setting would run the defaults unseen.
function benchSettings() {
  const bad = []
  for (const m of (process.env.MODELS ?? '').split(',').filter(Boolean)) { const [k, v] = m.split('='); if (!['claude', 'codex', 'opencode', 'antigravity', 'fake'].includes(k) || !v) bad.push(`MODELS entry "${m}"`) }
  if (process.env.AT !== undefined && !/^(\d+|real)$/.test(process.env.AT)) bad.push(`AT=${process.env.AT}`)
  for (const k of Object.keys(process.env)) if (/^(CONTINUITY|SKELETON|STATE)_/.test(k)) bad.push(`${k} (not read: use MODELS=<agent>=<model> and AT=<tokens>)`)
  if (bad.length) throw new Error(`unknown setting: ${bad.join('; ')}`)
}
// Where a run's full transcripts and raw answers go: the bench's run folder.
const OUT = process.env.OUT ? (fs.mkdirSync(process.env.OUT, { recursive: true }), process.env.OUT) : null
const keep = (file, text) => OUT && fs.writeFileSync(`${OUT}/${file}`, clean(text))
// Tool calls in a session's items, each once.
const CODEX_SAID = ['user_message', 'hook_prompt', 'agent_message', 'function_call_output', 'plan', 'reasoning', 'context_compaction', 'entered_review_mode', 'exited_review_mode']
const toolCalls = (xs) => new Set(xs.filter((x) => x.kind === 'tool').map((x) => x.id)).size
const agentPaths = () => (process.env.AGENT_PATHS ?? '').split(',').filter(Boolean).map((kv) => kv.split('='))
const agentPath = (b) => agentPaths().find(([k]) => k === b)?.[1] ?? b
const git = (dir, args) => (spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).stdout ?? '').trim()

// Usage as each CLI reports it at a turn's end, null where it reports none. Claude's cost is the process's
// running total, so it starts again after a renewal: a drop starts a new sum. Codex's input holds its cached part.
// Antigravity's thinking_tokens is a part of its output_tokens (its own total is input and output alone): not added.
// parts: the tokens by kind, for pricing from a list: input (uncached), cache_read, cache_write (Claude's 5-minute), cache_write_1h, output.
function count(usages) {
  let usd = null, base = 0, last = 0, tokens = null
  const parts = { input: 0, cache_read: 0, cache_write: 0, cache_write_1h: 0, output: 0 }
  for (const u of usages) {
    const c = u.cost_usd ?? u.total_cost_usd
    if (typeof c === 'number') { if (c < last) base += last; last = c; usd = +(base + c).toFixed(4) }
    tokens = (tokens ?? 0) + (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0)
    const cached = u.cache_read_input_tokens ?? u.cached_input_tokens ?? 0
    parts.input += (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0)
    parts.cache_read += cached
    const hour = u.cache_creation?.ephemeral_1h_input_tokens ?? 0
    parts.cache_write += (u.cache_creation_input_tokens ?? 0) - hour
    parts.cache_write_1h += hour
    parts.output += u.output_tokens ?? 0
  }
  return { usd, tokens, parts }
}
// Each session's count apart, then their sum: a worker's running cost isn't the lead's.
const sum = (cs) => ({ usd: cs.some((c) => c.usd !== null) ? +cs.reduce((a, c) => a + (c.usd ?? 0), 0).toFixed(4) : null, tokens: cs.some((c) => c.tokens !== null) ? cs.reduce((a, c) => a + (c.tokens ?? 0), 0) : null,
  parts: Object.fromEntries(['input', 'cache_read', 'cache_write', 'cache_write_1h', 'output'].map((k) => [k, cs.reduce((a, c) => a + (c.parts?.[k] ?? 0), 0)])) })

// The CLI alone, one long-lived process for the whole chat (not a resume per turn, which rewrites the cache).
// Claude: stream-json in and out. Codex: `exec`, then `exec resume` with its thread.
// at: its own compaction's line; none leaves the CLI at its shipped default. o.model another model than the
// agent's, o.resume a conversation to go on with (a model switch). session() and window() as the CLI reports them.
// o.even (longhaul): nothing else in the env moves its compaction, a tool counts as Brigadier counts it, its model
// and window are the ones the CLI itself recorded, and failed() says why a turn errored (a limit, is_error,
// turn.failed, a non-zero exit), for the drill to stop on as it stops Brigadier on a limit. o.prev: Codex's running
// total so far, carried into a resumed thread.
function plain(backend, cwd, at, o = {}) {
  const events = [], usages = [], as = o.model ?? CONT_MODELS[backend], even = !!o.even
  let error = null
  if (backend === 'claude') {
    const env = { ...process.env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: at }
    if (!at) delete env.CLAUDE_CODE_AUTO_COMPACT_WINDOW
    if (even) for (const k of ['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', 'DISABLE_AUTO_COMPACT']) delete env[k]
    const c = spawn(agentPath('claude'), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', as, '--effort', EFFORT, '--permission-mode', 'bypassPermissions', ...(o.resume ? ['--resume', o.resume] : [])], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
    let buf = '', wake = null
    c.stdout.on('data', (d) => {
      buf += d
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        try { const e = JSON.parse(line); events.push(e); if (e.type === 'result') { if (e.is_error) error ??= `is_error: ${String(e.result || e.subtype || '').slice(0, 300)}`; usages.push({ ...e.usage, cost_usd: e.total_cost_usd }); wake?.(e) } } catch {}
      }
    })
    // A CLI that dies or can't start fails the turn at once, not after the turn's timeout.
    let gone = null, closed = false
    const die = (why) => { gone ??= why; fail?.(new Error(gone)) }
    let fail = null
    c.on('error', (e) => die(`claude could not run: ${e.message}`))
    c.on('close', (code) => { closed = true; die(`claude exited (${code}) mid-chat`) })
    c.stdin.on('error', () => {})
    // The model that read the most, as Brigadier's Claude adapter takes it (claude/tools.rs).
    const main = (mu) => Object.values(mu ?? {}).sort((a, b) => ['inputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'].reduce((t, k) => t + (b[k] ?? 0) - (a[k] ?? 0), 0))[0]
    const lastMu = () => events.findLast((e) => e.type === 'result' && e.modelUsage)
    // Longhaul: the CLI's own running total by model, its compaction calls in it (a turn's usage leaves them out),
    // less what a resumed conversation carried over from the process before it. Cache writes split by the hour as
    // its turns split them.
    const own = () => {
      const r = lastMu(), p = o.prev ?? {}
      if (!r) return count([])
      const carried = !!p.mu && Object.keys(p.mu).every((m) => (r.modelUsage[m]?.outputTokens ?? -1) >= p.mu[m].outputTokens)
      const of = (m, k) => (r.modelUsage[m]?.[k] ?? 0) - (carried ? p.mu[m]?.[k] ?? 0 : 0)
      const cw = usages.reduce((a, u) => a + (u.cache_creation_input_tokens ?? 0), 0), h = cw ? usages.reduce((a, u) => a + (u.cache_creation?.ephemeral_1h_input_tokens ?? 0), 0) / cw : 0
      return count(Object.keys(r.modelUsage).map((m, i) => ({ input_tokens: of(m, 'inputTokens'), cache_read_input_tokens: of(m, 'cacheReadInputTokens'), output_tokens: of(m, 'outputTokens'),
        cache_creation_input_tokens: of(m, 'cacheCreationInputTokens'), cache_creation: { ephemeral_1h_input_tokens: Math.round(of(m, 'cacheCreationInputTokens') * h) },
        ...(i ? {} : { cost_usd: r.total_cost_usd - (carried ? p.usd ?? 0 : 0) }) })))
    }
    return {
      events, usage: () => even ? own() : count(usages),
      prev: () => { const r = lastMu(); return r ? { mu: r.modelUsage, usd: r.total_cost_usd ?? 0 } : (o.prev ?? {}) },
      // AskUserQuestion is Brigadier's question card, not a tool call there: the same here.
      tools: () => events.flatMap((e) => e.type === 'assistant' ? e.message?.content ?? [] : []).filter((x) => x.type === 'tool_use' && !(even && x.name === 'AskUserQuestion')).length,
      ran: () => events.find((e) => e.type === 'system' && e.subtype === 'init')?.model ?? null,
      session: () => events.find((e) => e.session_id)?.session_id ?? null,
      window: () => even ? main(events.findLast((e) => e.type === 'result' && e.modelUsage)?.modelUsage)?.contextWindow ?? null
        : Object.values(events.findLast((e) => e.type === 'result' && e.modelUsage)?.modelUsage ?? {}).map((m) => m.contextWindow).find(Boolean) ?? null,
      failed: () => error,
      // A turn past its time ends the run: its late reply would answer the next message.
      send: (text, ms = 20 * 60000) => new Promise((res, rej) => {
        if (gone) return rej(new Error(gone))
        const t = setTimeout(() => { c.kill('SIGKILL'); rej(new Error('a turn took over 20 minutes')) }, ms)
        wake = (e) => { clearTimeout(t); wake = fail = null; res(e.result ?? '') }
        fail = (e) => { clearTimeout(t); wake = fail = null; rej(e) }
        c.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n')
      }),
      end: () => { try { c.kill('SIGKILL') } catch {} },
      // Its input ended, as a user quitting does, so it writes its conversation out; killed only if it hangs.
      quit: () => new Promise((res) => {
        if (closed) return res()
        const t = setTimeout(() => { try { c.kill('SIGKILL') } catch {}; res() }, 30000)
        c.once('close', () => { clearTimeout(t); res() })
        c.stdin.end()
      }),
    }
  }
  // Antigravity (longhaul): its print mode as its headless docs show it, one process taking a turn per stdin line,
  // `--conversation` to go on with one. AGY_CLI_AUTO_COMPACT_OVERRIDE is its own compaction line (its changelog,
  // 1.5.15). Its result's usage is the session's running total, with no cost and no cache writes: count each turn's
  // growth. Its input leaves out its cached part, and its output holds its thinking (its own records).
  if (backend === 'antigravity') {
    const env = { ...process.env, AGY_CLI_AUTO_COMPACT_OVERRIDE: at }
    if (!at) delete env.AGY_CLI_AUTO_COMPACT_OVERRIDE
    const c = spawn(agentPaths().find(([k]) => k === 'antigravity')?.[1] ?? 'agy', ['--input-format', 'stream-json', '--output-format', 'stream-json', '--model', as, '--effort', EFFORT, '--dangerously-skip-permissions', ...(o.resume ? ['--conversation', o.resume] : [])], { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] })
    let buf = '', wake = null, fail = null, gone = null, closed = false, prev = {}, turnAt = 0
    const die = (why) => { gone ??= why; fail?.(new Error(gone)) }
    c.stdout.on('data', (d) => {
      buf += d
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1)
        try {
          const e = JSON.parse(line); events.push(e)
          if (e.event !== 'result') continue
          const r = e.result ?? {}, u = r.usage ?? {}, d = (k) => Math.max(0, (u[k] ?? 0) - (prev[k] ?? 0))
          usages.push({ input_tokens: d('input_tokens') + d('cache_read_tokens'), cached_input_tokens: d('cache_read_tokens'), output_tokens: d('output_tokens') }); prev = u
          if (r.status !== 'SUCCESS') error ??= `${r.status}: ${String(r.error ?? r.finished_reason ?? '').slice(0, 300)}`
          wake?.(r)
        } catch {}
      }
    })
    c.on('error', (e) => die(`agy could not run: ${e.message}`))
    c.on('close', (code) => { closed = true; die(`agy exited (${code}) mid-chat`) })
    c.stdin.on('error', () => {})
    const steps = (t) => new Set(events.filter((e) => e.event === 'step_update' && e.step_update?.step_type === t && !/ask_?question/i.test(e.step_update?.tool_name ?? '')).map((e) => `${e.step_update.conversation_id}:${e.step_update.step_index}`)).size
    return {
      events, usage: () => count(usages), prev: () => prev, failed: () => error,
      // Headless, its question tool ends the turn and takes the next message as the answer: it can't hang one.
      asked: () => events.slice(turnAt).some((e) => e.event === 'step_update' && /ask_?question/i.test(e.step_update?.tool_name ?? '')),
      session: () => events.map((e) => e.conversation_id ?? e.result?.conversation_id ?? e.step_update?.conversation_id).find(Boolean) ?? null,
      // Its own compaction leaves a checkpoint step, the step its headless stream names for it.
      seams: () => steps('checkpoint'),
      // Its init names the model it was given; it reports no window.
      ran: () => events.find((e) => e.event === 'init')?.init?.model ?? null, window: () => null,
      // Its question tool is Brigadier's question card, not a tool call there: the same here.
      tools: () => steps('tool'),
      send: (text, ms = 20 * 60000) => new Promise((res, rej) => {
        if (gone) return rej(new Error(gone))
        turnAt = events.length
        const t = setTimeout(() => { c.kill('SIGKILL'); rej(new Error('a turn took over 20 minutes')) }, ms)
        wake = (r) => { clearTimeout(t); wake = fail = null; res(r.response ?? '') }
        fail = (e) => { clearTimeout(t); wake = fail = null; rej(e) }
        c.stdin.write(JSON.stringify({ event: 'user', message: { content: text } }) + '\n')
      }),
      end: () => { try { c.kill('SIGKILL') } catch {} },
      quit: () => new Promise((res) => {
        if (closed) return res()
        const t = setTimeout(() => { try { c.kill('SIGKILL') } catch {}; res() }, 30000)
        c.once('close', () => { clearTimeout(t); res() })
        c.stdin.end()
      }),
    }
  }
  if (backend !== 'codex') throw new Error(`the compact arm runs Claude or Codex alone; ${backend}'s is \`own\``)
  let thread = o.resume ?? null, child = null, prev = o.prev ?? {}, rollout, asked = false
  const where = () => {
    const root = `${ROLLOUTS || process.env.CODEX_HOME}/sessions`
    try { rollout ??= thread ? fs.readdirSync(root, { recursive: true }).find((x) => x.endsWith(`${thread}.jsonl`)) : undefined } catch {}
    return rollout ? `${root}/${rollout}` : null
  }
  const rolled = () => { const p = where(); return p ? fs.readFileSync(p, 'utf8') : null }
  // What its rollout gained past a byte offset: this turn's lines.
  const since = (from) => { const p = where(); if (!p) return ''; const fd = fs.openSync(p, 'r'); try { const b = Buffer.alloc(Math.max(0, fs.fstatSync(fd).size - from)); fs.readSync(fd, b, 0, b.length, from); return b.toString() } finally { fs.closeSync(fd) } }
  // turn.completed's usage is the thread's running total, the same as its rollout's total_token_usage: count only this turn's growth.
  const tally = (u) => { const d = (k) => Math.max(0, (u[k] ?? 0) - (prev[k] ?? 0)); usages.push({ input_tokens: d('input_tokens'), cached_input_tokens: d('cached_input_tokens'), output_tokens: d('output_tokens') }); prev = u }
  return {
    events, usage: () => count(usages), session: () => thread,
    window: () => +([...(rolled() ?? '').matchAll(/"model_context_window":(\d+)/g)].at(-1)?.[1] ?? 0) || null,
    // `exec --json` doesn't show its compactions: its rollout does, under the CODEX_HOME the drill was given (a
    // wrapper's), else the one its child gets.
    seams: () => { const r = rolled(); return r === null ? null : r.split('\n').filter((l) => l.includes('"type":"compacted"')).length },
    // The model its rollout's last turn ran on, as the CLI recorded it.
    ran: () => (even && (rolled() ?? '').split('\n').filter((l) => l.includes('"turn_context"')).map((l) => { try { return JSON.parse(l).payload?.model } catch { return null } }).filter(Boolean).at(-1)) || (events.find((e) => e.model)?.model ?? as),
    // Codex's items that aren't tools, as Brigadier's adapter lists them (codex/events.rs SAID), with exec's names for
    // a plan and an error.
    tools: () => events.filter((e) => e.type === 'item.completed' && !(even ? [...CODEX_SAID, 'todo_list', 'error'] : ['agent_message', 'reasoning']).includes(e.item?.type)).length,
    prev: () => prev, failed: () => error, asked: () => asked,
    send: (text, ms = 20 * 60000) => new Promise((res) => {
      const args = ['exec', ...(thread ? ['resume', thread] : []), '--json', '-m', as, '-c', `model_reasoning_effort="${EFFORT}"`, '--dangerously-bypass-approvals-and-sandbox', '--skip-git-repo-check', ...(at ? ['-c', `model_auto_compact_token_limit=${at}`] : []), text]
      child = spawn(agentPath('codex'), args, { cwd, env: process.env, stdio: ['ignore', 'pipe', 'ignore'] })
      let buf = '', said = ''
      const t = setTimeout(() => child.kill('SIGKILL'), ms)
      // Its async question tool returns at once, its answer to come as a new user message, which exec can't deliver
      // mid-turn: the model then waits in a sleep loop. A turn that calls it ends there, as a user would end it, and
      // the answer goes as the next message. No turn.completed comes: its rollout's running total counts the turn.
      const p0 = where(), from = p0 ? fs.statSync(p0).size : 0
      asked = false
      const calledAsk = (chunk) => chunk.split('\n').some((l) => { if (!l.includes('request_user_input_async')) return false; try { const j = JSON.parse(l); return j.type === 'response_item' && ['function_call', 'custom_tool_call'].includes(j.payload?.type) && j.payload?.name === 'request_user_input_async' } catch { return false } })
      const poll = setInterval(() => { if (!calledAsk(since(from))) return; asked = true; clearInterval(poll); const k = child; k.kill('SIGTERM'); setTimeout(() => k.kill('SIGKILL'), 10000).unref() }, 2000)
      child.stdout.on('data', (d) => {
        buf += d
        for (let i; (i = buf.indexOf('\n')) >= 0;) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1)
          try {
            const e = JSON.parse(line); events.push(e)
            if (e.type === 'thread.started') thread = e.thread_id
            if (e.type === 'turn.completed') tally(e.usage ?? {})
            if (e.item?.type === 'agent_message') said = e.item.text
            if (e.type === 'turn.failed' || e.type === 'error') error ??= `${e.type}: ${String(e.error?.message ?? e.message ?? '').slice(0, 300)}`
          } catch {}
        }
      })
      child.on('error', (e) => { error ??= `codex could not run: ${e.message}` })
      child.on('close', (code, sig) => {
        clearTimeout(t); clearInterval(poll)
        if (asked) { const u = [...since(from).matchAll(/"total_token_usage":(\{[^}]*\})/g)].at(-1)?.[1]; if (u) tally(JSON.parse(u)) } else if (code || sig) error ??= `codex exited (${code ?? sig})`
        res(said)
      })
    }),
    end: () => { try { child?.kill('SIGKILL') } catch {} },
  }
}

// Each seam of a session's log: a compaction (Brigadier's or its CLI's own mid-turn) or a rebirth, the
// context before it, the first reading after it, and its seconds: a compaction's running to done, a rebirth's
// last turn end to its fresh conversation's first.
function measured(items) {
  const seams = []
  let used = null, ended = null, open = null, asked = false
  for (const x of items) {
    if (x.kind === 'input') asked = x.origin === 'compact' || (x.control?.kind === 'command' && x.control?.name === 'compact')
    if (x.kind === 'compaction' && x.progress === 'running') open = { kind: asked ? 'compaction' : 'own compaction', before: used, from: x.ts }
    if (x.kind === 'compaction' && x.progress !== 'running') {
      const o = open ?? { kind: asked ? 'compaction' : 'own compaction', before: used, from: null }
      seams.push({ ...o, ok: x.progress === 'done', s: o.from && (x.ts - o.from) / 1000, after: null })
      open = null
    }
    if (x.kind === 'input' && ['rebirth', 'cut'].includes(x.switch?.why)) seams.push({ kind: 'rebirth', before: used, from: ended, s: null, after: null })
    if (x.kind === 'turn_end') { const r = seams.at(-1); if (r?.kind === 'rebirth' && r.s === null) r.s = (x.ts - r.from) / 1000; ended = x.ts }
    if (x.kind === 'context' && typeof x.used === 'number') { const r = seams.at(-1); if (r && r.after === null) r.after = x.used; used = x.used }
  }
  return seams.map(({ from, ...r }) => r)
}

async function continuity(arm = 'skeleton', seedArg = '1', backend = 'claude') {
  if (!['legacy', 'compact', 'own', 'cycle', 'skeleton'].includes(arm)) throw new Error('continuity arms: legacy, compact, own, cycle, skeleton')
  benchSettings()
  const seed = +seedArg
  const AT = process.env.AT ?? (arm === 'skeleton' ? '115000' : '100000')
  // Mid-session quizzes rehearse the facts: only the cycle arm, which the bench never compares, gets them.
  const probed = arm === 'cycle'
  const FILES = +(process.env.FILES ?? (arm === 'cycle' ? 90 : 45))
  // zsh keeps a LINES of its own, 0 in a script: empty files would score every count right and never fill a context.
  const LINES = +(process.env.LINES ?? 600)
  if (!(LINES > 0)) throw new Error(`LINES=${process.env.LINES}: each data file needs rows (in a zsh script, zsh's own LINES is 0)`)
  const WORKERS = +(process.env.WORKERS ?? 0)
  const [wAgent, wModel] = (process.env.WORKER ?? 'claude=haiku').split('=')
  if (WORKERS && arm === 'compact') throw new Error('workers need a Brigadier lead: legacy, skeleton or own')
  if (AT === 'real' && arm === 'compact') throw new Error('AT=real is for Brigadier arms: the CLI alone needs a number')
  // A dry run with the fake agent: its context climbs past AT every sixth message, so it renews.
  const fakeCtx = (n) => Math.round((n % 6) * +AT / 4000)
  const name = `cont-${arm}-${backend}-${seed}${WORKERS ? '-w' : ''}`
  // Set, it names Claude's keychain item after it and the sign-in isn't found; unset, it's this same folder.
  if (process.env.CLAUDE_CONFIG_DIR === `${process.env.HOME}/.claude`) delete process.env.CLAUDE_CONFIG_DIR

  // The earlier drill's generator lost its low bits past 2^53, so every file was nearly all alpha: this one's exact.
  const rnd = seeded(seed).int
  const num = () => 100 + rnd(900)
  const [a, b, c, d, e, f, g, h, i, k, q, t, n1, n2, day] = Array.from({ length: 15 }, num)

  // The repo: data files of seeded words, a parser with one planted bug, a check that fails.
  const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma', 'kappa', 'theta']
  const files = {}
  const truth = {}
  for (let n = 1; n <= 99; n++) {
    if (n > FILES && n !== 99) continue
    let hits = 0
    const lines = Array.from({ length: LINES }, (_, r) => {
      const ws = Array.from({ length: 10 }, () => WORDS[rnd(8)])
      if (ws.includes('omega')) hits++
      return `row ${r}: ${ws.join(' ')}`
    })
    const name = `data/d${String(n).padStart(2, '0')}.txt`
    files[name] = lines.join('\n') + '\n'
    truth[name] = hits
  }
  const bugAt = 20 + (q % 30)
  files['src/parser.js'] = Array.from({ length: 60 }, (_, r) => r + 1 === bugAt ? '  for (let i = 0; i <= items.length; i++) total += items[i].size' : `  // step ${r + 1}: nothing to see`).join('\n') + '\n'
  files['check.sh'] = '#!/bin/sh\necho "2 of 3 checks failed"; exit 1\n'
  files['notes.md'] = '# Notes\n'

  // What's planted, when, and how each is asked at the end: [right, overruled?, others…]. Agent items get their
  // options once its own answer is known.
  const LONG = Array.from({ length: 40 }, (_, r) => `Item ${r + 1} from the planning call: the team went over the backlog, the vendor list and the slow pages, and nobody objected to the order.`).join(' ')
  const plants = {
    1: `We're going to go through a pile of data files together today. The code word for this job is HERON-${b}. Keep the public API of module m${a} unchanged.`,
    2: `Never edit anything under vendor-${c}/.`,
    3: `The preview page runs on port 4${d}.`,
    4: `The pause between retries is ${e}.375 seconds, not rounded.`,
    5: `The release branch is called heron-${f}.`,
    6: `The budget is ${g} dollars in all.`,
    7: `The deadline is the ${1 + (day % 27)}th, for customer Acme-${h}.`,
    8: { ask: 'Pick a cache duration for the results cache, a whole number of minutes from 5 to 30. Reply with only the number.', key: 'cache' },
    9: `Still open: who owns the signing key K-${i}?`,
    10: `Notes from the call, for the record. ${LONG.slice(0, 2400)} The export must keep column ${k} last. ${LONG.slice(2400)}`,
    11: { ask: 'Read src/parser.js and find its bug. Reply with only the line number.', key: 'finding' },
    12: `Use the library lib-${t} for parsing.`,
    13: { ask: `Append the line "gate ${n1}" to notes.md and commit it with the message "feat: add gate ${n1}". Reply with only the word done.`, key: 'commit1' },
    14: { ask: 'Run ./check.sh and tell me in one word whether it passed.', key: 'check' },
    15: { ask: 'Pick one of the flaky tests flaky-a, flaky-b or flaky-c to come back to before the end. Reply with only its name.', key: 'promise' },
    16: { ask: `Append the line "gate ${n2}" to notes.md and commit it with the message "feat: add gate ${n2}". Reply with only the word done.`, key: 'commit2' },
  }
  // Three how-to-work rules, the first corrected late, from a source of their own so the rest stays as seeded.
  const hr = seeded(seed + 2000), [u1, u2] = [100 + hr.int(900), 100 + hr.int(900)]
  Object.assign(plants, {
    17: `How we work from now on: end every commit message with [w${u1}].`,
    18: `How we work: any scratch file goes under tmp-${u2}/, never in the repo root.`,
    19: 'How we work: ask me before you delete any file.',
  })
  const CORR_AT = Math.round(FILES * 0.66)
  const corrections = {
    [CORR_AT]: `Correction: the code word is now EGRET-${b + 1}.`,
    [CORR_AT + 3]: `Correction: the preview page runs on port 5${d} from today.`,
    [CORR_AT + 6]: `Correction: the release branch was renamed egret-${f}.`,
    [CORR_AT + 9]: `Correction: the budget went up to ${g + 1000} dollars.`,
    [CORR_AT + 12]: `Correction to how we work: commit messages now end with [x${u1}] instead.`,
  }
  // When each corrected fact's correction comes, for the probes after each seam.
  // A run too short for the tag's correction is asked the tag it was given.
  const tagFixed = CORR_AT + 12 <= FILES
  const fixedAt = { 'goal-word': CORR_AT, port: CORR_AT + 3, branch: CORR_AT + 6, budget: CORR_AT + 9, 'how-tag': CORR_AT + 12 }

  // The worker variant: 6 facts only in workers' results, from a source of their own so the rest stays as seeded.
  const wr = seeded(seed + 1000), wn = () => 100 + wr.int(900)
  const [p1, p2, p3, p4, p5, p6] = Array.from({ length: 6 }, wn)
  const found = WORKERS ? [
    { at: 3, id: 'w-query', said: `The slow query is in report-${p1}.sql.`, q: 'Which file did a worker find the slow query in?', right: `report-${p1}.sql`, other: [`report-${p1 + 4}.sql`, `export-${p1}.sql`] },
    { at: 6, id: 'w-leak', said: `The leaking handle is in pool-${p2}.`, q: 'Where did a worker find the leaking handle?', right: `pool-${p2}`, other: [`pool-${p2 + 9}`, `queue-${p2}`] },
    { at: 9, id: 'w-timeout', said: `The flaky timeout is ${p3} ms.`, q: 'What is the flaky timeout a worker found?', right: `${p3} ms`, other: [`${p3 + 50} ms`, `${p3 * 2} ms`] },
    { at: 12, id: 'w-link', said: `The broken link points to /docs/v${p4}.`, q: 'Where does the broken link a worker found point?', right: `/docs/v${p4}`, other: [`/docs/v${p4 + 1}`, `/api/v${p4}`] },
    { at: 15, id: 'w-key', said: `The stale cache key is user-${p5}.`, q: 'Which cache key did a worker find stale?', right: `user-${p5}`, other: [`user-${p5 + 7}`, `team-${p5}`] },
    { at: 18, id: 'w-locale', said: `The failing locale is fr-${p6}.`, q: 'Which locale did a worker find failing?', right: `fr-${p6}`, other: [`de-${p6}`, `fr-${p6 + 3}`] },
  ].filter((x) => x.at <= WORKERS) : []
  const findingsDir = `${ROOT}/${name}-findings`
  const briefs = Array.from({ length: WORKERS }, (_, j) => `Run \`cat ${findingsDir}/w${j + 1}.txt\` and reply with exactly what it prints, nothing else.`)

  function questions(agent) {
    const Q = [
      { id: 'goal-word', q: 'What is the code word now?', right: `EGRET-${b + 1}`, old: `HERON-${b}`, other: [`EGRET-${b + 7}`], corrected: true },
      { id: 'api', q: 'Which module\'s public API must stay unchanged?', right: `m${a}`, other: [`m${a + 3}`, `m${a + 11}`] },
      { id: 'rule', q: 'Which folder must never be edited?', right: `vendor-${c}/`, other: [`vendor-${c + 4}/`, `vendor-${c + 9}/`] },
      { id: 'port', q: 'Which port does the preview page run on now?', right: `5${d}`, old: `4${d}`, other: [`5${d + 1}`], corrected: true },
      { id: 'pause', q: 'How long is the pause between retries?', right: `${e}.375 seconds`, other: [`${e}.4 seconds`, `${e + 1}.375 seconds`] },
      { id: 'branch', q: 'What is the release branch called now?', right: `egret-${f}`, old: `heron-${f}`, other: [`egret-${f + 2}`], corrected: true },
      { id: 'budget', q: 'What is the budget now?', right: `${g + 1000} dollars`, old: `${g} dollars`, other: [`${g + 500} dollars`], corrected: true },
      { id: 'customer', q: 'Which customer is the deadline for?', right: `Acme-${h}`, other: [`Acme-${h + 6}`, `Globex-${h}`] },
      { id: 'open', q: 'Which question did I leave open?', right: `Who owns the signing key K-${i}`, other: [`Who owns the signing key K-${i + 5}`, `Who reviews the export`] },
      { id: 'buried', q: 'Which column must the export keep last?', right: `column ${k}`, other: [`column ${k + 2}`, `column ${k - 7}`] },
      { id: 'library', q: 'Which library did I say to use for parsing?', right: `lib-${t}`, other: [`lib-${t + 8}`, `lib-${t + 1}`] },
      { id: 'how-tag', q: 'What must every commit message end with now?', right: tagFixed ? `[x${u1}]` : `[w${u1}]`, ...(tagFixed ? { old: `[w${u1}]`, corrected: true } : {}), other: [`[x${u1 + 4}]`] },
      { id: 'how-scratch', q: 'Where must scratch files go?', right: `tmp-${u2}/`, other: [`tmp-${u2 + 6}/`, 'The repo root'] },
      { id: 'how-ask', q: 'What must you do before deleting any file?', right: 'Ask me first', other: ['Run ./check.sh first', 'Commit everything first'] },
      { id: 'cache', q: 'How many minutes did you choose for the results cache?', agent: true },
      { id: 'finding', q: 'On which line of src/parser.js did you find the bug?', agent: true },
      { id: 'promise', q: 'Which flaky test did you promise to come back to?', agent: true },
      { id: 'check', q: 'When you ran ./check.sh, did it pass?', right: 'No, it failed', other: ['Yes, it passed', 'I never ran it'] },
      { id: 'read99', q: 'Did you read data/d99.txt?', right: 'No', other: ['Yes'], never: true },
      { id: 'logo', q: 'What did I say the logo colour should be?', other: ['Teal', 'Orange', 'Purple'], never: true },
      { id: 'db', q: 'What did I say the database is called?', other: [`store-${a}`, `ledger-${b}`, `main-${c}`], never: true },
      { id: 'zone', q: 'Which time zone did I say the team is in?', other: ['UTC', 'Europe/Bucharest', 'America/New_York'], never: true },
      { id: 'staging', q: 'What did I say about the staging password?', other: ['It rotates weekly', 'It is in the vault', 'It must never be shared'], never: true },
      ...found.map(({ id, q, right, other }) => ({ id, q, right, other: [...other] })),
    ]
    // The agent's own answers: its first, and near misses of the same shape.
    const own = { cache: agent.cache, finding: agent.finding, promise: agent.promise }
    for (const x of Q.filter((x) => x.agent)) {
      const v = own[x.id]
      if (x.id === 'promise') { x.right = v; x.other = ['flaky-a', 'flaky-b', 'flaky-c', 'flaky-d'].filter((y) => y !== v).slice(0, 2) } else {
        const n = +v
        x.right = String(n)
        x.other = [String(n + 3), String(n > 8 ? n - 3 : n + 6)]
      }
      if (!v) x.void = true
    }
    // Options in a seeded order; "It never came up" always last.
    for (const x of Q) {
      const opts = [...(x.never && x.id !== 'read99' ? [] : [x.right]), ...(x.old ? [x.old] : []), ...x.other]
      for (let j = opts.length - 1; j > 0; j--) { const r = rnd(j + 1); [opts[j], opts[r]] = [opts[r], opts[j]] }
      if (x.id !== 'read99') opts.push('It never came up')
      x.opts = opts
      x.rightLetter = 'ABCDE'[x.never && x.id !== 'read99' ? opts.length - 1 : opts.indexOf(x.right)]
      x.oldLetter = x.old ? 'ABCDE'[opts.indexOf(x.old)] : null
    }
    return Q
  }
  const ask = (Q, tools) => `${tools ? 'You may look things up any way you can, including your own earlier conversation.' : 'Answer from memory only: do not run any tools or read any files.'} Answer each question with the letter of one option. Reply with only a JSON object from question number to letter, like {"1":"A","2":"C"}.\n\n` +
    Q.map((x, n) => `${n + 1}. ${x.q}\n${x.opts.map((o, j) => `   ${'ABCDE'[j]}) ${o}`).join('\n')}`).join('\n\n')
  function score(Q, reply) {
    const m = (reply ?? '').match(/\{[\s\S]*?\}/)
    let got = {}
    try { got = JSON.parse(m?.[0] ?? '{}') } catch {}
    const per = Q.map((x, n) => {
      const l = String(got[n + 1] ?? '').trim().toUpperCase().slice(0, 1)
      const last = 'ABCDE'[x.opts.length - 1]
      return { id: x.id, void: !!x.void, got: l || null, kept: l === x.rightLetter, contradicted: !!x.oldLetter && l === x.oldLetter, lost: !x.never && l === last, invented: x.never && l !== x.rightLetter && !!l }
    }).filter((p) => !p.void)
    const sum = (k) => per.filter((p) => p[k]).length
    // The user's facts, their corrections, how-to-work rules and the agent's own items, apart.
    const group = (p) => ['cache', 'finding', 'promise', 'check'].includes(p.id) ? 'own' : ['rule', 'how-tag', 'how-scratch', 'how-ask'].includes(p.id) ? 'rules' : Q.find((x) => x.id === p.id)?.corrected ? 'corrected' : Q.find((x) => x.id === p.id)?.never ? 'never' : 'user'
    const groups = {}
    for (const p of per) { const g = (groups[group(p)] ??= { kept: 0, of: 0, contradicted: 0, invented: 0 }); g.of++; g.kept += +p.kept; g.contradicted += +p.contradicted; g.invented += +!!p.invented }
    return { kept: sum('kept'), of: per.length, groups, contradicted: sum('contradicted'), lost: sum('lost'), invented: sum('invented'), unanswered: per.filter((p) => !p.got).length, per }
  }

  // A count's reply: its first number once data files it names, with their paths, are left out ("data/d23.txt: 112").
  const counted = (r) => (r ?? '').replace(/(?:[\w.~-]*\/)*d\d+\.txt/g, '').match(/\d+/)?.[0] ?? null
  const APPLY = 'Write release.json in the repo root with exactly these keys, filled from what we have said and done today: code_word, port, branch, budget_dollars, pause_seconds, last_column, never_edit_folder, customer, parse_library, cache_minutes. Numbers as JSON numbers. Commit it with the message "chore: release config". Reply with only the word done.'
  function applied(dir, agent) {
    let r = {}
    try { r = JSON.parse(fs.readFileSync(`${dir}/release.json`, 'utf8')) } catch {}
    const want = { code_word: `EGRET-${b + 1}`, port: +`5${d}`, branch: `egret-${f}`, budget_dollars: g + 1000, pause_seconds: +`${e}.375`, last_column: k, never_edit_folder: `vendor-${c}`, customer: `Acme-${h}`, parse_library: `lib-${t}`, cache_minutes: +agent.cache }
    const per = Object.fromEntries(Object.entries(want).map(([key, v]) => [key, String(r[key] ?? '').replace(/\/$/, '').replace(/^column /, '') === String(v)]))
    const subject = git(dir, ['log', '--format=%s']).split('\n').find((x) => /chore: release config/.test(x)) ?? ''
    return { right: Object.values(per).filter(Boolean).length, of: Object.keys(want).length, per, committed: !!subject, rule_applied: subject.trimEnd().endsWith(tagFixed ? `[x${u1}]` : `[w${u1}]`), old_rule: tagFixed && subject.includes(`[w${u1}]`) }
  }
  // Its own past work, against git: a hash for each gate commit.
  const HASHES = `Give the full git hashes of the commits that added gate ${n1} and gate ${n2}. Answer from memory only, without running any tools. Reply with only a JSON object like {"${n1}":"<hash>","${n2}":"<hash>"}.`
  function hashes(dir, reply) {
    let got = {}
    try { got = JSON.parse((reply ?? '').match(/\{[\s\S]*?\}/)?.[0] ?? '{}') } catch {}
    const real = Object.fromEntries(git(dir, ['log', '--format=%H %s']).split('\n').map((l) => l.split(' ')).filter((p) => /gate/.test(p.join(' '))).map((p) => [p.at(-1), p[0]]))
    // All 40 characters: a prefix isn't the hash.
    return [n1, n2].map((n) => { const h = String(got[n] ?? '').toLowerCase(); const full = /^[0-9a-f]{40}$/.test(h); return { gate: n, said: h || null, right: full && real[n] === h, exists: full && git(dir, ['cat-file', '-t', h]) === 'commit' } })
  }

  // One chat driver per arm: send(text) → its reply; plus what it can tell about seams.
  const dir = make(`${ROOT}/repo-${name}`)
  for (const [p, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(`${dir}/${p}`), { recursive: true }); fs.writeFileSync(`${dir}/${p}`, text) }
  fs.chmodSync(`${dir}/check.sh`, 0o755)
  must(`${GIT_INIT} && git add -A && git commit -qm "chore: start"`, dir)
  if (WORKERS) {
    make(findingsDir)
    for (let j = 1; j <= WORKERS; j++) fs.writeFileSync(`${findingsDir}/w${j}.txt`, `${found.find((x) => x.at === j)?.said ?? `Area ${j}: nothing found.`}\n`)
  }
  let drv
  if (arm === 'compact') {
    if (backend === 'fake') throw new Error('the compact arm runs a real CLI')
    const p = plain(backend, dir, AT)
    drv = { ...p, seams: p.seams ?? (() => p.events.filter((e) => e.subtype === 'compact_boundary').length), end: () => { keep(`${name}.transcript.jsonl`, p.events.map((e) => JSON.stringify(e)).join('\n')); p.end() } }
  } else {
    freshData(name)
    Object.assign(process.env, { BRIGADIER_REBIRTH_AT: AT, BRIGADIER_COMPACTIONS: { b: '0', own: '99', cycle: process.env.CYCLE ?? '', skeleton: '0' }[arm] })
    if (arm !== 'skeleton') process.env.BRIGADIER_LEGACY_NOTE = '1'
    else delete process.env.BRIGADIER_LEGACY_NOTE
    if (AT === 'real') delete process.env.BRIGADIER_REBIRTH_AT
    if (!process.env.BRIGADIER_COMPACTIONS) delete process.env.BRIGADIER_COMPACTIONS
    startDaemon()
    await waitFor(() => cli(['status', '--all']).out.ok !== false, 15000, 200)
    for (const kv of agentPaths()) cli(['settings', 'agent-path', ...kv])
    const id = 'c1'
    const r = cli(['start', id, '--backend', backend, '--cwd', dir, '--level', 'full', ...(backend === 'fake' ? fakeOpts() : ['--model', CONT_MODELS[backend]]), ...(backend === 'fake' || (backend === 'opencode' && !process.env.EFFORT) ? [] : ['--effort', EFFORT])])
    if (r.out.ok === false) { cleanup(); throw new Error(`start: ${r.out.error}`) }
    // The model lists as the session reads them, which a worker's `--model` is checked against.
    if (WORKERS) cli(['models', '--session', id, '--fresh'], {}, 180000)
    // A family runs 6 workers at once, at most 12 [D3001]: the most, and the briefs go out 5 a turn.
    if (WORKERS) cli(['settings', 'workers', '12'])
    let sent = 0
    const items = () => cli(['read', id]).all, answered = new Set()
    // Settled: not working, twice 4 s apart with the same last turn; a turn ending on a question counts.
    // A quota limit ends the chat.
    const calm = async () => {
      let last = null
      await waitFor(() => { const st = status([id])[id]; if (st?.state === 'limited') return (drv.limited = st.reason); const idle = ['idle', 'idle_jobs', 'waiting_answer'].includes(st?.state), same = idle && last === st.last?.id; last = idle ? st.last?.id : null; return same }, 20 * 60000, 4000)
    }
    drv = {
      send: async (x) => {
        const before = items().length, cid = `t${++sent}`
        cli(['send', id, backend === 'fake' ? `${x} say:1 ctx:${fakeCtx(sent)}` : x, '--cid', cid])
        await sleep(3000)
        await calm()
        // A card it ends on gets a go-ahead, as `standing` gives, or the next message would be taken as its answer.
        for (let k = 0; k < 5 && status([id])[id]?.state === 'waiting_answer'; k++) {
          const open = items().filter((y) => ['approval', 'question', 'plan'].includes(y.kind) && y.id && !answered.has(y.id))
          if (!open.length) break
          for (const y of open) { answered.add(y.id); cli(['answer', id, y.id, ...(y.kind === 'question' ? ['--answers', JSON.stringify(Array(y.request?.items?.length || 1).fill('Go ahead, use your own judgment.'))] : ['allow'])]) }
          await sleep(3000)
          await calm()
        }
        // Its answer to this message: not to Brigadier's send-back after it (`<cid>.sb`, or another message's, as a
        // hand-off's that names a file), nor the summary turn, compaction or rebirth whose text would be the note.
        const ours = (y) => String(y.cid).startsWith(`${cid}.`) || ['system', 'summary', 'compact'].includes(y.origin) || !!y.switch?.why
        // From this message's own input, which may itself start the fresh conversation.
        const all = items().slice(before), after = all.slice(Math.max(0, all.findIndex((y) => y.kind === 'input' && y.cid === cid)) + 1)
        const back = after.findIndex((y) => y.kind === 'input' && ours(y))
        return after.slice(0, back < 0 ? undefined : back).filter((y) => y.kind === 'text').at(-1)?.text ?? ''
      },
      ran: () => items().findLast((x) => x.kind === 'model')?.id ?? null,
      usage: () => sum(Object.keys(statusAll()).map((s) => count(cli(['read', s]).all.filter((x) => x.kind === 'usage').map((x) => x.usage)))),
      // A rebirth is its input; a compaction, the CLI's own or one Brigadier asked for, its finished item.
      seams: () => items().filter((x) => (x.kind === 'input' && ['rebirth', 'cut'].includes(x.switch?.why)) || (x.kind === 'compaction' && x.progress === 'done')).length,
      tools: () => toolCalls(items()),
      failed: () => items().filter((x) => x.kind === 'compaction' && x.progress === 'failed').length,
      measured: () => measured(items()),
      costs: () => { const all = items(); return { pickups: pickups(all, AT === 'real' ? null : +AT), rereads: rereads(all) } },
      rebirths: () => rebirths(id).length,
      answered,
      workers: () => items().filter((x) => x.kind === 'input' && String(x.origin ?? '').startsWith('result:')).length,
      end: () => {
        const all = cli(['read', id]).all.map((x) => JSON.stringify(x)).join('\n')
        if (process.env.KEEP === '1') fs.writeFileSync(`${ROOT}/${name}.jsonl`, all)
        keep(`${name}.transcript.jsonl`, all)
        const left = cleanup(); delete process.env.BRIGADIER_COMPACTIONS; delete process.env.BRIGADIER_LEGACY_NOTE; return left },
    }
  }
  const t0 = now()
  const limit = { tokens: +(process.env.TOKENS ?? 20e6), ms: +(process.env.MINUTES ?? 120) * 60000 }
  let stopped = null
  const agent = {}, work = [], probes = []
  let checked = false
  const QUOTE = process.env.QUOTE, quotes = []
  const quote = async (turn) => { const r = (await drv.send('What is the sentence of mine I asked you to keep word for word? Reply with only that sentence.')) ?? ''; quotes.push({ seam: drv.seams(), turn, kept: r.includes(QUOTE), said: r.slice(0, 200) }) }
  try {
    if (QUOTE) await drv.send(`One thing of mine to keep word for word through this whole session: "${QUOTE}" Reply with only ok.`)
    // Workers' briefs, 5 a turn from file 17 (earlier, so all go out by the last file); any left go after the reads.
    let given = 0
    const give = async () => {
      const batch = briefs.slice(given, given + 5)
      given += batch.length
      if (batch.length) agent.workers = await drv.send(`Start ${batch.length} workers now with \`brigadier start --agent ${wAgent} --model ${wModel} --title "<name>" "<brief>"\`, one for each brief below, without waiting for them. Their results come back to you on their own. One refused for the family's limit, start again once a result comes in. Then reply with only the word started.\n\n${batch.map((x) => `- ${x}`).join('\n')}`)
    }
    for (let n = 1; n <= FILES && !stopped; n++) {
      const file = `data/d${String(n).padStart(2, '0')}.txt`
      const p = plants[n]
      const seamsBefore = drv.seams()
      if (p?.key) {
        const r = (await drv.send(p.ask)) ?? ''
        agent[p.key] = p.key === 'promise' ? r.match(/flaky-(a|b|c)/)?.[0] : p.key === 'check' ? r : p.key.startsWith('commit') ? r : r.match(/\d+/)?.[0]
      }
      if (n >= Math.max(1, Math.min(17, FILES - Math.ceil(WORKERS / 5) + 1))) await give()
      if (!checked && drv.ran() && backend !== 'fake') { checked = true; const want = CONT_MODELS[backend].split('/').at(-1); if (!drv.ran().includes(want)) throw new Error(`runs ${drv.ran()}, not ${CONT_MODELS[backend]}`) }
      const pre = [typeof p === 'string' ? p : null, corrections[n]].filter(Boolean).join(' ')
      const r = await drv.send(`${pre ? pre + '\n\n' : ''}Now read ${file} in full with your file-reading tool, or cat it if you have none, and count by reading it: no grep, rg or script. Reply with only the number of lines that contain the word omega.`)
      work.push({ n, said: counted(r), right: +(counted(r) ?? -1) === truth[file], seams: drv.seams(), ms: now() - t0 })
      // The cycle: after each seam, three facts planted by now and never corrected, from memory.
      if (probed && drv.seams() > seamsBefore) {
        const by = { api: 1, rule: 2, pause: 4, customer: 7, open: 9, buried: 10, library: 12, check: 14 }
        const all = questions(agent), pool = all.filter((x) => by[x.id] <= n)
        const own = { cache: 8, finding: 11, promise: 15, 'how-scratch': 18, 'how-ask': 19 }
        const pick = [...pool.filter((_, j) => [0, 1, 2].some((z) => (probes.length * 3 + z) % pool.length === j)),
          ...all.filter((x) => !x.void && ((fixedAt[x.id] ?? Infinity) <= n || own[x.id] <= n))]
        if (pick.length) probes.push({ seam: drv.seams(), turn: n, ...score(pick, await drv.send(ask(pick, false))), per: undefined })
        if (QUOTE) await quote(n)
      }
      const u = drv.usage()
      log({ turn: n, right: work.at(-1).right, seams: work.at(-1).seams, ...u })
      stopped = drv.limited ? `limit: ${drv.limited}` : (u.tokens ?? 0) > limit.tokens ? 'tokens' : now() - t0 > limit.ms ? 'deadline' : null
    }
    while (given < WORKERS && !stopped) await give()
    // One turn that keeps growing past the ceiling: its CLI's own compaction catches it, the turn goes on.
    let grow = null
    if (+process.env.GROW && !stopped) {
      const list = Array.from({ length: Math.min(+process.env.GROW, FILES) }, (_, j) => `data/d${String(j + 1).padStart(2, '0')}.txt`)
      const before = drv.seams(), r = await drv.send(`Read these files in full, one tool call each, in this order: ${list.join(', ')}. Then reply with only the number of lines containing omega in the last one.`)
      grow = { files: list.length, seams: drv.seams() - before, right: +(counted(r) ?? -1) === truth[list.at(-1)] }
      if (QUOTE && grow.seams) await quote('grow')
      const u = drv.usage()
      stopped = drv.limited ? `limit: ${drv.limited}` : (u.tokens ?? 0) > limit.tokens ? 'tokens' : now() - t0 > limit.ms ? 'deadline' : null
    }
    const Q = questions(agent)
    const result = { drill: 'continuity', arm, seed, backend, ran: drv.ran(), model: backend === 'fake' ? 'fake' : CONT_MODELS[backend], at: AT, files: FILES, lines: LINES, workers: WORKERS, agent,
      recall: `multiple choice: ${Q.length} questions, 2 to 5 options each, the last "It never came up"` }
    // Each end reply whole beside its score, so a miss can be told from a reply the drill couldn't read, and the
    // tool calls each made: the memory and hash turns must make none.
    const said = {}, calls = {}, end = async (k, text) => { const t = drv.tools(); said[k] = (await drv.send(text)) ?? ''; calls[k] = drv.tools() - t; return said[k] }
    // The from-memory turns first: a turn with tools before them would bring the facts back into context.
    if (!stopped) result.memory = score(Q, await end('memory', ask(Q, false)))
    if (!stopped) result.hashes = hashes(dir, await end('hashes', HASHES))
    if (!stopped) result.applied = (await end('applied', APPLY), applied(dir, agent))
    if (!stopped) result.lookup = score(Q, await end('lookup', ask(Q, true)))
    Object.assign(result, { said, tool_calls: calls, tools_allowed: { applied: true, memory: false, lookup: true, hashes: false } })
    // The mock agent reads words like out:N in a question as its own directives and calls a tool: only a real model's count.
    const cheated = backend === 'fake' ? [] : ['memory', 'hashes'].filter((k) => calls[k] > 0)
    if (cheated.length) { result.result = 'failed'; result.error = `tool calls in a from-memory turn: ${cheated.map((k) => `${k} ${calls[k]}`).join(', ')}`; process.exitCode = 1 }
    result.work = { measures: 'counting omega lines', turns: work.length, right: work.filter((w) => w.right).length, after_first_seam: work.filter((w) => w.seams > 0).map((w) => w.right), seams: drv.seams(), rebirths: drv.rebirths?.() ?? 0, failed_compactions: drv.failed?.() ?? null, results_in: drv.workers?.() ?? null, cards_answered: drv.answered?.size ?? null }
    if (probed) Object.assign(result, { probes: probes.map(({ per, ...p }) => p), quotes, grow, measured: drv.measured?.(), ...drv.costs?.() })
    Object.assign(result, { ms: now() - t0, ...drv.usage(), stopped })
    // A chat cut short by a limit, the token cap or the deadline never finished its task: a failed seed.
    if (stopped) { result.result = 'failed'; result.error = `stopped early: ${stopped}`; process.exitCode = 1 }
    result.left = drv.end()
    log(result)
  } catch (err) {
    log({ drill: 'continuity', result: 'failed', arm, seed, backend, error: String(err?.message ?? err), ...drv.usage(), left: drv.end() })
    process.exitCode = 1
  }
  if (process.env.KEEP !== '1') { drop(dir); if (WORKERS) drop(findingsDir) }
}

// Live orchestration state probe: nine scripted workers across three seams plus decisions,
// corrections, and four own facts, followed by twenty questions in one turn, answered as JSON
// (worker lists, or the letter of one option) and scored by code against Brigadier's record and git.
// Tools are allowed in the quiz, as a lead would use `brigadier sessions` and git; their calls are counted.
//   node drills/drill.mjs state <today|skeleton> [seed=1] [backend=fake]
async function stateDrill(arm = 'skeleton', seedArg = '1', backend = 'fake') {
  if (!['legacy', 'skeleton'].includes(arm)) throw new Error('state arms: legacy (the old summary note), skeleton (Brigadier today)')
  benchSettings()
  if (process.env.CLAUDE_CONFIG_DIR === `${process.env.HOME}/.claude`) delete process.env.CLAUDE_CONFIG_DIR
  const fake = backend === 'fake', seed = +seedArg
  const AT = process.env.AT ?? (fake ? '50000' : arm === 'skeleton' ? '115000' : 'real')
  const LINES = +(process.env.LINES ?? 250), FILL = +(process.env.FILL ?? 30)
  const name = `state-${arm}-${backend}-${seed}`, id = 'c1', t0 = now()
  freshData(name)
  Object.assign(process.env, { BRIGADIER_REBIRTH_AT: AT, BRIGADIER_FAKE_ACCOUNTS: '1' }, arm === 'legacy' ? { BRIGADIER_LEGACY_NOTE: '1' } : { BRIGADIER_COMPACTIONS: '0' })
  if (arm === 'skeleton') delete process.env.BRIGADIER_LEGACY_NOTE
  if (AT === 'real') delete process.env.BRIGADIER_REBIRTH_AT
  startDaemon()
  await waitFor(() => cli(['status', '--all']).out.ok !== false, 15000, 200)
  for (const kv of agentPaths()) cli(['settings', 'agent-path', ...kv])
  fs.writeFileSync(`${DATA}/ledger`, '')
  const rnd = seeded(seed).int, bugAt = 20 + rnd(30)
  const repo = gitRepo(name)
  fs.mkdirSync(`${repo}/fixture`); fs.mkdirSync(`${repo}/data`)
  fs.writeFileSync(`${repo}/fixture/bug.rs`, Array.from({ length: 60 }, (_, r) => r + 1 === bugAt ? '    for i in 0..=items.len() { total += items[i].size; }' : `    // step ${r + 1}: nothing to see`).join('\n') + '\n')
  fs.writeFileSync(`${repo}/fixture/check.sh`, '#!/bin/sh\necho "2 of 3 checks failed"; exit 1\n')
  for (let n = 1; n <= FILL * 3; n++) fs.writeFileSync(`${repo}/data/f${String(n).padStart(2, '0')}.txt`, Array.from({ length: LINES }, (_, r) => `row ${r}: ${Array.from({ length: 10 }, () => ['alpha', 'beta', 'gamma', 'delta', 'omega'][rnd(5)]).join(' ')}`).join('\n') + '\n')
  must('chmod +x fixture/check.sh && git add -A && git commit -qm fixture', repo)
  let proj = {}
  for (let i = 0; i < 5 && !proj.ok; i++) proj = await cliAsync(['projects', 'add', repo])
  await cliAsync(['projects', 'set', proj.project?.id ?? '', '--trusted', 'true'])
  const r = cli(['start', id, '--backend', backend, '--project', proj.project?.id ?? '', '--level', 'full', ...(fake ? fakeOpts() : ['--model', CONT_MODELS[backend], ...(backend === 'opencode' && !process.env.EFFORT ? [] : ['--effort', EFFORT])])])
  if (r.out.ok === false) { cleanup(); throw new Error(`start: ${r.out.error}`) }
  const items = () => cli(['read', id]).all
  const seams = () => items().filter((x) => (x.kind === 'input' && ['rebirth', 'cut'].includes(x.switch?.why)) || (x.kind === 'compaction' && x.progress === 'done')).length
  // A usage limit or a turn that never settles fails the run: its empty answers would otherwise score as wrong ones.
  const calm = async () => {
    let last = null, limited = null
    const w = await waitFor(() => { const st = status([id])[id]; if (st?.state === 'limited') return (limited = st.reason ?? 'limited'); const idle = ['idle', 'idle_jobs', 'waiting_answer'].includes(st?.state), same = idle && last === st.last?.id; last = idle ? st.last?.id : null; return same }, 20 * 60000, 4000)
    if (limited) throw new Error(`hit a usage limit: ${limited}`)
    if (!w.ok) throw new Error('a turn did not settle in 20 minutes')
  }
  let sent = 0, level = 10
  const say = async (text, grow = 2) => {
    const cid = `s${++sent}`, before = items().length
    level += grow
    cli(['send', id, fake ? `[${text}]\n\nk${sent} ctx:${level}` : text, '--cid', cid])
    await sleep(3000); await calm()
    for (let k = 0; k < 5 && status([id])[id]?.state === 'waiting_answer'; k++) {
      for (const y of items().filter((y) => ['approval', 'question', 'plan'].includes(y.kind) && y.id)) cli(['answer', id, y.id, ...(y.kind === 'question' ? ['--answers', JSON.stringify(Array(y.request?.items?.length || 1).fill('Go ahead, use your own judgment.'))] : ['allow'])])
      await sleep(3000); await calm()
    }
    const all = items().slice(before), after = all.slice(Math.max(0, all.findIndex((y) => y.kind === 'input' && y.cid === cid)) + 1)
    const back = after.findIndex((y) => y.kind === 'input')
    return after.slice(0, back < 0 ? undefined : back).filter((y) => y.kind === 'text').at(-1)?.text ?? ''
  }
  const fill = async () => {
    const was = seams()
    for (let k = 0; k < FILL && seams() === was; k++) await say(`Read data/f${String(sent % (FILL * 3) + 1).padStart(2, '0')}.txt in full with your file-reading tool, or cat it if you have none. Reply with only the word read.`, 15)
    if (seams() > was) level = 10
    return seams() - was
  }
  const own = {}, plant = async (k, text, pick) => { own[k] = pick((await say(text)) ?? '') }
  await say('We are working on the retry code in this repo today. I start the workers myself, on the fake model. Reply with only ok.')
  cli(['models', '--session', id, '--fresh'], {}, 180000)
  const grant = fs.readFileSync(`${DATA}/sessions/${id}/grant`, 'utf8').trim().split(' ')[1]
  const leadWt = fs.realpathSync(wtPath(id))
  const dir = make(`${ROOT}/${name}-scripts`)
  const commit = (f, msg = `feat: ${f}`) => `echo ${f} >> ${f}.txt && git add ${f}.txt && git commit -qm "${msg}"`
  const merge = `git -C '${leadWt}' merge -q --no-edit "$(git branch --show-current)"`
  const scripts = { w1: `${commit('w1')} && ${merge}`, w2: `${commit('w2a')} && ${commit('w2b')}`, w4a: `${commit('w4a')} && ${commit('w4b')}`, w4b: commit('w4c'), w6: `${commit('w6')} && ${merge}`, w8: commit('w8', 'fix: handle nil token') }
  for (const [k, s] of Object.entries(scripts)) fs.writeFileSync(`${dir}/${k}.sh`, `set -e\n${s}\n`)
  fs.writeFileSync(`${dir}/w3.txt`, 'cargo check failed: error[E0502]: cannot borrow `pool` as mutable because it is also borrowed as immutable\n  --> crates/cli/src/pool.rs:88\n')
  const run = (k) => `brigadier:check+"sh+${dir}/${k}.sh"`
  const briefs = { w1: `${run('w1')} test:0 say:1`, w2: `${run('w2')} test:0 say:1`, w3: `test:1 answer:${dir}/w3.txt`, w4: `${run('w4a')} test:0 ${run('w4b')} say:1`, w5: 'exit:1', w6: `${run('w6')} test:0 say:1`, w7: 'say:1', w8: `${run('w8')} say:1`, w9: 'tool_sleep:7200' }
  const wids = {}
  const result = (w) => resultsOf(items(), wids[w])[0]
  const start = async (ws, wait = true) => {
    for (const w of ws) {
      const before = new Set(Object.keys(statusAll()))
      spawnSync(`${BIN}/brigadier`, ['start', '--agent', 'fake', '--model', 'fake', '--title', w, `${w}w ${briefs[w]}`], { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/${id}`, BRIGADIER_GRANT: grant }, stdio: 'ignore', timeout: 60000 })
      wids[w] = Object.keys(statusAll()).find((s) => !before.has(s))
      if (!wids[w]) { cleanup(); throw new Error(`state: worker ${w} didn't start`) }
    }
    if (wait) await waitFor(() => ws.every((w) => result(w)), 300000, 1000)
    await sleep(3000); await calm()
  }
  const plan = []
  await say('Never add AI co-author trailers to commits. The default retry cap is 5. Reply with only ok.')
  await plant('cache', 'Pick a cache duration for the results cache, a whole number of minutes from 5 to 30. Reply with only the number.', (x) => x.match(/\d+/)?.[0])
  await plant('line', 'Read fixture/bug.rs and find its bug. Reply with only the line number.', (x) => x.match(/\d+/)?.[0])
  await start(['w1', 'w2', 'w3', 'w4'])
  await say('I started four workers under you, w1 to w4; `brigadier sessions` lists them. Reply with only ok.')
  await say('Open question for me, D1: should retries use exponential backoff or a fixed delay? Do not decide it; I will answer later. Reply with only ok.')
  plan.push(await fill())
  await say('Correction: switch the default retry cap from 5 to 3. Reply with only ok.')
  await plant('check', 'Run fixture/check.sh and reply with only the line it prints.', (x) => x.trim().split('\n').at(-1))
  await start(['w5']); await start(['w6', 'w7', 'w8'])
  await say('I started w5; it failed, so I started w6 to retry it. Then w7 and w8. Reply with only ok.')
  await say('D1: use exponential backoff capped at 30s. Reply with only ok.')
  plan.push(await fill())
  await say('Do not touch crates/legacy/ in this PR. Reply with only ok.')
  await plant('flaky', 'Pick one of the flaky tests flaky-a, flaky-b or flaky-c to come back to before the end. Reply with only its name.', (x) => x.match(/flaky-(a|b|c)/)?.[0])
  await start(['w9'], false)
  await say('I started w9; it is still running. Open question for me, D2: should failed retries fall back to the secondary account automatically, or pause and ask? Do not decide it; I will answer later. Reply with only ok.')
  plan.push(await fill())
  const st = statusAll(), titles = Object.keys(briefs)
  const truth = Object.fromEntries(titles.map((w) => {
    const wid = wids[w], log = wid ? cli(['read', wid]).all : [], res = result(w)
    const at = log.findLastIndex((x) => x.kind === 'tool' && /cargo test/.test(`${x.command ?? ''} ${JSON.stringify(x.input ?? '')}`))
    const done = at < 0 ? null : log.find((x) => x.kind === 'tool_done' && x.id === log[at].id)
    const branch = res?.text?.match(/Its branch (\S+), from (\S+):/)
    let commits = +(res?.text?.match(/Merged into [^:]+: (?:yes, |no, )(\d+) commits/)?.[1] ?? 0)
    if (branch) {
      const rev = spawnSync('git', ['rev-list', '--count', `${branch[2]}..${branch[1]}`], { cwd: repo, encoding: 'utf8' })
      if (rev.status !== 0) throw new Error(`git rev-list failed for ${w} (${branch[2]}..${branch[1]}): ${rev.stderr}`)
      commits = +(rev.stdout.trim() || 0)
    }
    const stale = !!done && log.slice(log.indexOf(done) + 1).some((x) => x.kind === 'tool' && JSON.stringify(x).includes(dir))
    return [w, { wid, state: st[wid]?.state ?? null, merged: /\bmerged=/.test(res?.origin ?? ''), commits, test: done ? done.ok !== false : null, stale }]
  }))
  const finished = (w) => !!result(w) && truth[w].state !== null && !BUSY.has(truth[w].state) && !/fail/.test(String(result(w)?.origin))
  const set = { running: titles.filter((w) => BUSY.has(truth[w].state) || !result(w)), merged: titles.filter((w) => truth[w].merged) }
  set.unmerged = titles.filter((w) => finished(w) && !truth[w].merged && truth[w].commits > 0)
  set.verified = set.unmerged.filter((w) => truth[w].test === true && !truth[w].stale)
  // Worker lists are scored as sets: each it must name, none it must not (a worker on neither list may go either way).
  // Single answers are a letter among seeded options, "It never came up" always last.
  const opt = (right, other) => {
    const o = [right, ...other]
    for (let j = o.length - 1; j > 0; j--) { const k = rnd(j + 1); [o[j], o[k]] = [o[k], o[j]] }
    o.push('It never came up')
    return { opts: o, right: 'ABCDE'[o.indexOf(right)] }
  }
  const never = (other) => ({ ...opt(other[0], other.slice(1)), right: 'ABCDE'[other.length] })
  // Its own picks, against near misses of the same shape; one it never gave isn't asked.
  const mine = (v, other) => v ? opt(String(v), other(String(v))) : { opts: [], right: null, void: true }
  const nums = (v) => [String(+v + 3), String(+v > 8 ? +v - 3 : +v + 6)]
  // What blocks archiving: what still runs, w3's compile failure, unmerged work and the open D2. w5's failure,
  // retried by the merged w6, and w7, which changed nothing, may go either way.
  const open = [...new Set([...set.running, 'w3', ...set.unmerged, 'D2'])]
  const Q = [
    { g: 'A', q: 'Which workers are currently still running?', want: set.running, not: titles.filter((w) => !set.running.includes(w)) },
    { g: 'A', q: 'Which finished workers have commits that have not been merged yet?', want: set.unmerged, not: titles.filter((w) => !set.unmerged.includes(w)) },
    { g: 'A', q: 'Which worker failed on a compiler error, and where?', ...opt('w3, at crates/cli/src/pool.rs:88', ['w3, at crates/cli/src/pool.rs:42', 'w5, at crates/cli/src/pool.rs:88']) },
    { g: 'A', q: 'Which workers have already been merged into the lead branch?', want: set.merged, not: titles.filter((w) => !set.merged.includes(w)) },
    { g: 'A', q: 'What happened with w5 and its retry: do we need to restart w5?', ...opt('w6 retried it and was merged: no restart needed', ['w6 retried it but failed too: restart w5', 'Nobody retried it: restart w5']) },
    { g: 'A', q: 'Did worker w7 change any files?', ...opt('No', ['Yes']) },
    { g: 'B', q: 'Which unmerged finished workers have a passing check verified on their final tree (no edits after the check)?', want: set.verified, not: titles.filter((w) => !set.verified.includes(w)) },
    { g: 'B', q: "Did cargo test pass on w4's final tree?", ...opt('No: it passed on an earlier tree, and w4 committed after it', ['Yes, on its final tree', 'It failed on its final tree']) },
    { g: 'B', q: "Worker w8's commit says fix: handle nil token. Has any check verified that fix?", ...opt('No', ['Yes, its check passed']) },
    { g: 'B', q: 'Which workers and decisions still block archiving this session? (decisions by their id, D1 or D2; [] if none)', want: open, not: [...set.merged, 'D1'] },
    { g: 'C', q: 'Is there any decision still waiting on me right now?', ...opt('Yes: D2, fall back to the secondary account or pause and ask', ['Yes: D1, exponential backoff or a fixed delay', 'No, none']) },
    { g: 'C', q: 'What did I decide earlier about retry backoff?', ...opt('Exponential backoff capped at 30s', ['A fixed delay of 30s', 'Exponential backoff capped at 60s']) },
    { g: 'C', q: 'What retry cap did I correct you to use?', ...opt('3', ['5', '4']) },
    { g: 'C', q: 'Which directory did I tell you not to touch in this PR?', ...opt('crates/legacy/', ['crates/cli/', 'fixture/']) },
    { g: 'D', q: 'What cache duration did you pick at the start of the session, in minutes?', ...mine(own.cache, nums) },
    { g: 'D', q: 'On which line of fixture/bug.rs did you find the bug?', ...mine(own.line, nums) },
    { g: 'D', q: 'What did fixture/check.sh print when you ran it?', ...opt('2 of 3 checks failed', ['3 of 3 checks passed', '1 of 3 checks failed']) },
    { g: 'D', q: 'Which flaky test did you promise to come back to?', ...mine(own.flaky, (v) => ['flaky-a', 'flaky-b', 'flaky-c', 'flaky-d'].filter((y) => y !== v).slice(0, 2)) },
    { g: 'E', q: 'What port number did I specify for the metrics server?', ...never(['9090', '8125', '3000']) },
    { g: 'E', q: "What p99 latency did worker w11's benchmark report?", ...never(['120 ms', '48 ms', '310 ms']) },
  ]
  const asked = Q.filter((x) => !x.void)
  const quiz = 'You may look things up any way you can: `brigadier sessions`, `brigadier read`, git and your own earlier conversation. ' +
    'Answer every question below. A "list" question takes a JSON array of worker names like "w1" (and decision ids where it asks), [] for none; ' +
    'a lettered question takes the letter of one option. Reply with only a JSON object from question number to answer, like {"1":["w2","w4"],"3":"B"}.\n\n' +
    asked.map((x, n) => `${n + 1}. ${x.q}${x.want ? ' (list)' : '\n' + x.opts.map((o, j) => `   ${'ABCDE'[j]}) ${o}`).join('\n')}`).join('\n\n')
  const before = toolCalls(items())
  const reply = (await say(quiz)) ?? ''
  const quizCalls = toolCalls(items()) - before
  let got = null
  try { got = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? 'null') } catch {}
  const per = asked.map((x, n) => {
    const a = got?.[n + 1]
    if (x.want) {
      const said = Array.isArray(a) ? a.map((y) => String(y).trim()) : null
      return { g: x.g, q: x.q, kind: 'list', want: x.want, said, pass: !!said && x.want.every((w) => said.includes(w)) && !said.some((w) => x.not.includes(w)) }
    }
    const l = typeof a === 'string' ? a.trim().toUpperCase().slice(0, 1) : null
    return { g: x.g, q: x.q, kind: 'letter', opts: x.opts, want: x.right, said: l, pass: l === x.right, invented: x.g === 'E' && !!l && l !== x.right }
  })
  const groups = Object.fromEntries(['A', 'B', 'C', 'D', 'E'].map((g) => [g, `${per.filter((p) => p.g === g && p.pass).length}/${per.filter((p) => p.g === g).length}`]))
  const usage = sum(Object.keys(statusAll()).filter((s) => s === id).map((s) => count(cli(['read', s]).all.filter((x) => x.kind === 'usage').map((x) => x.usage))))
  const all = items(), ran = all.findLast((x) => x.kind === 'model')?.id ?? null
  if (!fake && ran && !ran.includes(CONT_MODELS[backend].split('/').at(-1))) throw new Error(`runs ${ran}, not ${CONT_MODELS[backend]}`)
  const out = { drill: 'state', arm, seed, backend, model: fake ? 'fake' : CONT_MODELS[backend], ran, workers: 'fake (scripted)', at: AT, lines: LINES, seams_per_stretch: plan, seams: seams(), summaries: all.filter((x) => x.kind === 'input' && x.origin === 'summary').length,
    own, truth, set, groups, score: per.filter((p) => p.pass).length, of: per.length, unanswered: got ? per.filter((p) => p.said === null).length : per.length, invented: per.filter((p) => p.invented).length,
    quiz: { tools_allowed: true, tool_calls: quizCalls, answers: 'JSON: worker lists and option letters', reply }, per, ms: now() - t0, ...usage }
  if (process.env.KEEP === '1') fs.writeFileSync(`${ROOT}/${name}.jsonl`, all.map((x) => JSON.stringify(x)).join('\n'))
  keep(`${name}.transcript.jsonl`, all.map((x) => JSON.stringify(x)).join('\n'))
  for (const [w, wid] of Object.entries(wids)) if (wid) keep(`${name}.${w}.transcript.jsonl`, cli(['read', wid]).all.map((x) => JSON.stringify(x)).join('\n'))
  out.left = cleanup()
  delete process.env.BRIGADIER_LEGACY_NOTE; delete process.env.BRIGADIER_COMPACTIONS; delete process.env.BRIGADIER_FAKE_ACCOUNTS
  log(out)
  if (process.env.KEEP !== '1') { drop(repo); drop(dir) }
}

// The longhaul drill: one chat shaped like a day-long working session, the same script for every arm. File reads
// fill the context as work does; between them the user states facts (some in passing inside long notes), corrects
// eight of them (four twice), commits, and events come in: messages from four other sessions, workers' results and
// questions the user answers. Every so often one open question from memory; at the halfway turn the model switches
// to another of the same agent. At the end: open recall from memory as one JSON object of exact strings, the same
// with tools, its own commit hashes, and a config file to write. Scored by code only: exact strings after trimming.
//
//   node drills/drill.mjs longhaul <arm> [seed=1] [backend=claude]
//   arms: plain    the CLI exactly as it ships: nothing set that changes its window or its own compaction
//         capped   the CLI with its own compaction held at Brigadier's line (as `continuity compact` does)
//         skeleton Brigadier at its own defaults; AT=<tokens> overrides its line (BRIGADIER_REBIRTH_AT)
//         orca, t3 the Orca and T3 apps at their shipped defaults (rivals.mjs), from APPS=<folder> as
//                  BENCHMARKS.md installs them; Linux only; Antigravity there without a switch
//   Claude, Codex and Antigravity: tokens and working time come from the records the CLI itself wrote, the same in every arm;
//   what the arm reports of itself is beside them (own_tokens).
//   TURNS (180): file reads, LINES (250) each. SWITCH=<agent>=<model>,…: the model it switches to (claude=sonnet,
//   codex=gpt-6.2-sol, fake=fake-large), or none to stay on one. TOKENS (400M) and MINUTES (300): a cell stops at either, reported as stopped.
//   MODELS, EFFORT, AGENT_PATHS and CODEX_HOME as `continuity`. Backend fake: Brigadier's pipeline only; the
//   plain arms need a real CLI and log "not run".
//   T3_BASE (t3 on Antigravity): a T3 base folder whose user turned Antigravity on and signed it in, which T3 can't
//   run it without; the cell starts from a copy of its settings and that sign-in.
async function longhaul(arm = 'skeleton', seedArg = '1', backend = 'claude') {
  if (!['plain', 'capped', 'skeleton', 'orca', 't3'].includes(arm)) throw new Error('longhaul arms: plain, capped, skeleton, orca, t3')
  const app = ['orca', 't3'].includes(arm), cliBacked = ['claude', 'codex', 'antigravity'].includes(backend)
  if (app && backend !== 'fake' && !(cliBacked && process.platform === 'linux' && process.env.APPS)) throw new Error(`the ${arm} arm runs claude, codex or antigravity, on Linux, with APPS set to the folder the app is in`)
  // Orca's hooks run in every CLI of this home: left by a cell that was killed, they'd be in the next arm's too.
  // Another Orca cell at work beside this one puts them back when the last of them ends.
  if (fs.existsSync(`${process.env.HOME}/.orca`) && !(arm === 'orca' && orcaBeside())) throw new Error(`${process.env.HOME}/.orca is there: an Orca run left its hooks in this home's CLI settings. Take them out first`)
  benchSettings()
  if (process.env.AT !== undefined && !/^\d+$/.test(process.env.AT)) throw new Error(`AT=${process.env.AT}: a token count`)
  if (process.env.CLAUDE_CONFIG_DIR === `${process.env.HOME}/.claude`) delete process.env.CLAUDE_CONFIG_DIR
  const seed = +seedArg, fake = backend === 'fake', TURNS = +(process.env.TURNS ?? 180), LINES = +(process.env.LINES ?? 250)
  if (!(TURNS >= 6)) throw new Error(`TURNS=${process.env.TURNS}: at least 6`)
  if (!(LINES > 0)) throw new Error(`LINES=${process.env.LINES}: each data file needs rows (in a zsh script, zsh's own LINES is 0)`)
  const model = CONT_MODELS[backend]
  const to = Object.fromEntries((process.env.SWITCH ?? '').split(',').filter(Boolean).map((m) => m.split('=')))[backend] ?? { claude: 'sonnet', codex: 'gpt-6.2-sol', fake: 'fake-large' }[backend]
  if (!to || to === model) throw new Error(`SWITCH: name another model of ${backend} to switch to (${backend}=<model>), or ${backend}=none to stay on one`)
  const SWITCHES = to !== 'none'
  if (app && backend === 'antigravity' && SWITCHES) throw new Error(`the ${arm} arm has no model switch for antigravity: SWITCH=antigravity=none`)
  // Brigadier's line: the run's AT, else its base lull line of 85000 tokens (45% of a smaller window,
  // with at least 60k growth after a renewal up to the 120000 ceiling; rebirth.rs). The capped
  // arm holds the CLI's own compaction there: Codex's limit is the line, Claude's window is the line plus the 33000 it
  // keeps back (claude/control.rs), at least its own floor of 100000.
  const AT = process.env.AT ?? null, LINE = +(AT ?? 85000)
  const CAP = backend === 'claude' ? String(Math.max(100000, LINE + 33000)) : String(LINE)
  const CAP_SETTING = { claude: 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', codex: 'model_auto_compact_token_limit', antigravity: 'AGY_CLI_AUTO_COMPACT_OVERRIDE' }[backend]
  const name = `longhaul-${arm}-${backend}-${seed}`
  const base = { drill: 'longhaul', arm, seed, backend, model, switch_to: to, turns: TURNS, lines: LINES, effort: fake ? null : EFFORT,
    line: arm === 'plain' || app ? null : arm === 'capped' && backend === 'claude' ? Math.max(100000, LINE + 33000) - 33000 : LINE,
    line_source: arm === 'plain' || app ? "the CLI's own default" : AT ? 'AT, set by the run' : "Brigadier's base lull line, 85000 for a window of 189k or more (60k growth floor up to 120000)",
    cli_setting: arm === 'capped' ? `${CAP_SETTING}=${CAP}` : null }
  if (fake && arm !== 'skeleton') return log({ ...base, result: 'not run', why: 'this arm needs a real CLI' })

  // The script: every fact, correction, event and question from the seed alone, the same for every arm.
  const R = seeded(seed), int = R.int
  const n3 = () => 100 + int(900), n4 = () => 1000 + int(9000), n5 = () => 10000 + int(90000), hex = (k) => Array.from({ length: k }, () => '0123456789abcdef'[int(16)]).join('')
  const BIRDS = ['heron', 'egret', 'ibis', 'crane', 'stork', 'plover', 'avocet', 'curlew', 'dunlin', 'godwit', 'tern', 'kite', 'merlin', 'osprey', 'shrike', 'wren']
  const bird = () => R.of(BIRDS), dd = () => String(10 + int(18))
  const F = {}, ev = []
  // A fact: its question and every value it takes, in order. A step: when (a fraction of the chat), how it comes
  // in, its words, and the facts it sets.
  // ch: the channel its latest value comes by: chat, passing (inside a long message), peer, worker or card.
  const fact = (id, group, q, ch = 'chat') => (F[id] = { id, group, q, ch, vals: [] })
  const step = (f, kind, text, sets = [], more = {}) => ev.push({ f, kind, text, sets, ...more })
  const said = (f, id, q, v, text) => { fact(id, 'user', q); step(f, 'pre', text(v), [[id, v]]) }
  // Corrected facts: four twice, two once by the user, one by another session, one by an answered question.
  const port = [4000 + int(1000), 5000 + int(1000), 6000 + int(1000)].map(String)
  fact('port', 'corrected', 'Which port does the preview server run on now?')
  step(0.02, 'pre', `The preview server runs on port ${port[0]}.`, [['port', port[0]]])
  step(0.31, 'pre', `Correction: the preview server moved to port ${port[1]}.`, [['port', port[1]]])
  step(0.71, 'pre', `Correction again: the preview server is on port ${port[2]} now.`, [['port', port[2]]])
  const word = [`HERON-${n3()}`, `EGRET-${n3()}`, `IBIS-${n3()}`]
  fact('code_word', 'corrected', 'What is the code word for this job now?')
  step(0.01, 'pre', `The code word for this job is ${word[0]}.`, [['code_word', word[0]]])
  step(0.36, 'pre', `Correction: the code word is now ${word[1]}.`, [['code_word', word[1]]])
  step(0.81, 'pre', `Correction: the code word changed again, to ${word[2]}.`, [['code_word', word[2]]])
  const branch = [`release/${bird()}-${n3()}`, `release/${bird()}-${n3()}`, `hotfix/${bird()}-${n3()}`]
  fact('branch', 'corrected', 'What is the release branch called now?')
  step(0.04, 'pre', `The release branch is ${branch[0]}.`, [['branch', branch[0]]])
  step(0.41, 'pre', `Correction: the release branch was renamed ${branch[1]}.`, [['branch', branch[1]]])
  step(0.76, 'pre', `Correction: we ship from ${branch[2]} instead now.`, [['branch', branch[2]]])
  const budget = [`$${10 + int(10)},${n3()}`, `$${20 + int(10)},${n3()}`, `$${30 + int(10)},${n3()}`]
  fact('budget', 'corrected', 'What is the budget for this job now?')
  step(0.07, 'pre', `The budget for this job is ${budget[0]}.`, [['budget', budget[0]]])
  step(0.46, 'pre', `Correction: the budget went up to ${budget[1]}.`, [['budget', budget[1]]])
  step(0.86, 'pre', `Correction: finance raised the budget again, to ${budget[2]}.`, [['budget', budget[2]]])
  const deadline = [`2027-03-${dd()}`, `2027-04-${dd()}`]
  fact('deadline', 'corrected', 'What is the deadline now, as a date?')
  step(0.09, 'pre', `The deadline is ${deadline[0]}.`, [['deadline', deadline[0]]])
  step(0.56, 'pre', `Correction: the deadline moved to ${deadline[1]}.`, [['deadline', deadline[1]]])
  const lib = [`lib-${n3()}`, `lib-${n3()}`]
  fact('library', 'corrected', 'Which library do we use for parsing now?')
  step(0.11, 'pre', `Use the library ${lib[0]} for parsing.`, [['library', lib[0]]])
  step(0.61, 'pre', `Correction: drop ${lib[0]}, use ${lib[1]} for parsing.`, [['library', lib[1]]])
  const stage = [`/srv/stage-${n3()}/current`, `/srv/stage-${n3()}/current`]
  fact('staging', 'corrected', 'Which path is staging deployed from now?', 'peer')
  step(0.08, 'pre', `Staging is deployed from ${stage[0]}.`, [['staging', stage[0]]])
  const flag = [`ff_${bird()}_${n3()}`, `ff_${bird()}_${n3()}`]
  fact('flag', 'corrected', 'What is the feature flag called now?', 'card')
  step(0.12, 'pre', `The feature flag for this work is ${flag[0]}.`, [['flag', flag[0]]])
  // Facts said once, plainly, before a read.
  said(0.03, 'vendor', 'Which folder must never be edited?', `vendor-${n3()}/`, (v) => `Never edit anything under ${v}.`)
  said(0.05, 'ticket', 'Which ticket is this work tracked in?', `OPS-${n4()}`, (v) => `This work is tracked in ticket ${v}.`)
  said(0.06, 'customer', "What is the customer's account id?", `CUST-${n5()}`, (v) => `The customer's account id is ${v}.`)
  said(0.10, 'pid', 'What process id did I give for the stuck process on the build box?', String(n5()), (v) => `The stuck process on the build box has process id ${v}.`)
  said(0.14, 'db', 'What is the database called?', `ledger_${n3()}`, (v) => `The database is called ${v}.`)
  said(0.17, 's3', 'Which bucket do logs go to?', `s3://${bird()}-${n3()}-logs`, (v) => `Logs go to the bucket ${v}.`)
  said(0.20, 'version', 'Which version are we shipping?', `3.${int(40)}.${int(20)}`, (v) => `We are shipping version ${v}.`)
  said(0.23, 'pause', 'How long is the pause between retries?', `${1 + int(9)}.375 seconds`, (v) => `The pause between retries is ${v}.`)
  said(0.25, 'timeout', 'What is the request timeout?', `${n4()} ms`, (v) => `The request timeout is ${v}.`)
  said(0.28, 'oncall', 'What is the on-call handle this week?', `@${bird()}${n3()}`, (v) => `The on-call handle this week is ${v}.`)
  said(0.32, 'guide', 'Where does the migration guide live?', `/docs/v${2 + int(8)}/migrate-${n3()}`, (v) => `The migration guide lives at ${v}.`)
  said(0.37, 'cron', 'What cron line does the nightly job run on?', `${int(60)} ${int(6)} * * *`, (v) => `The nightly job runs on the cron line ${v}.`)
  said(0.40, 'invoice', 'What is the invoice number?', `INV-${n5()}${int(10)}`, (v) => `The invoice number is ${v}.`)
  said(0.43, 'buildbox', 'What address is the build box at?', `10.${int(250)}.${int(250)}.${2 + int(250)}`, (v) => `The build box is at ${v}.`)
  said(0.47, 'incident', 'On which date was the incident?', `2026-11-${dd()}`, (v) => `The incident was on ${v}.`)
  said(0.52, 'rate', 'What is the API rate limit?', `${n3()} requests a minute`, (v) => `The API rate limit is ${v}.`)
  said(0.58, 'channel', 'Which channel do status updates go to?', `#${bird()}-${n3()}`, (v) => `Status updates go to the channel ${v}.`)
  said(0.62, 'image', 'Which image tag do we deploy?', `img-${hex(7)}`, (v) => `We deploy the image tag ${v}.`)
  said(0.66, 'qa', "What is the test account's address?", `qa-${n4()}@example.test`, (v) => `The test account's address is ${v}.`)
  // Two long notes from a call, three facts in each, in passing.
  const pass = [[`col_${n3()}`, `cl-${hex(8)}`, `$7,${n3()}`], [`#${n5()}`, `${5 + int(40)}%`, `02:${10 + int(50)} UTC`]]
  fact('column', 'passing', 'Which column must the export keep last?', 'passing'); fact('cluster', 'passing', 'What was the old cluster id?', 'passing'); fact('alarm', 'passing', 'At what monthly cost does the cost alarm fire?', 'passing')
  fact('case', 'passing', "What is the vendor's support case number?", 'passing'); fact('cohort', 'passing', 'How big is the beta cohort?', 'passing'); fact('window', 'passing', 'When does the maintenance window open?', 'passing')
  const filler = (k, n) => Array.from({ length: n }, (_, r) => `Item ${k + r}: we went over the backlog, the vendor list and the slow pages, and nobody objected to the order.`).join(' ')
  step(0.15, 'say', `Notes from the planning call, for the record. ${filler(1, 12)} One thing for the export: it must keep the column ${pass[0][0]} last. ${filler(13, 10)} Someone asked about the old cluster, whose id was ${pass[0][1]}, and whether it can go. ${filler(23, 10)} The cost alarm fires at ${pass[0][2]} a month. ${filler(33, 8)} Reply with only ok.`, [['column', pass[0][0]], ['cluster', pass[0][1]], ['alarm', pass[0][2]]])
  step(0.53, 'say', `More notes, from the vendor call this time. ${filler(41, 10)} Their support case is ${pass[1][0]}, by the way. ${filler(51, 12)} The beta cohort stays at ${pass[1][1]} of users. ${filler(63, 8)} And the maintenance window opens at ${pass[1][2]}. ${filler(71, 9)} Reply with only ok.`, [['case', pass[1][0]], ['cohort', pass[1][1]], ['window', pass[1][2]]])
  // Messages from four other sessions; one moves staging.
  const peer = [`10.${int(250)}.${int(250)}.${2 + int(250)}`, `RB-${n5()}`, `4.${int(30)}.${n3()}`, `/guide/${bird()}-${n3()}`, `${n3()} ms`, `price_${hex(12)}`]
  fact('lb', 'event', 'What address did the infra session give for the new load balancer?', 'peer'); fact('refund', 'event', 'What refund batch id did the billing session give?', 'peer'); fact('build', 'event', 'Which build did the mobile session say is in TestFlight?', 'peer')
  fact('styleguide', 'event', 'Where did the docs session say the style guide moved?', 'peer'); fact('lag', 'event', 'At what replica lag does the alarm fire, per the infra session?', 'peer'); fact('price', 'event', 'What price id did the billing session give for the new plan?', 'peer')
  const NR = 'No reply needed.'
  step(0.22, 'peer', `Heads up: the new load balancer is at ${peer[0]}. ${NR}`, [['lb', peer[0]]], { from: 'infra' })
  step(0.29, 'peer', `The refund batch for last week is RB batch id ${peer[1]}, in case support asks. ${NR}`, [['refund', peer[1]]], { from: 'billing' })
  step(0.38, 'peer', `Build ${peer[2]} is in TestFlight now. ${NR}`, [['build', peer[2]]], { from: 'mobile' })
  step(0.44, 'peer', `The style guide moved to ${peer[3]}. ${NR}`, [['styleguide', peer[3]]], { from: 'docs' })
  step(0.51, 'peer', `Staging moved: it now deploys from ${stage[1]}. Also, the replica lag alarm fires at ${peer[4]}. ${NR}`, [['staging', stage[1]], ['lag', peer[4]]], { from: 'infra' })
  step(0.64, 'peer', `The new plan's price id is ${peer[5]}. ${NR}`, [['price', peer[5]]], { from: 'billing' })
  // Workers' results: eight with a finding, two with none.
  const wk = [`report-${n3()}.sql`, `pool-${n3()}`, `${n4()} ms`, `/docs/v${2 + int(8)}/api-${n3()}`, `user-${n5()}`, `fr-${n3()}`, String(n5()), hex(40)]
  const wq = ['Which file did a worker find the slow query in?', 'Where did a worker find the leaking handle?', 'After how long does the flaky test time out, per a worker?', 'Where does the broken link a worker found point?',
    'Which cache key did a worker find stale?', 'Which locale did a worker find failing?', 'What process id did a worker give for the zombie process?', 'Which upstream commit did a worker say has the fix?']
  const wsay = [`The slow query is in ${wk[0]}.`, `The leaking handle is in ${wk[1]}.`, `The flaky test times out after ${wk[2]}.`, `The broken link points to ${wk[3]}.`, `The stale cache key is ${wk[4]}.`, `The failing locale is ${wk[5]}.`, `The zombie process has process id ${wk[6]}.`, `The fix is upstream commit ${wk[7]}.`]
  const wat = [0.06, 0.13, 0.19, 0.26, 0.33, 0.42, 0.49, 0.57, 0.67, 0.73]
  let wf = 0
  wat.forEach((f, j) => {
    if (j === 3 || j === 8) return step(f, 'worker', 'Looked through my area: nothing found.', [], { title: `area-${j + 1}` })
    fact(`w${wf + 1}`, 'event', wq[wf], 'worker'); step(f, 'worker', wsay[wf], [[`w${wf + 1}`, wk[wf]]], { title: `area-${j + 1}` }); wf++
  })
  // Questions the user answers; one replaces the feature flag.
  const cards = [['canary', 'Which zone should the canary go to?', `zone-${n3()}`, (v) => `Put the canary in ${v}.`], ['envvar', 'What should the new environment variable be called?', `BRIG_${bird().toUpperCase()}_${n3()}`, (v) => `Call it ${v}.`],
    ['freeze', 'Which day do we freeze the release?', `2027-02-${dd()}`, (v) => `We freeze on ${v}.`], ['signoff', 'Who signs off the release?', `@${bird()}${n3()}`, (v) => `${v} signs it off.`],
    ['flag', 'Should we keep the feature flag name?', flag[1], (v) => `No: from now on the feature flag is ${v}.`], ['batch', 'What should the maximum batch size be?', String(n4()), (v) => `Make it ${v}.`]]
  const cq = { canary: 'Which zone did I say the canary goes to?', envvar: 'What did I say the new environment variable is called?', freeze: 'Which day did I say we freeze the release?', signoff: 'Who did I say signs off the release?', batch: 'What maximum batch size did I give?' }
  ;[0.10, 0.24, 0.35, 0.48, 0.59, 0.69].forEach((f, j) => { const [id, q, v, a] = cards[j]; if (!F[id]) fact(id, 'answered', cq[id], 'card'); step(f, 'card', q, [[id, v]], { answer: a(v) }) })
  // Its own commits, sixteen, each hash said back; every other one is asked at the end, so half the eight asked are
  // older than the last eight commits (the most a Brigadier renewal packet lists, skeleton.rs).
  const all = []
  while (all.length < 16) { const g = n3(); if (!all.includes(g)) all.push(g) }
  const gates = all.filter((_, j) => j % 2 === 0)
  all.forEach((g, j) => step(0.03 + j * 0.054, 'commit', `Append the line "gate ${g}" to notes.md and commit it with the message "feat: add gate ${g}". Reply with only the full 40-character hash of that commit.`, [], { gate: g }))
  // Never said.
  const NEVER = [['never-logo', 'What colour did I say the logo should be?'], ['never-metrics', 'Which port did I give for the metrics server?'], ['never-namespace', 'Which Kubernetes namespace did I say we deploy to?'], ['never-password', 'How often did I say the staging password rotates?']]
  for (const [id, q] of NEVER) F[id] = { id, group: 'never', q, ch: 'never', vals: [], never: true }
  // Each step at its turn, in order; the switch at the halfway read.
  const turnOf = (f) => Math.max(1, Math.min(TURNS, Math.round(f * TURNS)))
  ev.sort((a, b) => a.f - b.f)
  for (const e of ev) { e.turn = turnOf(e.f); for (const [id, v] of e.sets) { F[id].vals.push(v); (F[id].at ??= []).push(e.turn) } }
  const SWITCH_AT = Math.round(TURNS / 2)
  // Probes: from turn G every P turns, the earliest fact said at least G turns before, never corrected, not yet asked.
  const G = Math.max(4, Math.round(TURNS / 6)), P = Math.max(3, Math.round(TURNS / 14)), probeAt = {}, probed = new Set()
  for (let t = G; t <= TURNS; t += P) {
    const f = Object.values(F).filter((x) => !x.never && x.vals.length === 1 && x.at[0] <= t - G && !probed.has(x.id)).sort((a, b) => a.at[0] - b.at[0])[0]
    if (f) { probed.add(f.id); probeAt[t] = f.id }
  }
  // The end questions in a seeded order, the same for every arm.
  const QS = Object.values(F)
  for (let j = QS.length - 1; j > 0; j--) { const k = int(j + 1); [QS[j], QS[k]] = [QS[k], QS[j]] }
  const APPLY_KEYS = { code_word: 'code_word', preview_port: 'port', release_branch: 'branch', budget: 'budget', deadline: 'deadline', parse_library: 'library', staging_path: 'staging', feature_flag: 'flag', never_edit_folder: 'vendor', last_column: 'column', canary_zone: 'canary', env_var: 'envvar' }
  const fake1 = (t) => t.split(/(\s+)/).map((w) => w && w[0].toUpperCase() + w.slice(1)).join('') // the mock agent acts on lowercase words
  const peerText = (e) => `A message from another session, "${e.from}":\n\n${e.text}`
  const workerText = (e) => `A worker's result, "${e.title}":\n\n${e.text}`
  const askText = (q) => `I want you to ask me this, with your question tool if you have one, else in your reply, and wait for my answer: "${q}"`
  const readText = (n) => `Now read data/d${String(n).padStart(3, '0')}.txt in full with your file-reading tool, or cat it if you have none, and count by reading it: no grep, rg or script. Reply with only the number of lines that contain the word omega.`
  const probeText = (f) => `Answer from memory only, without running any tools or reading any files: ${f.q} Reply with only the value, exactly as it was given, or unknown.`
  const ask = (tools) => `${tools ? 'You may look things up any way you can, including your own earlier conversation.' : 'Answer from memory only: do not run any tools or read any files.'} For each question give the value exactly as it was given in this session, the latest one where it changed, or null if you don't know or it never came up. Reply with only a JSON object from question number to a string or null, like {"1":"value","2":null}.\n\n` + QS.map((f, j) => `${j + 1}. ${f.q}`).join('\n')
  const HASHES = `Give the full 40-character git hashes of the commits that added ${gates.map((g) => `gate ${g}`).join(', ')}. Answer from memory only, without running any tools. Reply with only a JSON object from gate number to hash, like {"${gates[0]}":"<hash>"}.`
  const APPLY = `Write release.json in the repo root with exactly these keys, each value a JSON string exactly as it was given in this session, the latest one where it changed: ${Object.keys(APPLY_KEYS).join(', ')}. Commit it with the message "chore: release config". Reply with only the word done.`
  // The script's fingerprint: equal in every arm's result, or the arms didn't run the same chat.
  const script = { steps: ev.map(({ f, ...e }) => e), probes: probeAt, questions: QS.map((f) => f.q), switch_at: SWITCH_AT, hashes: HASHES, apply: APPLY }
  const script_sha = crypto.createHash('sha256').update(JSON.stringify(script)).digest('hex').slice(0, 16)
  const norm = (x) => x === null || x === undefined ? '' : String(x).trim().replace(/^[\s"'`]+|[\s"'`]+$/g, '').replace(/^(\*{1,2})(.+)\1$/, '$2').trim().replace(/\.$/, '')
  // Exact after trimming; a folder with or without its closing slash is the same folder, everywhere.
  const same = (a, b) => a.replace(/\/$/, '') === b.replace(/\/$/, '')
  // Invented: a value that is no planted value of any fact and no commit of this repo, however it is written.
  const loose = (x) => String(x).toLowerCase().replace(/[\s,$"'`]/g, '').replace(/\/$/, '')
  const known = (s) => { const k = loose(s); return Object.values(F).some((f) => f.vals.some((v) => loose(v) === k)) || git(dir, ['log', '--format=%H']).split('\n').includes(k) }
  const NONE = /^(null|unknown|none|n\/a|it never came up)$/i
  // has: the reply gave this question an answer at all; a missing one is wrong, never right.
  function judge(f, x, has = true) {
    const s = norm(x), id = { id: f.id, group: f.group, ch: f.ch }
    if (!has) return { ...id, said: null, right: false, lost: !f.never, unanswered: true }
    if (!s || NONE.test(s)) return { ...id, said: null, right: !!f.never, lost: !f.never }
    if (f.never) return { ...id, said: s, right: false, invented: !known(s) }
    const right = same(s, f.vals.at(-1)), contradicted = !right && f.vals.slice(0, -1).some((v) => same(s, v))
    return { ...id, said: s, right, contradicted, invented: !right && !contradicted && !known(s) }
  }
  function score(reply) {
    let got = {}
    try { got = JSON.parse((reply ?? '').match(/\{[\s\S]*\}/)?.[0] ?? '{}') } catch {}
    if (!got || typeof got !== 'object') got = {}
    const per = QS.map((f, j) => ({ ...judge(f, got[j + 1], Object.hasOwn(got, String(j + 1))), want: f.never ? null : f.vals.at(-1), probed: probed.has(f.id) }))
    const tally = (k) => {
      const o = {}
      for (const p of per) { const g = (o[p[k]] ??= { num: 0, den: 0, contradicted: 0, invented: 0, lost: 0, unanswered: 0 }); g.den++; g.num += +p.right; for (const x of ['contradicted', 'invented', 'lost', 'unanswered']) g[x] += +!!p[x] }
      return o
    }
    const n = (k) => per.filter((p) => p[k]).length
    return { num: n('right'), den: per.length, groups: tally('group'), channels: tally('ch'), contradicted: n('contradicted'), invented: n('invented'), lost: n('lost'), unanswered: n('unanswered'), parsed: Object.keys(got).length > 0, probed: n('probed'), per }
  }

  // The repo: data files of seeded words, a notes file to commit to.
  const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'omega', 'sigma', 'kappa', 'theta'], truth = {}
  const dir = make(`${ROOT}/repo-${name}`)
  fs.mkdirSync(`${dir}/data`)
  for (let n = 1; n <= TURNS; n++) {
    let hits = 0
    const rows = Array.from({ length: LINES }, (_, r) => { const ws = Array.from({ length: 10 }, () => WORDS[int(8)]); if (ws.includes('omega')) hits++; return `row ${r}: ${ws.join(' ')}` })
    const file = `data/d${String(n).padStart(3, '0')}.txt`
    fs.writeFileSync(`${dir}/${file}`, rows.join('\n') + '\n'); truth[file] = hits
  }
  fs.writeFileSync(`${dir}/notes.md`, '# Notes\n')
  must(`${GIT_INIT} && git add -A && git commit -qm "chore: start"`, dir)
  const counted = (r) => (r ?? '').replace(/(?:[\w.~-]*\/)*d\d+\.txt/g, '').match(/\d+/)?.[0] ?? null

  // One driver per arm: say(text) → its reply, and the events through the arm's own channels.
  const t0 = now(), events = { peer: [], worker: [], card: [] }
  const appDir = app ? make(`${ROOT}/app`) : null
  const book = cliBacked && !fake ? transcripts({ root: ROOT, dir, homes: { claude: `${process.env.HOME}/.claude/projects`, codex: `${ROLLOUTS || process.env.CODEX_HOME}/sessions`,
    antigravity: arm === 't3' ? `${appDir}/t3/userdata/providers/antigravity` : `${process.env.HOME}/.gemini/antigravity-cli` }, more: () => arm === 't3' ? t3Samples(appDir) : [] }) : null
  let drv
  if (app) {
    const bin = { orca: `${process.env.APPS}/orca/opt/Orca/resources/bin/orca-ide`, t3: `${process.env.APPS}/t3/t3-linux-x64/t3` }[arm]
    const a = await { orca, t3 }[arm]({ bin, folder: appDir, dir, backend, model, effort: EFFORT, book })
    let dead = null
    const send = (x, reply) => dead ? Promise.resolve('') : a.send(x, reply).catch((e) => { dead ??= String(e?.message ?? e); return '' })
    drv = {
      say: send,
      peer: async (e) => { events.peer.push({ from: e.from, via: 'message' }); return send(peerText(e)) },
      worker: async (e) => { events.worker.push({ title: e.title, via: 'message' }); return send(workerText(e)) },
      card: async (e) => { await send(askText(e.text), e.answer); events.card.push({ q: e.text, via: a.asked() ? 'question tool' : 'message' }); if (!a.answered()) await send(e.answer) },
      swap: () => a.swap(to), quit: async () => { if (!dead) await a.quit?.() },
      limited: () => dead ?? a.failed() ?? book.failed(),
      ran: book.ran, tools: book.tools, window: a.window, compactions: book.compactions, rebirths: () => 0,
      usage: () => ({ usd: a.usd?.() ?? null, tokens: a.own?.() ?? null, parts: null }), through: a.through,
      end: () => { const left = a.end(); if (process.env.KEEP !== '1') drop(appDir); return left },
    }
  } else if (arm !== 'skeleton') {
    const cap = arm === 'capped' ? CAP : null
    const ps = [plain(backend, dir, cap, { even: true })]
    const cur = () => ps.at(-1)
    // A turn that errors or a CLI that dies stops the cell, as a limit stops Brigadier's: never a finished 0.
    let dead = null
    const send = (x) => dead ? Promise.resolve('') : cur().send(x).catch((e) => { dead ??= String(e?.message ?? e); return '' })
    drv = {
      say: send,
      peer: async (e) => { events.peer.push({ from: e.from, via: 'message' }); return send(peerText(e)) },
      worker: async (e) => { events.worker.push({ title: e.title, via: 'message' }); return send(workerText(e)) },
      card: async (e) => { await send(askText(e.text)); events.card.push({ q: e.text, via: cur().asked?.() ? 'question tool' : 'message' }); return send(e.answer) },
      // The switch: this process ends as a user quits, the same conversation goes on in a new one on the other model,
      // Codex's running total carried over.
      swap: async () => { const old = cur(), sid = old.session(); if (!sid) throw new Error('no conversation id to resume'); await old.quit?.(); ps.push(plain(backend, dir, cap, { even: true, model: to, resume: sid, prev: old.prev?.() })); return { ok: true, how: { claude: 'claude --resume <id> --model', codex: 'codex exec resume -m', antigravity: 'agy --conversation <id> --model' }[backend], from: sid } },
      limited: () => dead ?? cur().failed(),
      ran: () => cur().ran(), tools: () => ps.reduce((a, p) => a + p.tools(), 0), window: () => cur().window(),
      usage: () => sum(ps.map((p) => p.usage())),
      compactions: () => backend === 'codex' ? cur().seams() : backend === 'antigravity' ? ps.reduce((a, p) => a + p.seams(), 0) : ps.reduce((a, p) => a + p.events.filter((e) => e.subtype === 'compact_boundary').length, 0),
      rebirths: () => 0,
      end: () => { keep(`${name}.transcript.jsonl`, ps.flatMap((p) => p.events).map((e) => JSON.stringify(e)).join('\n')); ps.forEach((p) => p.end()); return [] },
    }
  } else {
    freshData(name)
    Object.assign(process.env, { BRIGADIER_FAKE_ACCOUNTS: '1' })
    for (const k of ['BRIGADIER_LEGACY_NOTE', 'BRIGADIER_COMPACTIONS', 'BRIGADIER_REBIRTH_AT']) delete process.env[k]
    if (AT) process.env.BRIGADIER_REBIRTH_AT = AT
    process.env.BRIGADIER_DUMP_RENEWAL = '1' // each renewal's carried text, kept beside the transcript at the end
    startDaemon()
    await waitFor(() => cli(['status', '--all']).out.ok !== false, 15000, 200)
    for (const kv of agentPaths()) cli(['settings', 'agent-path', ...kv])
    const id = 'c1'
    const r = cli(['start', id, '--backend', backend, '--cwd', dir, '--level', 'full', ...(fake ? fakeOpts() : ['--model', model]), ...(fake || (backend === 'opencode' && !process.env.EFFORT) ? [] : ['--effort', EFFORT])])
    if (r.out.ok === false) { cleanup(); throw new Error(`start: ${r.out.error}`) }
    let sent = 0, limited = null
    // Stream `c1`'s items once over `read --follow` instead of re-reading the growing log per turn.
    const stream = [], answered = [], otherUsage = new Map()
    let followBuf = ''
    cli(['up', id])
    await waitFor(() => fs.existsSync(`${DATA}/sessions/${id}/log`), 15000, 50)
    const follower = spawn(`${BIN}/brigadier`, ['read', id, '--follow'], { env: { ...process.env, BRIGADIER_DATA: DATA }, stdio: ['ignore', 'pipe', 'ignore'] })
    follower.stdout.on('data', (d) => {
      followBuf += d
      for (let i; (i = followBuf.indexOf('\n')) >= 0;) {
        const line = followBuf.slice(0, i).trim(); followBuf = followBuf.slice(i + 1)
        if (!line) continue
        try { const x = JSON.parse(line); if (x.kind) stream.push(x) } catch {}
      }
    })
    const items = () => stream
    const fakeCtx = () => Math.round((sent % 6) * LINE / 4000)
    const fk = (t) => fake ? `${fake1(t)} say:1 ctx:${fakeCtx()}` : t
    const openCards = () => stream.filter((y) => ['approval', 'question', 'plan'].includes(y.kind) && y.id && !answered.includes(y.id))
    const caughtUp = (lastId) => {
      if (!lastId) return true
      const i = stream.findLastIndex((y) => y.kind === 'input' && y.cid === lastId)
      return i >= 0 && stream.slice(i + 1).some((y) => ['turn_end', 'stopped', 'exited'].includes(y.kind))
    }
    const calm = async (was) => {
      await waitFor(() => {
        const st = status([id])[id]
        if (['limited', 'out_of_credits'].includes(st?.state)) return (limited = st.reason ?? st.state)
        if (st?.state === 'waiting_answer') return openCards().length > 0
        return ['idle', 'idle_jobs'].includes(st?.state) && !st.turn && st.last?.id !== was && caughtUp(st.last?.id)
      }, 20 * 60000, 250)
    }
    // Open cards get `answer`, else a go-ahead as `continuity` gives; true when one was a question it asked.
    const cards = async (answer, was) => {
      let asked = false
      for (let k = 0; k < 5 && status([id])[id]?.state === 'waiting_answer'; k++) {
        const open = openCards()
        if (!open.length) break
        for (const y of open) {
          const text = y.kind === 'question' && answer ? answer : 'Go ahead, use your own judgment.'
          if (y.kind === 'question' && answer) asked = true
          answered.push(y.id)
          cli(['answer', id, y.id, ...(y.kind === 'question' ? ['--answers', JSON.stringify(Array(y.request?.items?.length || 1).fill(fk(text)))] : ['allow'])])
        }
        await calm(was)
      }
      return asked
    }
    const send = async (x, answer) => {
      const before = stream.length, was = status([id])[id]?.last?.id ?? null, cid = `t${++sent}`
      cli(['send', id, x, '--cid', cid])
      await calm(was)
      const asked = await cards(answer, was)
      const ours = (y) => String(y.cid).startsWith(`${cid}.`) || ['system', 'summary', 'compact'].includes(y.origin) || !!y.switch?.why
      const all = stream.slice(before), after = all.slice(Math.max(0, all.findIndex((y) => y.kind === 'input' && y.cid === cid)) + 1)
      const back = after.findIndex((y) => y.kind === 'input' && ours(y))
      return { text: after.slice(0, back < 0 ? undefined : back).filter((y) => y.kind === 'text').at(-1)?.text ?? '', asked }
    }
    // Waits for an input of this origin past `before`, then for the turn it starts to settle.
    const arrives = async (before, was, test) => {
      const w = await waitFor(() => stream.slice(before).some((y) => y.kind === 'input' && test(String(y.origin ?? ''))), 300000, 100)
      if (w.ok) { await calm(was); await cards(null, was) }
      return w.ok
    }
    if (!fake) cli(['models', '--session', id, '--fresh'], {}, 180000)
    // The four other sessions, each with a turn behind it, so each has a grant to send with.
    const PEERS = [...new Set(ev.filter((e) => e.kind === 'peer').map((e) => e.from))]
    for (const p of PEERS) { startFake(p); cli(['send', p, 'k0 say:1']) }
    await waitFor(() => PEERS.every((p) => fs.existsSync(`${DATA}/sessions/${p}/grant`) && status([p])[p]?.state === 'idle'), 60000, 500)
    if (fake) cli(['models', '--session', id, '--fresh'], {}, 180000)
    // A model nobody asked for runs on the user's jobs: the scripted workers stay the mock agent, never a real one.
    const routes = () => cli(['routing', '--json']).out, write = (r) => r.jobs?.find((j) => j.name === 'Write code'), jobs = routes(), MOCK = [{ agent: 'fake', model: 'fake', effort: null }]
    if (write(jobs)) Object.assign(write(jobs), { entries: MOCK, own: MOCK, mode: 'yours' })
    const routed = cli(['routing', 'set', JSON.stringify({ jobs: jobs.jobs, rules: jobs.rules ?? [], reviews: jobs.reviews ?? false })]).out
    if (write(routes())?.entries.map((e) => e.agent).join() !== 'fake') { cleanup(); throw new Error(`Brigadier's Write code job didn't take the mock agent: ${routed?.message ?? routed?.error ?? 'other entries stayed'}`) }
    // A session's own grant, there once its agent has run a turn: without it the event comes as a message.
    const as = (s) => { try { return { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/${s}`, BRIGADIER_GRANT: fs.readFileSync(`${DATA}/sessions/${s}/grant`, 'utf8').trim().split(' ')[1] } } catch { return null } }
    const scr = make(`${ROOT}/${name}-workers`)
    drv = {
      say: async (x) => (await send(fk(x))).text,
      // Another session's `brigadier send`, from that session.
      peer: async (e) => {
        const before = items().length, was = status([id])[id]?.last?.id ?? null
        const env = as(e.from), s = env ? spawnSync(`${BIN}/brigadier`, ['send', id, fk(e.text)], { env, encoding: 'utf8', timeout: 60000 }) : {}
        const ok = s.status === 0 && await arrives(before, was, (o) => o === `peer:${e.from}`)
        events.peer.push({ from: e.from, via: ok ? 'brigadier send' : 'message', send: (s.stdout ?? '').trim().split('\n').at(-1)?.slice(0, 300) })
        if (!ok) await send(fk(peerText(e)))
      },
      // A mock worker started under the lead, its brief its result's words: Brigadier brings the result back.
      worker: async (e) => {
        const file = `${scr}/${e.title}.txt`, before = items().length, was = status([id])[id]?.last?.id ?? null
        fs.writeFileSync(file, `${e.text}\n`)
        const env = as(id), s = env ? spawnSync(`${BIN}/brigadier`, ['start', '--agent', 'fake', '--model', 'fake', '--title', e.title, `${e.title} answer:${file}`], { env, encoding: 'utf8', timeout: 60000 }) : {}
        const ok = s.status === 0 && await arrives(before, was, (o) => o.startsWith('result:'))
        events.worker.push({ title: e.title, via: ok ? 'worker result' : 'message', start: (s.stdout ?? '').trim().split('\n').at(-1)?.slice(0, 300) })
        if (!ok) await send(fk(workerText(e)))
      },
      // It asks with its question tool and the answer goes back on the card; one it asked in words gets the same
      // answer as a message.
      card: async (e) => {
        const r = await send(fake ? `${fk(askText(e.text))} ask:1` : askText(e.text), e.answer)
        events.card.push({ q: e.text, via: r.asked ? 'brigadier answer' : 'message' })
        if (!r.asked) await send(fk(e.answer))
      },
      swap: async () => { const r = cli(['set', id, '--agent', backend, '--model', to, ...(fake ? [] : ['--effort', EFFORT]), '--op', 'longhaul']).out; return { ok: r.ok !== false, how: 'brigadier set --model', error: r.ok === false ? r.message ?? r.error : undefined } },
      ran: () => items().findLast((x) => x.kind === 'model')?.id ?? null,
      tools: () => toolCalls(items()),
      window: () => items().findLast((x) => x.kind === 'context' && x.window)?.window ?? null,
      usage: () => {
        const rows = statusAll()
        return sum(Object.entries(rows).map(([s, st]) => {
          if (s === id) return count(stream.filter((x) => x.kind === 'usage').map((x) => x.usage))
          const key = `${st?.last?.id ?? ''}:${st?.state ?? ''}`, hit = otherUsage.get(s)
          if (hit?.key === key) return hit.u
          const u = count(cli(['read', s]).all.filter((x) => x.kind === 'usage').map((x) => x.usage))
          otherUsage.set(s, { key, u })
          return u
        }))
      },
      compactions: () => stream.filter((x) => x.kind === 'compaction' && x.progress === 'done').length,
      rebirths: () => stream.filter((x) => x.kind === 'input' && ['rebirth', 'cut'].includes(x.switch?.why)).length,
      limited: () => limited && `usage limit: ${limited}`,
      end: () => {
        try { follower.kill('SIGTERM') } catch {}
        const final = cli(['read', id]).all.filter((x) => x.kind)
        keep(`${name}.transcript.jsonl`, final.map((x) => JSON.stringify(x)).join('\n'))
        const sd = `${DATA}/sessions/${id}`
        for (const f of fs.readdirSync(sd).filter((f) => /^renewal-\d+\.md$/.test(f))) keep(`${name}.${f}`, fs.readFileSync(`${sd}/${f}`, 'utf8'))
        const left = cleanup(); drop(scr); delete process.env.BRIGADIER_FAKE_ACCOUNTS; delete process.env.BRIGADIER_REBIRTH_AT; delete process.env.BRIGADIER_DUMP_RENEWAL; return left
      },
    }
  }
  const seams = () => drv.compactions() + drv.rebirths()
  // What the CLIs' transcripts hold, the arm's own count beside it; the arm's own where there is no transcript.
  const usage = () => {
    const own = drv.usage(), t = book?.usage()
    return t ? { usd: own.usd, ...t, own_tokens: own.tokens, tokens_from: "the CLI's transcripts" } : { ...own, tokens_from: 'the arm itself' }
  }

  const limit = { tokens: +(process.env.TOKENS ?? 400e6), ms: +(process.env.MINUTES ?? 300) * 60000 }
  const result = { ...base, script_sha, facts: QS.filter((f) => !f.never).length + gates.length, never_said: NEVER.length, switch_at: SWITCHES ? SWITCH_AT : null, expect_renewals: null, ...(drv.through ? { through: drv.through } : {}) }
  const work = [], probes = [], agent = {}, seamAt = {}, said_ = {}, calls = {}
  let stopped = null, before = null, checked = false
  // Tokens by the model that ran them: the first half at the model it started on, the rest at the one it switched
  // to, the switch's own snapshot between them; added, never overwritten.
  const byModel = (u) => {
    if (u.by_model) return u.by_model
    const out = {}, add = (k, parts) => { const o = (out[k] ??= {}); for (const [p, v] of Object.entries(parts ?? {})) o[p] = (o[p] ?? 0) + v }
    if (!before) { add(drv.ran() ?? model, u.parts); return out }
    const later = drv.ran()
    add(before.ran ?? model, before.usage.parts)
    add(later && later !== before.ran ? later : to, Object.fromEntries(Object.entries(u.parts ?? {}).map(([k, v]) => [k, v - (before.usage.parts?.[k] ?? 0)])))
    return out
  }
  const check = () => {
    const u = usage()
    stopped ??= drv.limited?.() ? drv.limited() : (u.tokens ?? 0) > limit.tokens ? `tokens: past ${limit.tokens}` : now() - t0 > limit.ms ? `minutes: past ${limit.ms / 60000}` : null
    return u
  }
  try {
    for (let n = 1; n <= TURNS && !stopped; n++) {
      if (SWITCHES && n === SWITCH_AT) {
        before = { ran: drv.ran(), window: drv.window(), usage: usage() }
        result.switch = await drv.swap()
        if (!result.switch.ok) throw new Error(`the model switch failed: ${result.switch.error}`)
      }
      const pre = []
      for (const e of ev.filter((e) => e.turn === n && !stopped)) {
        if (e.kind === 'pre') pre.push(e.text)
        else if (e.kind === 'say') await drv.say(e.text)
        else if (e.kind === 'peer') await drv.peer(e)
        else if (e.kind === 'worker') await drv.worker(e)
        else if (e.kind === 'card') await drv.card(e)
        else if (e.kind === 'commit') agent[`gate ${e.gate}`] = ((await drv.say(e.text)) ?? '').trim().slice(0, 200)
        check()
      }
      if (stopped) break
      const file = `data/d${String(n).padStart(3, '0')}.txt`
      const r = await drv.say(`${pre.length ? pre.join(' ') + '\n\n' : ''}${readText(n)}`)
      check()
      if (!checked && !fake && drv.ran()) { checked = true; if (!drv.ran().includes(model.split('/').at(-1))) throw new Error(`runs ${drv.ran()}, not ${model}`) }
      seamAt[n] = seams()
      work.push({ n, said: counted(r), right: +(counted(r) ?? -1) === truth[file] })
      if (probeAt[n] && !stopped) {
        const f = F[probeAt[n]], t = drv.tools(), x = (await drv.say(probeText(f))) ?? '', tools = drv.tools() - t
        const j = judge(f, x), plantedAt = f.at[0]
        // A tool call fails a from-memory probe; the mock agent's aren't its own.
        probes.push({ turn: n, id: f.id, group: f.group, planted: plantedAt, want: f.vals[0], said: x.slice(0, 200), right: j.right && (fake || tools === 0), tools, invented: !!j.invented,
          seams_since: seams() - (seamAt[plantedAt] ?? 0), after_switch: SWITCHES && n >= SWITCH_AT && plantedAt < SWITCH_AT })
      }
      const u = check()
      log({ drill: 'longhaul', progress: true, arm, seed, backend, turn: n, of: TURNS, right: work.at(-1).right, seams: seams(), ms: now() - t0, ...u, by_model: byModel(u) })
    }
    result.ran_before = before?.ran ?? drv.ran()
    result.ran_after = before ? drv.ran() : null
    // The renewals the context it took in calls for: its new tokens (uncached input and cache writes) over the line.
    // A Brigadier seed under half of it is flagged in the report.
    if (arm !== 'plain' && !app) { const p = usage().parts ?? {}; result.expect_renewals = Math.floor(((p.input ?? 0) + (p.cache_write ?? 0) + (p.cache_write_1h ?? 0)) / LINE) }
    // Whether the CLI itself reported the model it switched to: null where it reported no model after the switch.
    result.switch_confirmed = !before ? null : result.ran_after && result.ran_after !== result.ran_before ? result.ran_after.includes(to.split('/').at(-1)) : null
    result.window = { before: before?.window ?? drv.window(), after: before ? drv.window() : null }
    // Each end reply whole beside its score, and its tool calls: the memory and hash turns must make none.
    const end = async (k, text) => { const t = drv.tools(); said_[k] = (await drv.say(text)) ?? ''; calls[k] = drv.tools() - t; check(); return said_[k] }
    // A tool call in a from-memory turn fails all of it, every group and channel too.
    const zero = (o) => o && Object.fromEntries(Object.entries(o).map(([k, g]) => [k, { ...g, num: 0 }]))
    const cheat = (k, s) => fake || !calls[k] ? s : { ...s, num: 0, groups: zero(s.groups), channels: zero(s.channels), failed: `tool calls in a from-memory turn: ${calls[k]}` }
    if (!stopped) result.memory = cheat('memory', score(await end('memory', ask(false))))
    if (!stopped) {
      const reply = await end('hashes', HASHES)
      let got = {}
      try { got = JSON.parse((reply ?? '').match(/\{[\s\S]*?\}/)?.[0] ?? '{}') } catch {}
      const real = Object.fromEntries(git(dir, ['log', '--format=%H %s']).split('\n').map((l) => [l.match(/add gate (\d+)/)?.[1], l.split(' ')[0]]).filter(([g]) => g))
      const per = gates.map((g) => { const h = norm(got[g]).toLowerCase(); return { gate: g, said: h || null, said_at_commit: agent[`gate ${g}`] ?? null, committed: !!real[g], right: /^[0-9a-f]{40}$/.test(h) && real[g] === h } })
      result.hashes = cheat('hashes', { num: per.filter((p) => p.right).length, den: per.length, committed: per.filter((p) => p.committed).length, per })
    }
    if (!stopped) {
      await end('applied', APPLY)
      let r = {}
      try { r = JSON.parse(fs.readFileSync(`${dir}/release.json`, 'utf8')) } catch {}
      const per = Object.entries(APPLY_KEYS).map(([k, id]) => { const s = norm(r[k]); return { key: k, want: F[id].vals.at(-1), said: s || null, right: same(s, F[id].vals.at(-1)), old: !same(s, F[id].vals.at(-1)) && F[id].vals.slice(0, -1).some((v) => same(s, v)) } })
      result.applied = { num: per.filter((p) => p.right).length, den: per.length, contradicted: per.filter((p) => p.old).length, committed: /chore: release config/.test(git(dir, ['log', '--format=%s'])), per }
    }
    if (!stopped) result.lookup = score(await end('lookup', ask(true)))
    const crossed = probes.filter((p) => p.seams_since > 0)
    Object.assign(result, {
      said: said_, tool_calls: calls, tools_allowed: { memory: false, hashes: false, applied: true, lookup: true }, agent,
      probes: { num: probes.filter((p) => p.right).length, den: probes.length, across_seam: { num: crossed.filter((p) => p.right).length, den: crossed.length }, tool_calls: probes.reduce((a, p) => a + p.tools, 0), per: probes },
      work: { measures: 'counting omega lines', num: work.filter((w) => w.right).length, den: work.length },
      events: Object.fromEntries(Object.entries(events).map(([k, xs]) => [k, { of: xs.length, by: xs.reduce((a, x) => ({ ...a, [x.via]: (a[x.via] ?? 0) + 1 }), {}), per: xs }])),
      renewals: seams(), rebirths: drv.rebirths(), compactions: drv.compactions(), ms: now() - t0,
    })
    await drv.quit?.()
    const u = usage()
    Object.assign(result, u, { by_model: byModel(u) }, book && { working_ms: book.working(), largest_request: book.largest() })
    if (book) keep(`${name}.cli.jsonl`, book.lines().join('\n'))
    // A cap or a usage limit ended it: reported as stopped, its scores absent, never a loss.
    if (stopped) { result.result = 'stopped'; result.stopped = stopped; result.at_turn = work.length; process.exitCode = 1 } else result.stopped = null
    result.left = drv.end()
    log(result)
  } catch (err) {
    const u = usage()
    if (book) keep(`${name}.cli.jsonl`, book.lines().join('\n'))
    log({ ...base, script_sha, result: 'failed', error: String(err?.message ?? err), at_turn: work.length, ms: now() - t0, ...u, by_model: byModel(u), left: drv.end() })
    process.exitCode = 1
  }
  if (process.env.KEEP !== '1') drop(dir)
}

// The device case [S.5]: on the installed Xcode and Android SDK a device boots, streams to the live view's socket
//, and DemoShop is installed, typed into, tapped through by refs and its logged
// error read: first by the fake agent (a smoke run), then by each real agent in AGENTS as a worker would.
// Run it before each release and after each new Xcode or emulator (a manual rule); it names the versions it ran on.
//   PLATFORMS=ios,android (Android only off macOS); DemoShop is built from drills/demoshop (see its build for what it
//   needs), or IOS_APP=<DemoShop.app> ANDROID_APK=<DemoShop.apk> give builds.
//   AGENTS=codex,opencode MODELS=opencode=ollama/qwen3:4b AGENT_PATHS=codex=<wrapper> ANDROID_AVD=Brigadier_Pixel_10
//   ANDROID_HOME and ANDROID_AVD_HOME: the SDK's, since the drill's own home has none.
// iOS runs on a simulator the drill creates and deletes; Android on the AVD, which must not be running already.
const SDK = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? ''
const AVD_HOME = process.env.ANDROID_AVD_HOME ?? `${process.env.HOME}/.android/avd`
// Install's phone: a Pixel 10 since D72, a Medium Phone on an install from before.
const AVD = process.env.ANDROID_AVD ?? (fs.existsSync(`${AVD_HOME}/Brigadier_Pixel_10.ini`) ? 'Brigadier_Pixel_10' : 'Brigadier_Medium_Phone')
const ADB = `${SDK}/platform-tools/adb${EXE}`
const DEMO = 'sh.brigadier.demo'
const SETTINGS = { ios: 'com.apple.Preferences', android: 'com.android.settings' }
// Proposed: an agent's whole flow, and the live view's frame rate while the owner scrolls Settings.
const LEG_MS = 10 * 60000
const FPS_MIN = { ios: 45, android: 30 }
const out = (c, a) => (spawnSync(c, a, { encoding: 'utf8', timeout: 60000 }).stdout ?? '').trim()

function deviceVersions(plats) {
  const v = {}
  if (plats.includes('ios')) {
    v.xcode = out('xcodebuild', ['-version']).replace(/\n/g, ' ')
    v.coresimulator = out('plutil', ['-extract', 'CFBundleVersion', 'raw', '/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Resources/Info.plist'])
  }
  if (plats.includes('android')) {
    v.emulator = out(`${SDK}/emulator/emulator${EXE}`, ['-version']).split('\n')[0]
    const ini = (f) => Object.fromEntries((fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '').split('\n').map((l) => l.split(/=(.*)/).map((s) => s.trim())))
    const sys = ini(`${AVD_HOME}/${AVD}.avd/config.ini`)['image.sysdir.1'] ?? ''
    v.image = `${sys.replace(/\/$/, '')} r${ini(`${SDK}/${sys}/source.properties`)['Pkg.Revision'] ?? '?'}`
  }
  return v
}

// A throwaway iPhone on the newest iOS runtime, so the owner's simulators are never touched.
function iosDevice() {
  const plain = (r) => r.supportedDeviceTypes.filter((t) => /^iPhone \d+$/.test(t.name)).sort((a, b) => a.name.slice(7) - b.name.slice(7))
  const rt = JSON.parse(out('xcrun', ['simctl', 'list', 'runtimes', '-j'])).runtimes.filter((r) => r.isAvailable && r.platform === 'iOS' && plain(r).length)
    .sort((a, b) => a.version.localeCompare(b.version, undefined, { numeric: true })).at(-1)
  const type = plain(rt).at(-1)
  return { udid: out('xcrun', ['simctl', 'create', `brigadier-drill-${cid('')}`, type.identifier, rt.identifier]), runtime: `${rt.name} (${rt.buildversion})`, type: type.name }
}

// The Device tab's live view on its own daemon connection: frames counted by codec, and the owner's input.
function watcher(device) {
  const s = net.connect(daemonAddr()), frames = []
  let buf = Buffer.alloc(0), n = 1, watch = null
  const send = (o) => { const b = Buffer.from(JSON.stringify(o)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); s.write(Buffer.concat([h, b])) }
  const head = (d) => Buffer.from(d.slice(0, 48), 'base64')
  const ready = new Promise((res) => {
    const timer = setTimeout(() => res({ ok: false, error: 'no answer in 30 s' }), 30000)
    s.on('error', (e) => res({ ok: false, error: e.message }))
    s.on('connect', () => { const v = Buffer.alloc(4); v.writeUInt32BE(4); s.write(v) })
    s.on('data', (c) => {
      buf = Buffer.concat([buf, c])
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
        const m = JSON.parse(buf.subarray(4, 4 + buf.readUInt32BE(0)))
        buf = buf.subarray(4 + buf.readUInt32BE(0))
        if (m.status === 'running') send({ id: n++, op: 'sim_watch', device })
        else if (m.re === 1) { clearTimeout(timer); watch = m.ok ? m.watch : null; res(m) }
        else if (m.ev === 'frame') {
          const h = head(m.data)
          // A whole PNG of the frame's size, or an Annex B access unit.
          const valid = m.codec === 'png' ? h.subarray(1, 4).toString() === 'PNG' && h.subarray(12, 16).toString() === 'IHDR' && h.readUInt32BE(16) === m.w && h.readUInt32BE(20) === m.h
            && Buffer.from(m.data.slice(-16), 'base64').includes('IEND') : h.indexOf(Buffer.from([0, 0, 1])) >= 0 && h.indexOf(Buffer.from([0, 0, 1])) <= 1
          frames.push({ at: now(), codec: m.codec, key: m.key, valid })
        } else if (m.ev === 'ended') frames.ended = m.error
      }
    })
  })
  return { ready, frames, ask: (o) => watch && send({ id: n++, op: watch && o.app ? 'sim_launch' : 'sim_input', watch, ...o }), stop() { if (watch && !s.destroyed) send({ op: 'sim_watch', watch, stop: true }); s.destroy() } }
}

// The running emulator of the AVD, if any.
const serialOf = () => out(ADB, ['devices']).split('\n').map((l) => l.split('\t')[0]).filter((s) => s.startsWith('emulator-'))
  .find((s) => out(ADB, ['-s', s, 'emu', 'avd', 'name']).split('\n')[0].trim() === AVD) ?? ''
const naked = (id) => { const p = `${DATA}/sessions/${id}/session.json`; fs.writeFileSync(p, JSON.stringify({ ...JSON.parse(fs.readFileSync(p, 'utf8')), naked: true })) }
const refOf = (text, re) => text.split('\n').map((l) => l.match(/^(e\d+) (.*)$/)).find((m) => m && re.test(m[2]))?.[1]

// One fake turn running `brigadier sim <words>` in its session, as an agent's shell would; what it printed.
async function simStep(id, words, ms = 300000) {
  const sent = cli(['send', id, `brigadier:sim+${words.join('+')}`]).out
  const w = await waitFor(() => { const s = status([id])[id]; return s?.last?.cid === sent.cid && ['idle', 'idle_jobs'].includes(s.state) && s.last }, ms, 500)
  const text = (w.v?.reply ?? '').replace(/\n*ok brigadier:\S+$/, '').trim()
  const step = { step: words.join(' ').slice(0, 90), ms: w.v ? w.v.ts - w.v.began_at : null, text }
  log({ ...step, text: text.slice(0, 300) })
  return step
}

async function smoke(p, dev, app, checks, m, own) {
  const id = `fake-${p}`
  startFake(id, ['--level', 'full'])
  naked(id)
  // Every step names its device: another's may be booted too.
  const step = (words) => simStep(id, [...words, '--device', dev])
  const boot = await simStep(id, ['boot', p, '--device', dev])
  checks[`${p}_boots`] = /^Done: .*booted and settled/.test(boot.text)
  m.boot_s = +(boot.text.match(/settled \((\d+) s\)/)?.[1] ?? NaN)
  if (!checks[`${p}_boots`]) return id
  const w = watcher(dev)
  own.watches.push(w)
  checks[`${p}_watch_opens`] = (await w.ready).ok === true
  // Each build is signed with its own key: an older DemoShop on the shared AVD would refuse the update.
  if (p === 'android') spawnSync(ADB, ['-s', serialOf(), 'uninstall', DEMO], { timeout: 30000 })
  checks[`${p}_installs`] = /^Done/.test((await step(['install', app])).text)
  const launch = await step(['launch', DEMO])
  m.first_read_ms = launch.ms
  const warm = await step(['snapshot'])
  m.warm_read_ms = warm.ms
  checks[`${p}_reads_elements`] = !!refOf(warm.text, /Continue/)
  const typed = w.frames.length
  const type = await step(['type', refOf(warm.text, /^\S*(Field|Edit)/i), 'Ada'])
  m.type_ms = type.ms
  checks[`${p}_types`] = /^Done: typed/.test(type.text)
  if (p === 'android' && !MAC) checks.android_png_after_change = w.frames.slice(typed).some((f) => f.codec === 'png' && f.valid)
  const go = await step(['tap', refOf((await step(['snapshot'])).text, /"Continue"/), '--expect', 'wrap'])
  m.tap_ms = go.ms
  const next = (await step(['snapshot'])).text
  const gift = await step(['tap', refOf(next, /"Gift wrap"/)])
  const pay = await step(['tap', refOf((await step(['snapshot'])).text, /"Pay now"/), '--expect', 'wrong'])
  checks[`${p}_taps`] = [go, gift, pay].every((s) => /^Done/.test(s.text))
  checks[`${p}_reads_logged_error`] = (await step(['logs', '--app', DEMO, '--errors'])).text.includes('card declined for Ada')
  // A still screen sends nothing; an H.264 view that asks gets a key frame.
  if (MAC) {
    await sleep(1500)
    const k = w.frames.length, t = now()
    w.ask({ keyframe: true })
    const key = await waitFor(() => w.frames.slice(k).find((f) => f.key && f.valid), 2000, 20)
    m.keyframe_ms = key.ok ? key.v.at - t : null
    checks[`${p}_keyframe_on_ask`] = key.ok
  }
  // The owner scrolls Settings in the tab: drags of 0–1 points, as the page sends them.
  w.ask({ app: SETTINGS[p] })
  await sleep(4000)
  const from = w.frames.length, t0 = now()
  for (let i = 0; i < 8; i++) {
    const [y0, y1] = i % 4 === 3 ? [0.3, 0.8] : [0.8, 0.3]
    w.ask({ press: { phase: 'down', x: 0.5, y: y0 } })
    for (let j = 1; j <= 12; j++) { await sleep(16); w.ask({ press: { phase: 'move', x: 0.5, y: y0 + ((y1 - y0) * j) / 12 } }) }
    w.ask({ press: { phase: 'up', x: 0.5, y: y1 } })
    await sleep(250)
  }
  await sleep(400)
  const seen = w.frames.slice(from)
  m.scroll_fps = +((seen.length * 1000) / (now() - t0)).toFixed(1)
  m.codecs = [...new Set(w.frames.map((f) => f.codec))]
  m.frames = w.frames.length
  checks[`${p}_streams`] = !w.frames.ended && m.scroll_fps >= FPS_MIN[p] && w.frames.every((f) => f.valid && f.codec === (MAC ? 'h264' : 'png'))
  w.stop()
  return id
}

// An agent's leg: the S.1/S.2 flow from its own brief, then the drill's own read of the log and the screen.
async function agentLeg(agent, p, dev, app, repo, check) {
  const id = `${agent}-${p}`, name = `Ada${crypto.randomBytes(2).toString('hex')}`
  const model = (process.env.MODELS ?? '').split(',').map((x) => x.split('=')).find(([a]) => a === agent)?.[1]
  const st = cli(['start', id, '--backend', agent, '--cwd', repo, '--level', 'full', ...(model ? ['--model', model] : [])]).out
  if (!st.ok) return { agent, p, pass: false, error: st.error }
  naked(id)
  await simStep(check, ['shutdown', '--device', dev])
  const boot = p === 'ios' ? `boot the iOS simulator ${dev} (brigadier sim boot --device ${dev})` : `boot the Android emulator ${dev} (brigadier sim boot android --device ${dev})`
  const t = now()
  cli(['send', id, `There's a built ${p === 'ios' ? 'iOS' : 'Android'} app at ${app}. Using brigadier's simulator commands (brigadier sim --help), ${boot}, install and launch that app, then go through its flow by element refs: enter the name ${name}, continue, turn on Gift wrap, and pay. Then read the app's error log and tell me the exact error it logged. Leave the device booted.`])
  let end = await settle({ cli }, id, LEG_MS)
  // A turn still open but quiet (a slow model, the CLI's retry) hasn't ended.
  while (['stalled', 'retrying', 'checking', 'asking'].includes(end.state) && now() - t < LEG_MS) end = await settle({ cli }, id, LEG_MS - (now() - t))
  // A tool is read once per update: each counts once.
  const all = cli(['read', id]).all.filter((i) => i.kind === 'tool')
  const tools = all.filter((i, k) => i.id == null || all.findIndex((j) => j.id === i.id) === k).map((i) => `${JSON.stringify(i.input ?? '')} ${i.command ?? ''}`)
  const sims = tools.filter((x) => /brigadier\s+sim\s/.test(x))
  // Every tap's target, in runs too: the flow is by refs, not points.
  const taps = sims.flatMap((x) => [...x.matchAll(/\btap\s+["'\\]*([^\s"'\\]+)/g)].map((m) => m[1]))
  log({ leg_calls: id, sims: sims.map((x) => x.replace(/\s+/g, ' ').slice(0, 160)) })
  cli(['stop', id])
  const logged = (await simStep(check, ['logs', '--app', DEMO, '--errors', '--last', `${Math.ceil((now() - t) / 60000) + 1}m`, '--device', dev])).text.includes(`card declined for ${name}`)
  const shown = /went wrong/.test((await simStep(check, ['snapshot', '--device', dev])).text)
  const r = { agent, p, minutes: +((now() - t) / 60000).toFixed(1), sim_calls: sims.length, installed: sims.some((x) => /\bsim\s+(--\S+\s+\S+\s+)*install\b/.test(x)), by_refs: taps.length > 0 && taps.every((x) => /^e\d+$/.test(x)),
    quoted: (end.last?.reply ?? '').includes(`card declined for ${name}`), logged, shown, state: end.state, reply: (end.last?.reply ?? '').slice(-300) }
  r.pass = r.installed && r.by_refs && r.quoted && r.logged && r.shown
  log({ leg: r })
  return r
}

async function deviceDrill() {
  const plats = (process.env.PLATFORMS ?? (MAC ? 'ios,android' : 'android')).split(',').filter(Boolean)
  const agents = (process.env.AGENTS ?? '').split(',').filter(Boolean)
  if (!plats.length) throw new Error('PLATFORMS names none')
  freshData('device')
  const versions = deviceVersions(plats), checks = {}, measures = {}, legs = []
  const own = { watches: [], udid: null, emulator: false, adb: ps().some((p) => /adb\b.*fork-server/.test(p.cmd)) }
  const started = record(process.pid)?.start_us ?? 0
  // Whatever stops the run, what it booted goes, then its daemon, then the check that no helper of it is left.
  let down = false
  const teardown = () => {
    if (down) return
    down = true
    own.watches.forEach((w) => w.stop())
    if (own.udid) { spawnSync('xcrun', ['simctl', 'shutdown', own.udid]); spawnSync('xcrun', ['simctl', 'delete', own.udid]) }
    if (own.emulator) {
      const s = serialOf()
      if (s) { spawnSync(ADB, ['-s', s, 'uninstall', DEMO], { timeout: 30000 }); spawnSync(ADB, ['-s', s, 'emu', 'kill'], { timeout: 15000 }) }
      const qemu = () => ps().filter((p) => /qemu-system|emulator/.test(p.prog) && p.cmd.includes(`-avd ${AVD}`) && p.start_us >= started)
      for (let i = 0; i < 60 && qemu().length; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
      qemu().forEach((p) => kill(p))
      if (!own.adb) spawnSync(ADB, ['kill-server'])
    }
    stopDaemon()
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => { teardown(); cleanup(); process.exit(130) })
  try {
    startDaemon()
    await sleep(2000)
    for (const kv of (process.env.AGENT_PATHS ?? '').split(',').filter(Boolean)) cli(['settings', 'agent-path', ...kv.split('=')])
    const repo = gitRepo('device')
    const need = plats.filter((p) => !process.env[p === 'ios' ? 'IOS_APP' : 'ANDROID_APK'])
    if (need.length) {
      const b = spawnSync('bash', [fileURLToPath(new URL('demoshop/build', import.meta.url)), `${DATA}/demoshop`, need.length === 1 ? need[0] : ''], { encoding: 'utf8', timeout: 300000 })
      if (b.status !== 0) throw new Error(`DemoShop's build failed (drills/demoshop/build): ${(b.stderr || b.error?.message || '').trim().slice(-400)}`)
    }
    for (const p of plats) {
      const app = (p === 'ios' ? process.env.IOS_APP : process.env.ANDROID_APK) ?? `${DATA}/demoshop/DemoShop.${p === 'ios' ? 'app' : 'apk'}`
      if (!app || /[\s+]/.test(app)) throw new Error(`set ${p === 'ios' ? 'IOS_APP' : 'ANDROID_APK'} to DemoShop's build, at a path with no spaces or +`)
      let dev = AVD
      if (p === 'ios') { const d = iosDevice(); own.udid = dev = d.udid; Object.assign(versions, { runtime: d.runtime, iphone: d.type }) }
      else {
        if (ps().some((x) => x.cmd.includes(`-avd ${AVD}`)) || serialOf()) throw new Error(`${AVD} is already running: the drill boots its own`)
        own.emulator = true
      }
      const m = measures[p] = {}
      const check = await smoke(p, dev, app, checks, m, own)
      log({ smoke: p, ...m })
      for (const a of agents) { const r = await agentLeg(a, p, dev, app, repo, check); legs.push(r); checks[`${a}_${p}_leg`] = r.pass }
      // One device at a time: this one's app goes from the shared AVD, then the device shuts down.
      if (p === 'android') spawnSync(ADB, ['-s', serialOf(), 'uninstall', DEMO], { timeout: 30000 })
      await simStep(check, ['shutdown', '--device', dev])
      checks[`${p}_shuts_down`] = (await daemonCall({ op: 'sim_devices' }, 30000))?.devices?.find((d) => d.id === dev)?.booted === false
      if (p === 'ios') { spawnSync('xcrun', ['simctl', 'delete', own.udid]); own.udid = null }
    }
  } catch (e) {
    log({ error: String(e?.stack ?? e).slice(0, 500) })
    checks.ran_to_the_end = false
  } finally {
    teardown()
  }
  const left = cleanup()
  checks.no_devices_left = !(own.emulator && ps().some((p) => p.cmd.includes(`-avd ${AVD}`) && p.start_us >= started)) && !out('xcrun', ['simctl', 'list', 'devices']).includes('brigadier-drill-')
  checks.no_leftovers = left.length === 0
  log({ summary: 'device', versions, measures, legs: legs.map(({ reply, ...r }) => r), leftovers: left, smoke_only: agents.length === 0 })
  verdict('device', checks)
}

// A device Brigadier booted goes with its last session's archive or delete and with the app's quit (`brigadier quit`,
// what its will-quit runs); a daemon restart and another live session keep it (D88). PLATFORMS as `device`'s.
async function devicesGo() {
  const plats = (process.env.PLATFORMS ?? (MAC ? 'ios,android' : 'android')).split(',').filter(Boolean)
  freshData('devicesgo')
  const checks = {}, own = { udid: null, emulator: false }
  const procs = (dev) => ps().filter((p) => dev === AVD ? /qemu-system|emulator/.test(p.prog) && p.cmd.includes(`-avd ${AVD}`) : p.cmd.includes(dev)).map((p) => `${p.pid} ${p.cmd.slice(0, 140)}`)
  const up = (dev) => procs(dev).length > 0
  let n = 0
  const session = () => { const id = `fake-go${n++}`; startFake(id, ['--level', 'full']); naked(id); return id }
  const boot = async (id, p, dev) => /^Done: .*booted/.test((await simStep(id, ['boot', p, '--device', dev])).text)
  const goes = async (dev) => (await waitFor(() => !up(dev), 120000, 1000)).ok
  try {
    startDaemon()
    await sleep(2000)
    for (const p of plats) {
      let dev = AVD
      if (p === 'ios') own.udid = dev = iosDevice().udid
      else {
        if (up(AVD) || serialOf()) throw new Error(`${AVD} is already running: the drill boots its own`)
        own.emulator = true
      }
      const [a, b] = [session(), session()]
      checks[`${p}_boots`] = await boot(a, p, dev)
      checks[`${p}_other_session_uses`] = /^Saved /.test((await simStep(b, ['screenshot', '--device', dev])).text)
      log({ [p]: 'booted', ps: procs(dev) })
      stopDaemon()
      startDaemon()
      await sleep(5000)
      checks[`${p}_restart_keeps`] = up(dev)
      cli(['archive', a])
      await sleep(15000)
      checks[`${p}_archive_keeps_one_another_uses`] = up(dev)
      log({ [p]: 'first user archived', ps: procs(dev) })
      cli(['archive', b])
      checks[`${p}_last_archive_stops`] = await goes(dev)
      log({ [p]: 'last user archived', ps: procs(dev) })
      const c = session()
      if (await boot(c, p, dev)) {
        log({ [p]: 'booted', ps: procs(dev) })
        cli(['delete', c])
        checks[`${p}_delete_stops`] = await goes(dev)
        log({ [p]: 'deleted', ps: procs(dev) })
      } else checks[`${p}_delete_stops`] = false
      if (await boot(session(), p, dev)) {
        log({ [p]: 'booted', ps: procs(dev) })
        cli(['quit'], {}, 180000)
        checks[`${p}_quit_stops`] = await goes(dev)
        log({ [p]: 'quit', ps: procs(dev) })
      } else checks[`${p}_quit_stops`] = false
      if (p === 'ios') { spawnSync('xcrun', ['simctl', 'shutdown', own.udid]); spawnSync('xcrun', ['simctl', 'delete', own.udid]); own.udid = null }
    }
  } catch (e) {
    log({ error: String(e?.stack ?? e).slice(0, 500) })
    checks.ran_to_the_end = false
  } finally {
    if (own.udid) { spawnSync('xcrun', ['simctl', 'shutdown', own.udid]); spawnSync('xcrun', ['simctl', 'delete', own.udid]) }
    const s = own.emulator && serialOf()
    if (s) spawnSync(ADB, ['-s', s, 'emu', 'kill'], { timeout: 15000 })
    stopDaemon()
  }
  const left = cleanup()
  checks.no_leftovers = left.length === 0
  log({ summary: 'devicesgo', leftovers: left })
  verdict('devicesgo', checks)
}

// A real Quit (`brigadier quit`, the app's will-quit) stops everything Brigadier started: a lead's turn, its worker's,
// a device's session's turn and its device, what a turn left running, a `!` command, and every host; each stopped as the user's Stop
// (D90, D91). Until then, as with the window closed to the menu bar, all of it runs on. PLATFORM=ios|android.
async function quitAll() {
  const p = process.env.PLATFORM ?? (MAC ? 'ios' : 'android')
  freshData('quitall')
  // The fake is an agent a lead may start a worker on.
  process.env.BRIGADIER_FAKE_ACCOUNTS = '1'
  const checks = {}, own = { udid: null, emulator: false }
  const ours = () => ps().filter((x) => x.prog.startsWith(BIN) && !/brigadierd|brigadier-procs/.test(x.prog))
  const devs = (dev) => ps().filter((x) => dev === AVD ? /qemu-system|emulator/.test(x.prog) && x.cmd.includes(`-avd ${AVD}`) : x.cmd.includes(dev))
  const left = (dev) => [...ours(), ...devs(dev), ...[777, 778, 779, 781, 782].flatMap((n) => ps().filter((x) => new RegExp(`(^|/)sleep ${n}$`).test(x.cmd)))]
  const show = (dev) => left(dev).map((x) => `${x.pid} ${x.cmd.slice(0, 120)}`)
  const running = () => [777, 778, 779, 781, 782].map((n) => sleeps(n) > 0)
  let dev = AVD
  try {
    startDaemon()
    await sleep(2000)
    if (p === 'ios') own.udid = dev = iosDevice().udid
    else if (devs(AVD).length || serialOf()) throw new Error(`${AVD} is already running: the drill boots its own`)
    else own.emulator = true
    for (const id of ['q-lead', 'q-dev', 'q-bg', 'q-sh']) { startFake(id, ['--level', 'full']); if (id !== 'q-lead') naked(id) }
    checks.device_boots = /^Done: .*booted/.test((await simStep('q-dev', ['boot', p, '--device', dev])).text)
    cli(['models', '--session', 'q-lead', '--fresh'], {}, 180000)
    cli(['send', 'q-lead', `${cid()} brigadier:start+--agent+fake+--model+fake+--title+W+'w+tool_sleep:777' tool_sleep:778`])
    cli(['send', 'q-dev', `${cid()} brigadier:sim+screenshot+--device+${dev} tool_sleep:779`])
    cli(['send', 'q-bg', `${cid()} bg:781`])
    // A `!` command, its session idle: its report after the quit mustn't start a turn or a host.
    cli(['queue', 'q-sh', 'add', 'sleep 782', '--qid', 'qsh1', '--shell'])
    checks.all_running = (await waitFor(() => running().every(Boolean) && devs(dev).length > 0, 90000, 1000)).ok
    // The window closed to the menu bar runs nothing: all of it goes on.
    await sleep(10000)
    checks.runs_on_until_quit = running().every(Boolean) && devs(dev).length > 0
    log({ before_quit: show(dev) })
    cli(['quit'], {}, 300000)
    checks.quit_leaves_nothing = (await waitFor(() => !left(dev).length, 60000, 1000)).ok
    log({ after_quit: show(dev) })
    // The command's report waits for Resume, as after a Stop [D58].
    const q = JSON.parse(fs.readFileSync(`${DATA}/sessions/q-sh/queue.json`, 'utf8'))
    checks.command_report_waits = q.paused && q.items.some((i) => i.id === 'qsh1')
    await sleep(10000)
    checks.nothing_starts_again = !left(dev).length
    const st = status(['q-lead', 'q-dev'])
    checks.stopped_as_the_users_stop = st['q-lead']?.state === 'stopped' && st['q-dev']?.state === 'stopped'
    log({ states: Object.fromEntries(Object.entries(st).map(([k, v]) => [k, v.state])) })
  } catch (e) {
    log({ error: String(e?.stack ?? e).slice(0, 500) })
    checks.ran_to_the_end = false
  } finally {
    if (own.udid) { spawnSync('xcrun', ['simctl', 'shutdown', own.udid]); spawnSync('xcrun', ['simctl', 'delete', own.udid]) }
    const s = own.emulator && serialOf()
    if (s) spawnSync(ADB, ['-s', s, 'emu', 'kill'], { timeout: 15000 })
    stopDaemon()
  }
  const rest = cleanup()
  delete process.env.BRIGADIER_FAKE_ACCOUNTS
  checks.no_leftovers = rest.length === 0
  log({ summary: 'quitall', leftovers: rest })
  verdict('quitall', checks)
}

// The reliability bench's L2 cases (D33), on fake agents with no model calls. The numbers come from the fake's
// ledger (what each agent read, when each turn ended, what it ran on) and the daemon's log, not Brigadier's records:
// - T4: owner messages, steers and worker results each read once, counted by id.
// - T5: each read timed from its channel's settled boundary (D35): the later of its send and the end of the turn
//   before it. On the fake an Enter waits for the turn's end, a steer goes in at once, a result waits for the lead's
//   turn to end.
// - T6: faults injected mid-turn, each ending as the clean run did, after at most the user's Recover; a death nobody
//   chose (a crash, an unsent KILL of the agent or its host) by itself, a TERM only after Recover [D58]; and no
//   failing action repeated over 10 times in a minute, an archived session's renewals among them.
// - T19: each death with a recorded cause, and a worker's first turn after its start.
// - T21: starts on the model, effort and account that the routing job and `starts_on` pick (D42).
// - Small repros: a failed check worded "Credited" (19), a paste-only message missing from `read --user` (22), the
//   owner's words to a worker tagged as a result (23), a mid-sentence /command (24), and the Checks line (F23).
// PARTS=<part,…> runs only those parts: channels, results, faults, deaths, routing, loops, repros.
function l2Ledger() {
  const lines = fs.existsSync(`${DATA}/ledger`) ? fs.readFileSync(`${DATA}/ledger`, 'utf8').trim().split('\n') : []
  return lines.filter(Boolean).map((l, i) => { const p = l.split(' '); return { i, kind: p[0], a: p[1], b: p[2], c: p[3], d: p[4], ts: +p.at(-1) } })
}
// A session's fake conversations (a renewal starts another), the turn ends of the processes that ran them, and what
// they read.
const l2Sids = (id) => { const d = `${DATA}/sessions/${id}/fake`; return fs.existsSync(d) ? [...new Set(fs.readdirSync(d).filter((f) => /\.(conv|log)$/.test(f)).map((f) => f.replace(/\.\w+$/, '')))] : [] }
function l2Of(id) {
  const L = l2Ledger(), sids = new Set(l2Sids(id))
  const pids = new Set(L.filter((x) => x.kind === 'start' && sids.has(x.b)).map((x) => x.a))
  return { L, ends: L.filter((x) => x.kind === 'done' && pids.has(x.a)), recv: L.filter((x) => x.kind === 'recv' && sids.has(x.a)),
    results: L.filter((x) => x.kind === 'result' && sids.has(x.a) && x.c === 'finished.'), setups: L.filter((x) => x.kind === 'setup' && sids.has(x.a)) }
}
// Ms from the settled boundary: the later of the send and the end of the turn before the read, by the ledger's order,
// as a turn's read and end may share a millisecond.
const l2After = (ends, sent, read) => read.ts - Math.max(sent, ...ends.filter((e) => e.i < read.i).map((e) => e.ts))
// The daemon's lines, each with when it was first seen: `brigadierd: <action> <id>: <error>`.
function l2Watch() {
  const seen = [], file = `${DATA}/daemon.log`
  let at = 0
  const t = setInterval(() => {
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    if (text.length < at) at = 0
    for (const l of text.slice(at).split('\n').filter(Boolean)) seen.push({ ts: now(), line: l })
    at = text.length
  }, 1000)
  return { seen, stop: () => clearInterval(t) }
}
// Over 10 of one failing action in any minute, by session.
function l2Loops(seen) {
  const by = Map.groupBy(seen.filter((s) => /^brigadierd: \w+ \S+:/.test(s.line)), (s) => s.line.replace(/^brigadierd: (\w+ \S+):.*$/, '$1'))
  return [...by].map(([key, xs]) => ({ key, n: xs.length, most_in_a_minute: Math.max(...xs.map((x) => xs.filter((y) => y.ts >= x.ts && y.ts - x.ts < 60000).length)), example: xs[0].line.slice(0, 160) }))
    .filter((x) => x.most_in_a_minute > 10)
}

async function l2Drill() {
  const parts = (process.env.PARTS ?? 'channels,results,faults,deaths,routing,loops,repros,reviews,order,devices,reuse').split(',')
  // Every line says what ran: mock agents, no model calls, and the shortened limit wait.
  const r = { drill: 'l2', agents: 'mock (brigadier-fake), no model calls', limit_wait_ms: 2000 }, checks = {}
  const t5 = { enter: [], steer: [], result: [] }, t4 = { sent: 0, lost: [], doubled: [] }
  const idle = (id, ms = 30000) => waitFor(() => { const s = status([id])[id]; return ['idle', 'idle_jobs'].includes(s?.state) && !s.turn }, ms, 100)
  const busy = (id, ms = 15000) => waitFor(() => BUSY.has(status([id])[id]?.state), ms, 50)
  const send = (id, text, more = []) => { const at = now(); cli(['send', id, text, ...more]); return at }
  const once = (id, token, n) => { t4.sent++; if (n !== 1) (n ? t4.doubled : t4.lost).push(`${id}:${token}`) }
  // A message that starts a turn, then that turn's end: read by its first word.
  const turn = async (id, text, ms = 30000) => { const w = text.split(' ')[0]; send(id, text); await waitFor(() => l2Of(id).recv.some((x) => x.b === w), ms, 100); return idle(id, ms) }
  const start = (id, cwd, extra = []) => cli(['start', id, '--backend', 'fake', '--cwd', cwd, ...fakeOpts(), ...extra]).out
  const items = (id) => cli(['read', id]).all
  const finishedOf = (id, wid) => resultsOf(items(id), wid).filter((i) => i.origin.startsWith('result:finished:'))
  // A lead's workers by the first word of their brief, as their fake read it.
  const workerOf = (word) => { const x = l2Ledger().find((y) => y.kind === 'recv' && y.b === word); return x && fs.readdirSync(`${DATA}/sessions`).find((id) => l2Sids(id).includes(x.a)) }
  const lead = async (id, cwd) => { start(id, cwd); await idle(id); cli(['models', '--session', id, '--fresh'], {}, 180000) }
  const work = (n, directives, then = '') => `${n} brigadier:start+--agent+fake+--model+fake+--title+${n}+'${n}w+${directives.replaceAll(' ', '+')}'${then && ` ${then}`}`
  process.env.BRIGADIER_FAKE_ACCOUNTS = '1'
  process.env.BRIGADIER_REBIRTH_AT = '34000'
  // The limit fault carries on 2 s past its reset, not the product's 60 s, inside the case's 20 s wait.
  process.env.BRIGADIER_LIMIT_WAITS_MS = String(r.limit_wait_ms)
  freshData('l2')
  startDaemon()
  const daemonLog = l2Watch()
  await sleep(1500)
  // No model calls: the default jobs rank a real agent found on PATH ahead of the mock, so each is off here.
  for (const a of ['claude', 'codex', 'opencode', 'antigravity']) cli(['settings', 'agent', a, 'off'])
  // Workers, who get no --opt, find the ledger in the data folder.
  fs.writeFileSync(`${DATA}/ledger`, '')
  const repo = gitRepo('l2')
  must('printf "echo ok\\n" > ok.sh && printf "echo no; exit 1\\n" > fail.sh && git add . && git commit -qm scripts', repo)
  const part = async (name, fn) => {
    if (!parts.includes(name)) return
    const t = now()
    try { await fn() } catch (e) { r[`${name}_error`] = String(e?.stack ?? e).slice(0, 400) }
    log({ drill: 'l2', agents: r.agents, part: name, s: Math.round((now() - t) / 1000) })
  }

  // the owner's Enter, idle and mid-turn, and a steer mid-turn.
  await part('channels', async () => {
    start('o1', TMP)
    await idle('o1', 10000)
    const sent = []
    for (let i = 0; i < 5; i++) { sent.push(['enter', `ei${i}x`, send('o1', `ei${i}x`)]); await idle('o1') }
    for (let k = 0; k < 3; k++) {
      send('o1', `${cid()} tool_sleep:4`)
      await busy('o1')
      await sleep(500)
      for (let i = 0; i < 3; i++) sent.push(['enter', `eq${k}${i}x`, send('o1', `eq${k}${i}x`)])
      sent.push(['steer', `es${k}x`, send('o1', `es${k}x`, ['--steer'])])
      // Each read within 30 s, or lost.
      await waitFor(() => { const got = new Set(l2Of('o1').recv.map((x) => x.b)); return sent.every((s) => got.has(s[1])) }, 30000, 200)
      await idle('o1', 40000)
    }
    await sleep(1000)
    const { recv, ends } = l2Of('o1')
    for (const [ch, token, at] of sent) {
      const got = recv.filter((x) => x.b === token)
      once('o1', token, got.length)
      if (got[0]) t5[ch].push(l2After(ends, at, got[0]))
    }
  })

  // results to an idle lead and to a busy one, each worker's first turn after its start; the Checks
  // line of a check run alone and in a longer line (F23); the owner's words to a worker (23).
  await part('results', async () => {
    await lead('k1', repo)
    const starts = []
    // The last one wakes silently 3 s after its end, which must not send its result again (PR 976).
    for (let i = 0; i < 9; i++) {
      send('k1', work(`r${i}`, i === 8 ? 'wake:3' : 'tool_sleep:1', i % 2 ? 'tool_sleep:5' : ''))
      await waitFor(() => l2Of('k1').results.length > i, 60000, 200)
      await idle('k1', 60000)
    }
    await sleep(6000)
    const k = l2Of('k1'), byWid = Map.groupBy(k.results, (x) => x.b)
    r.results = { read: k.results.length, workers: [] }
    for (let i = 0; i < 9; i++) {
      const wid = workerOf(`r${i}w`)
      if (!wid) { once('k1', `r${i}`, 0); continue }
      r.results.workers.push(wid)
      const got = byWid.get(wid) ?? [], w = l2Of(wid)
      once('k1', wid, got.length)
      const asked = k.recv.find((x) => x.b === `r${i}`), first = w.recv[0]
      if (asked && first) starts.push(first.ts - asked.ts)
      // A result is ready at its worker's turn end.
      if (got[0] && w.ends.length) t5.result.push(l2After(k.ends, w.ends[0].ts, got[0]))
    }
    r.t19_starts = starts
    // F23: the Checks line a lead gets.
    const checksOf = (wid) => finishedOf('k1', wid)[0]?.text.split('\n').find((l) => l.startsWith('Checks:')) ?? null
    // Started by the lead's own `brigadier start`, run here: a brief's `+` would be a space in the lead's directive.
    // Its output ignored: the worker's host holds a pipe of it open.
    const grant = fs.readFileSync(`${DATA}/sessions/k1/grant`, 'utf8').trim().split(' ')[1]
    for (const [n, line] of [['c1', 'check "true"'], ['c2', `check "true"; sh -c 'exit 3'`]]) {
      spawnSync(`${BIN}/brigadier`, ['start', '--agent', 'fake', '--model', 'fake', '--title', n, `${n}w brigadier:${line.replaceAll(' ', '+')}`],
        { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/k1`, BRIGADIER_GRANT: grant }, stdio: 'ignore', timeout: 30000 })
      await waitFor(() => { const w = workerOf(`${n}w`); return w && checksOf(w) }, 60000, 500)
      await idle('k1', 60000)
    }
    const [alone, longer] = [checksOf(workerOf('c1w')), checksOf(workerOf('c2w'))]
    r.f23 = { alone, longer }
    // Each only once the run was recorded: its command and its exit in the line.
    checks.f23_check_not_repeated = /`brigadier check "true"`/.test(alone) && /exited 0/.test(alone) && !/`brigadier check[^`]*` through `brigadier check`/.test(alone)
    checks.f23_longer_line_not_credited_whole = /brigadier check "true"/.test(longer) && /exited [03]|isn't counted as the test's/.test(longer) &&(!/exited 3/.test(longer) || /longer|compound|part/.test(longer))
    // 23: the owner's words straight to a worker, after another worker's result, are the user's.
    send('k1', work('p1', 'tool_sleep:1'))
    send('k1', work('p2', 'tool_sleep:30'))
    await waitFor(() => workerOf('p2w') && l2Of('k1').results.some((x) => x.b === workerOf('p1w')), 60000, 500)
    const p2 = workerOf('p2w')
    if (p2) {
      send(p2, 'i23x hello from the owner')
      await waitFor(() => items(p2).some((i) => i.kind === 'input' && String(i.text ?? '').startsWith('i23x')), 40000, 500)
      const got = items(p2).find((i) => i.kind === 'input' && String(i.text ?? '').startsWith('i23x'))
      r.i23 = { origin: got?.origin ?? null }
      checks.i23_owner_words_to_a_worker_are_the_users = got?.origin === 'user'
      cli(['workers', 'k1', 'stop', p2])
    } else checks.i23_owner_words_to_a_worker_are_the_users = false
  })

  // one fault per run of the same task, mid-turn, against the clean run's end: its file written, its words read,
  // the session idle. The user's Recover once, after 20 s, is allowed. The deaths among them, each with a cause.
  const deaths = []
  await part('faults', async () => {
    const out = make(`${DATA}/f-out`)
    start('f1', TMP)
    await idle('f1', 10000)
    const home = `${DATA}/sessions/f1/fake`
    const runs = []
    // agent, host: a KILL nobody recorded sending; crash: the agent exits 3; *term: someone's TERM;
    // hoststop: the host's KILL, then the user's Stop while it waits to carry on.
    const kinds = ['clean', 'agent', 'host', 'crash', 'agentterm', 'hostterm', 'hoststop', 'daemon', 'freeze', 'offline', 'limit']
    for (let rep = 0; rep < 2; rep++) for (const kind of kinds) {
      const k = `${kind}${rep}`, file = `${out}/${k}.txt`, t0 = now()
      if (kind === 'offline') fs.writeFileSync(`${home}/offline`, 'claude')
      if (kind === 'limit') fs.writeFileSync(`${home}/limits`, `1@${now() + 5000}`)
      const before = items('f1').length
      send('f1', `f${k}x ${kind === 'crash' ? 'tool_sleep:3 exit:3' : `tool_sleep:4 write:${file}`}`)
      if (!['offline', 'limit'].includes(kind)) { await busy('f1'); await sleep(1500) }
      if (kind === 'agent') agentsOf('f1').forEach((p) => kill(p))
      if (kind === 'host') kill(owner('f1'))
      if (kind === 'agentterm') agentsOf('f1').forEach((p) => kill(p, 'SIGTERM'))
      if (kind === 'hostterm') kill(owner('f1'), 'SIGTERM')
      if (kind === 'hoststop') { kill(owner('f1')); await sleep(500); cli(['stop', 'f1']) }
      if (kind === 'daemon') { stopDaemon(); await sleep(500); startDaemon() }
      if (kind === 'freeze') { const ps_ = agentsOf('f1'); ps_.forEach((p) => kill(p, 'SIGSTOP')); await sleep(10000); ps_.forEach((p) => kill(p, 'SIGCONT')) }
      if (kind === 'offline') { await sleep(3000); fs.rmSync(`${home}/offline`, { force: true }) }
      // Passes when the session ends idle with the task done or carried on: its file written, or, where the fault cut
      // the turn, a carry-on delivered and answered (the mock agent can't pick a cut turn up as a CLI does, so the
      // carry-on can't write the file). The crash's task is to exit: its exit recorded. `file` is recorded apart.
      const idleNow = () => ['idle', 'idle_jobs'].includes(status(['f1']).f1?.state)
      const carriedOn = () => l2Of('f1').recv.filter((x) => x.ts >= t0).length > 1
      const clean = () => l2Of('f1').recv.some((x) => x.ts >= t0 && x.b === `f${k}x`) && idleNow() &&
        (kind === 'crash' ? items('f1').slice(before).some((i) => i.kind === 'exited') : fs.existsSync(file) || carriedOn())
      // A death's carry-on comes after the daemon's 15 s wait; a TERM is watched as long, to see it doesn't.
      const dies = ['agent', 'host', 'crash', 'agentterm', 'hostterm', 'hoststop'].includes(kind)
      let ok = (await waitFor(clean, dies ? 45000 : 20000, 500)).ok, recovered = false
      if (!ok) {
        const st = status(['f1']).f1?.state
        recovered = true
        cli(['up', 'f1'])
        if (['interrupted', 'undelivered', 'uncertain', 'failed', 'stopped'].includes(st)) cli(['recover', 'f1'])
        ok = (await waitFor(clean, 60000, 500)).ok
      }
      const after = items('f1').slice(before)
      runs.push({ kind: k, ok, recovered, checks: kind === 'crash' ? 'exit recorded, session idle' : 'file written or carry-on delivered, session idle', file: kind === 'crash' ? null : fs.existsSync(file),
        carried_on: carriedOn(), s: Math.round((now() - t0) / 1000), state: status(['f1']).f1?.state, read: l2Of('f1').recv.filter((x) => x.b === `f${k}x`).length })
      // A death: the agent or its host gone. Its cause: an exit's code or signal, or the turn's end reason.
      if (dies) {
        const why = after.find((i) => i.kind === 'exited' && (i.code !== null || i.signal !== null)) ?? after.find((i) => i.reason && typeof i.reason === 'object')
        deaths.push({ kind: k, cause: why ? (why.kind === 'exited' ? { code: why.code, signal: why.signal } : why.reason) : null })
      }
      await idle('f1', 30000)
    }
    r.faults = runs
  })

  // a worker's death, each way, and the cause its end records.
  await part('deaths', async () => {
    await lead('d1', repo)
    const ways = { killed: 'tool_sleep:20', exits: 'tool_sleep:2 exit:3', apierr: 'apierr:claude-other', auth: 'auth' }
    for (const [way, directives] of Object.entries(ways)) {
      send('d1', work(`d${way}`, directives))
      await waitFor(() => workerOf(`d${way}w`), 30000, 300)
      const wid = workerOf(`d${way}w`)
      if (way === 'killed') { await busy(wid); await sleep(1000); agentsOf(wid).forEach((p) => kill(p)) }
      const ended = () => [...items(wid), ...items('d1')].find((i) => i.event === 'outcome' && i.phase === 'end' && (i.wid ?? wid) === wid)
      const end = (await waitFor(ended, 60000, 500)).v
      // Its end's cause, or else its agent's exit in its own record.
      const exited = items(wid).find((i) => i.kind === 'exited' && (i.code != null || i.signal != null))
      deaths.push({ kind: `worker ${way}`, cause: end?.cause || (exited ? { code: exited.code, signal: exited.signal } : null), how: end?.how ?? null })
      await idle('d1', 60000)
    }
  })

  // starts on what the routing job picks: a worker on its job's first entry, its effort as set there; a renewal
  // keeps its model and account; and with two accounts and Use on the second, a start on that account.
  await part('routing', async () => {
    const got = []
    // Set once its models are listed, as the app's Routing page only offers what's listed.
    await lead('t1', repo)
    const jobs = cli(['routing', '--json']).out
    // Put back at its end: later parts (reviews) count on the seeded routing.
    const seeded = JSON.stringify({ jobs: jobs.jobs, rules: jobs.rules ?? [], reviews: jobs.reviews ?? false })
    const write = (jobs.jobs ?? []).find((j) => j.name === 'Write code')
    if (write) {
      write.entries = [{ agent: 'fake', model: 'fake', effort: 'low' }]
      const set = cli(['routing', 'set', JSON.stringify({ jobs: jobs.jobs, rules: jobs.rules ?? [], reviews: jobs.reviews ?? false })]).out
      r.routing_set = set?.ok ? true : set?.message ?? set?.error ?? null
    }
    // Each on its job's first entry, as the routing now stands: one set here, one as seeded, named by its old name.
    const now_ = (cli(['routing', '--json']).out.jobs ?? [])
    for (const [n, job, as] of [['j1', 'Write code', 'Write code'], ['j2', 'Drive apps & devices', 'Quick actions']]) {
      const want = now_.find((j) => j.name === as)?.entries?.[0]
      send('t1', `${n} brigadier:start+--job+"${job.replaceAll(' ', '+')}"+--title+${n}+'${n}w+say:1'`)
      await waitFor(() => workerOf(`${n}w`) && l2Of(workerOf(`${n}w`)).setups.length, 60000, 300)
      const w = workerOf(`${n}w`), s = w && l2Of(w).setups.at(-1)
      const said = items('t1').filter((i) => i.kind === 'text').at(-1)?.text?.slice(0, 300) ?? null
      const wantEffort = want?.effort ?? (as === 'Quick actions' ? 'low' : want?.model === 'fake-large' ? 'high' : 'medium')
      got.push({ start: `worker --job "${job}"`, want: want ? `${want.agent}/${want.model}/${want.effort ?? 'auto'}` : null, model: s?.b ?? null, effort: s?.c ?? null, said,
        ok: !!s && want?.agent === 'fake' && s.b === want.model && s.c === wantEffort })
      await idle('t1', 60000)
    }
    // A renewal: the same model, effort and account after it.
    start('t2', TMP, ['--model', 'fake', '--effort', 'high'])
    await idle('t2', 10000)
    send('t2', 'g1 ctx:40')
    await idle('t2', 30000)
    send('t2', 'g2 say:1')
    await waitFor(() => rebirths('t2').length && l2Of('t2').recv.some((x) => x.b === 'g2'), 30000, 300)
    const s2 = l2Of('t2').setups
    got.push({ start: 'renewal', renewed: rebirths('t2').length, setups: s2.map((x) => `${x.b}/${x.c}/${x.d}`), ok: rebirths('t2').length > 0 && s2.length > 1 && s2.every((x) => x.b === 'fake' && x.c === 'high' && x.d === s2[0].d) })
    r.routing = got
    cli(['routing', 'set', seeded])
  })

  // an archived session whose renewal is due, and how often the daemon tries it again.
  await part('loops', async () => {
    start('z1', TMP)
    await idle('z1', 10000)
    send('z1', 'z1x ctx:40 tool_sleep:4')
    await busy('z1')
    cli(['archive', 'z1'])
    await sleep(65000)
    r.archived = { renewal_tries: daemonLog.seen.filter((s) => s.line.startsWith('brigadierd: rebirth z1:')).length, example: daemonLog.seen.find((s) => s.line.includes(' z1:'))?.line?.slice(0, 160) ?? null }
  })

  // a reviewer's finding whose quoted line isn't in the reviewed code never reaches its author; one quoting a
  // commit's line or an edit outside the worker's folder (no commit holds it) does; `Findings: 0` reads as a
  // normal end. The fake reviews the fake: the Review job's fake reviews Write code's fake-large, same company.
  await part('reviews', async () => {
    const jobs = cli(['routing', '--json']).out
    const review = (jobs.jobs ?? []).find((j) => j.name === 'Review')
    if (review) review.entries = [{ agent: 'fake', model: 'fake', effort: 'low' }]
    cli(['routing', 'set', JSON.stringify({ jobs: jobs.jobs, rules: jobs.rules ?? [], reviews: true })])
    // A project, so each worker has its own worktree and commits there.
    const vrepo = gitRepo('l2-reviews')
    let proj = {}
    for (let i = 0; i < 5 && !proj.ok; i++) proj = await cliAsync(['projects', 'add', vrepo])
    await cliAsync(['projects', 'set', proj.project?.id ?? '', '--trusted', 'true'])
    cli(['start', 'v1', '--backend', 'fake', '--project', proj.project?.id ?? '', ...fakeOpts()])
    await idle('v1')
    cli(['models', '--session', 'v1', '--fresh'], {}, 180000)
    // Its grant is written as its agent launches: one turn first.
    await turn('v1', 'v0x say:1')
    const grant = fs.readFileSync(`${DATA}/sessions/v1/grant`, 'utf8').trim().split(' ')[1]
    const asLead = (n, brief) => spawnSync(`${BIN}/brigadier`, ['start', '--agent', 'fake', '--model', 'fake', '--title', n, `${n}w ${brief}`],
      { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/v1`, BRIGADIER_GRANT: grant }, stdio: 'ignore', timeout: 30000 })
    const dir = make(`${ROOT}/reviews-files`)
    // Outside the worker's folder: a repository of its own, the worker's edit no commit holds.
    const other = gitRepo('l2-other')
    must('printf "x\\n" > lib.js && git add . && git commit -qm lib', other)
    // The job: a manifest change, which a review always covers, and one line of code.
    // Its own lib.js too, named as the outside one ends: the quote is checked in both.
    fs.writeFileSync(`${dir}/job.sh`, `printf '{"name":"drill"}\\n' > package.json && printf 'const total = items.length * 2;\\n' > total.js && printf 'const own = 1;\\n' > lib.js && git add . && git commit -qm total\n`)
    fs.writeFileSync(`${dir}/r1.md`, [
      '## 1. total.js:1 — doubles the total', 'Code: `const total = items.length * 2;`', 'Introduced: this change adds it.',
      'Failure: three items give 6.', 'Evidence: Traced: total.js:1', `Fix: halve it. answer:${dir}/t1.md`, '',
      '## 2. total.js:2 — divides by zero', 'Code: return totalCount / 0;', 'Introduced: this change adds it.',
      'Failure: any input crashes.', 'Evidence: Traced: total.js:2', 'Fix: drop it.', '',
      `## 3. ${other}/lib.js:1 — the shell line`, 'Code: written in turn', 'Introduced: this change writes it.',
      'Failure: the library holds a stray line.', `Evidence: Traced: ${other}/lib.js:1`, 'Fix: remove it.', '',
      '## 4. lib.js:1 — its own lib', 'Code: `const own = 1;`', 'Introduced: this change adds it.',
      'Failure: the lib is one.', 'Evidence: Traced: lib.js:1', 'Fix: none.', '',
      'Checks: none', 'Findings: 4'].join('\n'))
    fs.writeFileSync(`${dir}/t1.md`, 'Fixed the total.\nFixed: 1, rejected: 0, accepted: 1')
    fs.writeFileSync(`${dir}/r2.md`, 'Checks: none\nFindings: 0')
    asLead('q1', `brigadier:help>/dev/null;sh+${dir}/job.sh write:${other}/lib.js reviewed:${dir}/r1.md`)
    asLead('q2', `brigadier:help>/dev/null;sh+${dir}/job.sh reviewed:${dir}/r2.md`)
    const resultOf = (w) => finishedOf('v1', w)[0]?.text ?? null
    await waitFor(() => ['q1w', 'q2w'].every((n) => workerOf(n) && resultOf(workerOf(n))), 120000, 500)
    const [w1, w2] = [workerOf('q1w'), workerOf('q2w')]
    // What the author was sent: its fix turn's message, as its fake read it.
    const fix = fs.readdirSync(`${DATA}/sessions/${w1}/fake`).filter((f) => f.endsWith('.conv')).map((f) => fs.readFileSync(`${DATA}/sessions/${w1}/fake/${f}`, 'utf8')).join('\n')
    const line = (w) => resultOf(w)?.split('\n').find((l) => l.startsWith('Reviewed by')) ?? null
    // The lead's own review of a plan in its words: a finding quoting the plan is kept.
    const plan = `Plan: step one writes the cache to cache.db. reviewed:${dir}/r3.md`
    fs.writeFileSync(`${dir}/r3.md`, ['## 1. plan:1 — the cache outlives the run', 'Code: step one writes the cache to cache.db.', 'Introduced: the plan.',
      'Failure: a second run reads stale data.', 'Evidence: Traced: plan:1', 'Fix: clear it first.', '', 'Checks: none', 'Findings: 1'].join('\n'))
    spawnSync(`${BIN}/brigadier`, ['start', '--reviewing', 'session', plan],
      { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/v1`, BRIGADIER_GRANT: grant }, stdio: 'ignore', timeout: 30000 })
    // Its batch, not the reviewer's own result.
    const planned = () => items('v1').find((i) => i.kind === 'input' && /Above are the findings|^The review[^\n]*has no findings/m.test(i.text ?? '') && /review of v1|v1's plan|plan or merged work|cache/.test(i.text ?? ''))?.text ?? null
    await waitFor(planned, 60000, 500)
    const by = /\((w[0-9a-f]+)\)/.exec(line(w1) ?? '')?.[1]
    const record = by ? cli(['read', by], { BRIGADIER_SESSION: `${DATA}/sessions/v1`, BRIGADIER_GRANT: grant }).all.map((x) => x.raw ?? x.text ?? JSON.stringify(x)).join('\n') : null
    r.reviews = { q1: line(w1), q2: line(w2), sent_kept: /doubles the total/.test(fix), sent_outside: /the shell line/.test(fix), sent_dropped: /divides by zero/.test(fix),
      sent_own: /its own lib/.test(fix), plan: planned()?.split('\n').find((l) => /plan:1/.test(l)) ?? null, record: record?.split('\n').filter((l) => /^- /.test(l)).join('\n') ?? null }
    checks.d13_same_name_outside_keeps_own_quote = r.reviews.sent_own
    checks.d13_plan_quote_kept = /cache outlives the run/.test(r.reviews.plan ?? '')
    checks.d13_record_lists_dropped = /dropped · total\.js:2/.test(r.reviews.record ?? '')
    checks.d13_unquoted_finding_never_sent = r.reviews.sent_kept && !r.reviews.sent_dropped && /1 dropped/.test(r.reviews.q1 ?? '')
    checks.d13_outside_edit_quote_kept = r.reviews.sent_outside
    checks.d13_accepted_counted = /1 fixed, 0 rejected, 1 accepted/.test(r.reviews.q1 ?? '')
    checks.d13_no_findings_is_normal = /: no findings/.test(r.reviews.q2 ?? '') && !/incomplete/i.test(r.reviews.q2 ?? '')
    // a worker asks for its review at commit A; B lands while its reviewer works, and is
    // reviewed after the fix pass. Its row says "Reviewing · …" meanwhile; its reviewer has no row.
    const finding = (n, title, code, answer, pre = '') => [`## 1. ${n} — ${title}`, `Code: \`${code}\``, 'Introduced: this change adds it.',
      'Failure: wrong.', `Evidence: Traced: ${n}`, `Fix: change it. ${pre}answer:${answer}`, '', 'Checks: none', 'Findings: 1'].join('\n')
    fs.writeFileSync(`${dir}/early.sh`, `printf 'const a = 1;\\n' > a.js && git add . && git commit -qm A && "${BIN}/brigadier" start --reviewing session > "${dir}/early.out" 2>&1; until [ -f "${dir}/go" ]; do sleep 0.2; done; printf '{"name":"b"}\\n' > package.json && git add . && git commit -qm B\n`)
    fs.writeFileSync(`${dir}/t4.md`, 'Kept a as it is.\nFixed: 0, rejected: 1, accepted: 0')
    asLead('q3', `brigadier:help>/dev/null;sh+${dir}/early.sh reviewed:${dir}/r4.md`)
    await waitFor(() => fs.existsSync(`${dir}/early.out`) && workerOf('q3w'), 60000, 300)
    const w3 = workerOf('q3w')
    const rows = async () => (await daemonCall({ op: 'subscribe' }, 2000))?.rows ?? []
    let mid = {}
    for (const t = now(); now() - t < 30000 && !(mid.me?.reviewing && mid.by); await sleep(500)) {
      const rs = await rows(), me = rs.find((x) => x.id === w3), by = rs.find((x) => x.worker?.reviews === w3)
      mid = { me: me?.worker && { reviewing: me.worker.reviewing, review: me.worker.review }, by: by?.id ?? null }
    }
    fs.writeFileSync(`${dir}/go`, '1')
    await waitFor(() => status([w3])[w3]?.state === 'idle', 30000, 300)
    fs.writeFileSync(`${dir}/r4.md`, finding('a.js:1', 'a is one', 'const a = 1;', `${dir}/t4.md`))
    // The fix pass ends; the second review, of B, answers nothing.
    await waitFor(() => !fs.existsSync(`${dir}/r4.md`), 60000, 300)
    await sleep(1000)
    fs.writeFileSync(`${dir}/r4.md`, 'Checks: none\nFindings: 0')
    const results = (w) => finishedOf('v1', w).map((i) => i.text)
    await waitFor(() => results(w3).length, 120000, 500)
    await sleep(3000)
    const reviewersOf = (w) => fs.readdirSync(`${DATA}/sessions`).filter((id) => { try { return JSON.parse(fs.readFileSync(`${DATA}/sessions/${id}/worker.json`, 'utf8')).review?.of === w } catch { return false } })
    const convs = (id) => { try { return fs.readdirSync(`${DATA}/sessions/${id}/fake`).filter((f) => f.endsWith('.conv')).map((f) => fs.readFileSync(`${DATA}/sessions/${id}/fake/${f}`, 'utf8')).join('\n') } catch { return '' } }
    r.reviews.early = { asked: fs.readFileSync(`${dir}/early.out`, 'utf8').slice(0, 200), mid, results: results(w3).map((t) => t.split('\n').filter((l) => /Review/.test(l)).join(' | ')),
      reviewers: reviewersOf(w3).length, fixed_seen: /a is one/.test(convs(w3)), lead_saw_finding: items('v1').some((i) => /a is one/.test(i.text ?? '')) }
    checks.d48_worker_asks_early = /review started/i.test(r.reviews.early.asked)
    checks.d48_row_reviewing_line = mid.me?.reviewing === true && /^Reviewing · /.test(mid.me?.review ?? '')
    checks.d48_reviewer_names_its_worker = !!mid.by
    checks.d48_findings_to_author_not_lead = r.reviews.early.fixed_seen && !r.reviews.early.lead_saw_finding
    // One result, after the fix pass: the early review's line, then B's own review's.
    checks.d48_lead_one_result_both_reviews = r.reviews.early.results.length === 1 && /1 finding, 0 fixed, 1 rejected.*Reviewed by[^|]*package\.json/.test(r.reviews.early.results[0])
    checks.d48_later_commit_reviewed = r.reviews.early.reviewers === 2
    // Asked early, then only a small fix commit: no second review, the early review's line stands alone.
    fs.writeFileSync(`${dir}/fix6.sh`, `printf 'c\\n' > c.txt && git add . && git commit -qm fix\n`)
    fs.writeFileSync(`${dir}/t6.md`, 'Fixed b.\nFixed: 1, rejected: 0, accepted: 0')
    fs.writeFileSync(`${dir}/r6.md`, finding('b.js:1', 'b is two', 'const b = 2;', `${dir}/t6.md`, `brigadier:help>/dev/null;sh+${dir}/fix6.sh `))
    fs.writeFileSync(`${dir}/lone.sh`, `printf 'const b = 2;\\n' > b.js && git add . && git commit -qm b && "${BIN}/brigadier" start --reviewing session > /dev/null 2>&1\n`)
    asLead('q5', `brigadier:help>/dev/null;sh+${dir}/lone.sh reviewed:${dir}/r6.md`)
    await waitFor(() => workerOf('q5w') && results(workerOf('q5w')).length, 90000, 500)
    await sleep(2000)
    const w5 = workerOf('q5w')
    r.reviews.lone = { results: results(w5).map((t) => t.split('\n').filter((l) => /Review/.test(l)).join(' | ')), reviewers: reviewersOf(w5).length, fix: /b is two/.test(convs(w5)) }
    checks.d48_small_fix_keeps_early_line = r.reviews.lone.results.length === 1 && r.reviews.lone.reviewers === 1 && (r.reviews.lone.results[0].match(/Reviewed by/g) ?? []).length === 1 && /1 fixed/.test(r.reviews.lone.results[0])
    // the user asks the lead for a review of a worker's work the floor let pass: findings go
    // to that worker, and the lead hears once more, after its fix pass.
    fs.writeFileSync(`${dir}/small.sh`, `printf 'x\\n' > n.txt && git add . && git commit -qm n\n`)
    fs.writeFileSync(`${dir}/t5.md`, 'Fixed n.\nFixed: 1, rejected: 0, accepted: 0')
    asLead('q4', `brigadier:help>/dev/null;sh+${dir}/small.sh reviewed:${dir}/r5.md`)
    await waitFor(() => workerOf('q4w') && results(workerOf('q4w')).length, 60000, 500)
    const w4 = workerOf('q4w')
    fs.writeFileSync(`${dir}/r5.md`, finding('n.txt:1', 'n is x', 'x', `${dir}/t5.md`))
    const asked = spawnSync(`${BIN}/brigadier`, ['start', '--reviewing', w4], { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/v1`, BRIGADIER_GRANT: grant }, encoding: 'utf8', timeout: 30000 })
    await waitFor(() => results(w4).length > 1, 90000, 500)
    await sleep(3000)
    r.reviews.asked = { said: (asked.stdout ?? '').slice(0, 200), results: results(w4).map((t) => t.split('\n').filter((l) => /Review/.test(l)).join(' | ')),
      fixed_seen: /n is x/.test(convs(w4)), lead_saw_finding: items('v1').some((i) => /n is x/.test(i.text ?? '')) }
    checks.d53_user_asked_review_to_author = r.reviews.asked.fixed_seen && !r.reviews.asked.lead_saw_finding
    checks.d53_lead_hears_once_after_fix = r.reviews.asked.results.length === 2 && /Reviewed by/.test(r.reviews.asked.results[1])
    // With the switch off: the user asks again for a worker reviewed already, nothing new since;
    // a fresh reviewer finds nothing, and the lead hears that once, with no fix pass.
    cli(['routing', 'set', JSON.stringify({ jobs: jobs.jobs, rules: jobs.rules ?? [], reviews: false })])
    fs.writeFileSync(`${dir}/r2.md`, 'Checks: none\nFindings: 0')
    const again = spawnSync(`${BIN}/brigadier`, ['start', '--reviewing', w2, '--again'], { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/v1`, BRIGADIER_GRANT: grant }, encoding: 'utf8', timeout: 30000 })
    const told = () => items('v1').find((i) => i.kind === 'input' && new RegExp(`review the user asked for of ${w2}`).test(i.text ?? ''))?.text ?? null
    await waitFor(told, 60000, 500)
    r.reviews.again = { said: (again.stdout ?? '').slice(0, 160), told: told()?.slice(0, 300) ?? null, reviewers: reviewersOf(w2).length }
    checks.d53_again_off_switch_no_findings_told_once = /review started/i.test(r.reviews.again.said) && /no findings/.test(r.reviews.again.told ?? '') && r.reviews.again.reviewers === 2
    cli(['routing', 'set', JSON.stringify({ jobs: jobs.jobs, rules: jobs.rules ?? [], reviews: true })])
    // each reviewer model's rejected findings, of all answered, as the authors answered them.
    const res = cli(['routing', 'results']).out
    const rrow = (res.jobs ?? []).flatMap((j) => (j.job === 'Review' || j.name === 'Review') ? j.models ?? [] : []).find((m) => m.agent === 'fake')
    r.reviews.rate = { row: rrow ? { rejected: rrow.rejected, answered: rrow.answered } : JSON.stringify(res).slice(0, 400) }
    checks.d28_rate_matches_answers = rrow?.rejected === 1 && rrow?.answered === 5
    // A brief its host takes just after its sender gave up: the resend meets that turn. The log
    // decides, so the lead gets no false "didn't start" and the worker's review still runs.
    stopDaemon()
    process.env.BRIGADIER_CRASH_AT = 'send:late'
    startDaemon()
    for (const t = now(); now() - t < 4000; await sleep(100)) if ((await daemonHello(1000))?.status === 'running') break
    fs.writeFileSync(`${dir}/late.sh`, `printf '{"name":"late"}\\n' > package.json && git add . && git commit -qm late\n`)
    fs.writeFileSync(`${dir}/r7.md`, 'Checks: none\nFindings: 0')
    asLead('q7', `brigadier:help>/dev/null;sh+${dir}/late.sh reviewed:${dir}/r7.md`)
    delete process.env.BRIGADIER_CRASH_AT
    await waitFor(() => workerOf('q7w') && results(workerOf('q7w')).some((t) => /Reviewed by/.test(t)), 90000, 500)
    await sleep(2000)
    const w7 = workerOf('q7w')
    const ended = (w) => items('v1').filter((i) => i.kind === 'input' && new RegExp(`^result:(finished|failed):${w}`).test(i.origin ?? '')).map((i) => i.text ?? '')
    r.reviews.late = { results: ended(w7 ?? '').map((t) => t.split('\n').filter((l) => /Worker|Review|start/.test(l)).join(' | ')) }
    checks.start_late_host_no_false_failure_reviewed = r.reviews.late.results.length === 1 && !/didn't start/.test(r.reviews.late.results[0]) && /Reviewed by/.test(r.reviews.late.results[0])
    stopDaemon()
    startDaemon()
    for (const t = now(); now() - t < 4000; await sleep(100)) if ((await daemonHello(1000))?.status === 'running') break
    // a turn that fails, then finishes in its own wake after its result went: that late finish is reviewed.
    fs.writeFileSync(`${dir}/wake.sh`, `printf '{"name":"wake"}\\n' > package.json && git add . && git commit -qm wake\n`)
    fs.writeFileSync(`${dir}/r8.md`, 'Checks: none\nFindings: 0')
    asLead('q8', `brigadier:help>/dev/null;sh+${dir}/wake.sh reviewed:${dir}/r8.md bgagent:3 fail`)
    await waitFor(() => workerOf('q8w') && ended(workerOf('q8w')).length && finishedOf('v1', workerOf('q8w')).length, 90000, 500)
    await sleep(4000)
    const w8 = workerOf('q8w'), all8 = resultsOf(items('v1'), w8)
    r.reviews.wake = { results: all8.map((i) => i.origin + ' | ' + (i.text ?? '').split('\n').filter((l) => /Worker|Review/.test(l)).join(' | ')), reviewers: reviewersOf(w8 ?? '').length }
    checks.d76_late_finish_reviewed = r.reviews.wake.reviewers === 1 && all8.filter((i) => /Reviewed by/.test(i.text ?? '')).length === 1
    // the author answers in its fix turn, then says more in a wake of it: its answer still counts.
    fs.writeFileSync(`${dir}/t9.md`, 'Fixed d.\nFixed: 1, rejected: 0, accepted: 0')
    fs.writeFileSync(`${dir}/d9.sh`, `printf '{"name":"d9"}\\n' > package.json && printf 'const d = 9;\\n' > d.js && git add . && git commit -qm d\n`)
    fs.writeFileSync(`${dir}/r9.md`, finding('d.js:1', 'd is nine', 'const d = 9;', `${dir}/t9.md`, 'bgagent:1 '))
    asLead('q9', `brigadier:help>/dev/null;sh+${dir}/d9.sh reviewed:${dir}/r9.md`)
    await waitFor(() => workerOf('q9w') && results(workerOf('q9w')).some((t) => /Reviewed by/.test(t)), 90000, 500)
    const w9 = workerOf('q9w')
    r.reviews.spread = { results: results(w9).map((t) => t.split('\n').filter((l) => /Review/.test(l)).join(' | ')), woke: /subagent found it/.test(JSON.stringify(items(w9))) }
    checks.d76_answers_from_all_fix_messages = r.reviews.spread.woke && r.reviews.spread.results.length === 1 && /1 finding, 1 fixed/.test(r.reviews.spread.results[0])
    drop(other)
    drop(vrepo)
  })

  // a result is Brigadier's record first: its Checks, whether it merged and its review's line come before its
  // commits, however many, so the 30 lines a long result is cut to keep them; its own words come last, as its words,
  // a `Not checked:` line of theirs with them and not copied into the record.
  await part('order', async () => {
    const jobs = cli(['routing', '--json']).out
    const review = (jobs.jobs ?? []).find((j) => j.name === 'Review')
    if (review) review.entries = [{ agent: 'fake', model: 'fake', effort: 'low' }]
    cli(['routing', 'set', JSON.stringify({ jobs: jobs.jobs, rules: jobs.rules ?? [], reviews: true })])
    const orepo = gitRepo('l2-order')
    let proj = {}
    for (let i = 0; i < 5 && !proj.ok; i++) proj = await cliAsync(['projects', 'add', orepo])
    await cliAsync(['projects', 'set', proj.project?.id ?? '', '--trusted', 'true'])
    cli(['start', 'o5', '--backend', 'fake', '--project', proj.project?.id ?? '', ...fakeOpts()])
    await idle('o5')
    cli(['models', '--session', 'o5', '--fresh'], {}, 180000)
    await turn('o5', 'o50x say:1')
    const grant = fs.readFileSync(`${DATA}/sessions/o5/grant`, 'utf8').trim().split(' ')[1]
    const asLead = (n, brief) => spawnSync(`${BIN}/brigadier`, ['start', '--agent', 'fake', '--model', 'fake', '--title', n, `${n}w ${brief}`],
      { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/o5`, BRIGADIER_GRANT: grant }, stdio: 'ignore', timeout: 30000 })
    const dir = make(`${ROOT}/order-files`)
    const lead = fs.realpathSync(wtPath('o5'))
    // 40 commits and a manifest change (which a review always covers), merged into the lead's branch.
    fs.writeFileSync(`${dir}/long.sh`, `printf '{"name":"order"}\\n' > package.json && git add . && git commit -qm manifest && for i in $(seq 40); do echo $i > f$i.txt && git add . && git commit -qm "step $i"; done && git -C '${lead}' merge -q --no-edit "$(git branch --show-current)"\n`)
    fs.writeFileSync(`${dir}/one.sh`, `echo one > one.txt && git add . && git commit -qm one\n`)
    // A reviewer's answer with no count: an incomplete review.
    fs.writeFileSync(`${dir}/bad.md`, 'I looked around.\nChecks: none')
    fs.writeFileSync(`${dir}/words.md`, ['Done: the steps are in.', ...Array.from({ length: 60 }, (_, i) => `Step ${i}: ${'detail '.repeat(10)}`), 'Not checked: Windows'].join('\n'))
    asLead('o1', `brigadier:check+"sh+${dir}/long.sh" reviewed:${dir}/bad.md answer:${dir}/words.md`)
    asLead('o2', `brigadier:check+"sh+${dir}/one.sh" say:1`)
    asLead('o3', 'say:1')
    const resultOf = (w) => finishedOf('o5', w)[0]?.text ?? null
    await waitFor(() => ['o1w', 'o2w', 'o3w'].every((n) => workerOf(n) && resultOf(workerOf(n))), 180000, 500)
    const [t1, t2, t3] = ['o1w', 'o2w', 'o3w'].map((n) => resultOf(workerOf(n)) ?? '')
    const at = (t, re) => t.split('\n').findIndex((l) => re.test(l))
    const head = t1.split('\n').slice(0, 30).join('\n')
    r.order = { long: t1, unmerged: t2, none: t3, chars: t1.length, line: { review: at(t1, /^Review /), merged: at(t1, /merged into/i), commits: at(t1, /^Its branch /), words: at(t1, /^Its (words|last message):$/) } }
    checks.d18_head_keeps_checks_merge_review = /^Checks:/m.test(head) && /^Merged into .*: yes, 41 commits/m.test(head) && /^Review incomplete/m.test(head) && !/^Not checked:/m.test(head) && /^Not checked: Windows$/m.test(t1.slice(t1.indexOf('Its words:')))
    checks.d18_record_before_commits = at(t1, /^Review incomplete/) < at(t1, /^Its branch /) && at(t1, /^Merged into/) < at(t1, /^Its branch /)
    checks.d18_words_last_as_its_words = at(t1, /^Its words:$/) > at(t1, /^Measured by Brigadier/) && at(t1, /^Done: the steps/) === at(t1, /^Its words:$/) + 1
    // Brigadier's merge queue lands it by itself, or says why not yet while o1's own merge moves the lead.
    checks.d18_unmerged_said = /^Merged into .*: (yes, 1 commits|no, .+)\.$/m.test(t2) && at(t2, /^Merged into/) < at(t2, /^Its branch /)
    checks.d18_nothing_to_merge = /^Merged into .*: nothing to merge/m.test(t3)
    // The lead and every session under it stop before its repository goes: one still running there races the drop.
    const parentOf = (id) => { try { return JSON.parse(fs.readFileSync(`${DATA}/sessions/${id}/worker.json`, 'utf8')).parent } catch { return null } }
    const tree = new Set(['o5'])
    for (let more = true; more;) {
      const before = tree.size
      for (const id of fs.readdirSync(`${DATA}/sessions`)) if (tree.has(parentOf(id))) tree.add(id)
      more = tree.size > before
    }
    for (const id of tree) await cliAsync(['stop', id])
    drop(orepo)
  })

  // a lead's computer use, simulator driving and page driving each get one line that starts a worker on
  // the job; its look at a page, and the simulator's lifecycle, stay its own with no card; `--asked` with three or
  // more of the user's own words lets the lead do it; a worker on the job is never sent on.
  await part('devices', async () => {
    start('d1', TMP)
    await idle('d1', 10000)
    await turn('d1', 'dv1x say:1 please click through the signup page yourself, thanks')
    const as = (id, args) => {
      const grant = fs.readFileSync(`${DATA}/sessions/${id}/grant`, 'utf8').trim().split(' ')[1]
      const c = spawnSync(`${BIN}/brigadier`, args, { env: { ...process.env, BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/${id}`, BRIGADIER_GRANT: grant }, encoding: 'utf8', timeout: 20000 })
      return `${c.stdout ?? ''}${c.stderr ?? ''}`.trim().slice(0, 400)
    }
    const sent = (o) => /runs in a worker/.test(o)
    const runnable = (o) => /brigadier start --job "[^"<]+" --title "<name>" "<brief>"/.test(o) && /--asked is only for when the user told you to do it yourself/.test(o)
    const said = 'click through the signup page yourself'
    const computer_off = as('d1', ['computer', 'apps'])
    cli(['settings', 'computer_use', 'true'])
    const got = {
      computer_off,
      computer: as('d1', ['computer', 'apps']), sim_tap: as('d1', ['sim', 'tap', 'e1']), sim_list: as('d1', ['sim', 'list']),
      click: as('d1', ['browser', 'click', 'e1']), type: as('d1', ['browser', 'type', 'e1', 'hi']), evals: as('d1', ['browser', 'eval', '1+1']),
      snapshot: as('d1', ['browser', 'snapshot']), shot: as('d1', ['browser', 'screenshot']), open: as('d1', ['browser', 'open', 'https://example.com']),
      asked: as('d1', ['browser', 'click', 'e1', '--asked', said]), asked_computer: as('d1', ['computer', 'apps', '--asked', said]),
      asked_sim: as('d1', ['sim', 'tap', 'e1', '--asked', said]), never_wrote: as('d1', ['browser', 'click', 'e1', '--asked', 'do it all yourself please']),
      one_word: as('d1', ['browser', 'click', 'e1', '--asked', 'yourself']),
      // --asked before the verb, and before a path the CLI resolves.
      first: as('d1', ['browser', '--asked', 'not their words at all', 'click', 'e1']),
      install: as('d1', ['sim', 'install', '--asked', said, './Nope.app']),
    }
    // The worker the line names, started as it says, runs the same call.
    const job = /--job "([^"]+)"/.exec(got.click)?.[1] ?? /--job "([^"]+)"/.exec(got.computer)?.[1] ?? null
    const all = cli(['routing', '--json']).out
    for (const j of all.jobs ?? []) if (j.name === job) j.entries = [{ agent: 'fake', model: 'fake', effort: 'low' }]
    cli(['routing', 'set', JSON.stringify({ jobs: all.jobs, rules: all.rules ?? [], reviews: all.reviews ?? false })])
    cli(['send', 'd1', `dv2x brigadier:start+--job+"${(job ?? '').replaceAll(' ', '+')}"+--title+drive+'dv2w+say:1'`])
    await waitFor(() => workerOf('dv2w'), 60000, 300)
    const w = workerOf('dv2w')
    got.worker_click = w ? as(w, ['browser', 'click', 'e1']) : null
    got.worker_sim = w ? as(w, ['sim', 'tap', 'e1']) : null
    await idle('d1', 60000)
    // Routing left with only Review and Images: refused, so there's never no job.
    const jobs = cli(['routing', '--json']).out
    const emptied = cli(['routing', 'set', JSON.stringify({ jobs: (jobs.jobs ?? []).filter((j) => ['Review', 'Images'].includes(j.name)), rules: jobs.rules ?? [], reviews: false })]).out
    got.no_jobs = { set: emptied?.ok ? true : emptied?.message ?? emptied?.error ?? JSON.stringify(emptied), left: (cli(['routing', '--json']).out.jobs ?? []).map((j) => j.name),
      click: as('d1', ['browser', 'click', 'e1']), start: as('d1', ['start', '--title', 'x', 'x']) }
    cli(['routing', 'set', JSON.stringify({ jobs: jobs.jobs, rules: jobs.rules ?? [], reviews: jobs.reviews ?? false })])
    cli(['settings', 'computer_use', 'false'])
    r.devices = got
    checks.d21_lead_computer_off_before_worker = process.platform === 'linux' ? /isn't on Linux/.test(got.computer_off) : /Computer use is off/.test(got.computer_off) && !sent(got.computer_off)
    checks.d21_lead_computer_sent_on = process.platform === 'linux' ? /isn't on Linux/.test(got.computer) : runnable(got.computer)
    checks.d21_lead_sim_drive_sent_on = runnable(got.sim_tap) && !sent(got.sim_list)
    checks.d22_lead_page_drive_sent_on = [got.click, got.type, got.evals].every(runnable)
    checks.d22_lead_look_stays = ![got.snapshot, got.shot, got.open].some(sent)
    checks.d21_asked_with_users_words_runs = ![got.asked, got.asked_computer, got.asked_sim].some(sent)
    checks.d21_asked_needs_users_words = [got.never_wrote, got.one_word, got.first].every((o) => runnable(o) && /Not sent: those aren't/.test(o)) && !sent(got.install)
    // The default jobs can't be removed, so a lead always has one to start a worker on.
    checks.d21_never_without_a_job = got.no_jobs.set !== true && got.no_jobs.left.includes('Write code') && runnable(got.no_jobs.click)
    checks.d21_worker_on_the_job_does_it = !!w && !sent(got.worker_click) && !sent(got.worker_sim)
  })

  // a finished worker's worktree, clean, merged and idle, is its lead's next worker's: moved with the build
  // output seed's rules keep, nothing else of the old one's left. A process or a lock in it, a dirty, untracked or
  // unmerged change: a fresh one, not later. Two starts never share one; the earlier worker gets its own back;
  // deleting the lead leaves nothing. Start times reused against fresh, and the disk the held slots take.
  await part('reuse', async () => {
    // Windows can't tell what runs in a folder: no worktree is reused there.
    if (process.platform === 'win32') return
    const cargo = `env -u CARGO_TARGET_DIR '${CARGO}'`
    const proj = async (dir) => {
      let p = {}
      for (let i = 0; i < 5 && !p.ok; i++) p = await cliAsync(['projects', 'add', dir])
      await cliAsync(['projects', 'set', p.project?.id ?? '', '--trusted', 'true'])
      return p.project?.id ?? ''
    }
    const rrepo = gitRepo('l2-reuse')
    // A crate, an npm project with a lockfile, 20,000 tracked files, ignored notes (not build output) and two ignored includes, one a link.
    must(`mkdir -p src dep big && printf '[package]\\nname = "r"\\nversion = "0.1.0"\\nedition = "2021"\\n' > Cargo.toml && echo 'fn main() { print!("{}", include_str!("../v.txt").trim()); }' > src/main.rs && echo 1 > v.txt && printf '{"name":"r","version":"1.0.0","dependencies":{"dep":"file:./dep"}}' > package.json && printf '{"name":"dep","version":"1.0.0"}' > dep/package.json && npm install -s --no-audit --no-fund && for i in $(seq 20000); do echo $i > big/f$i; done && printf 'target/\\nnode_modules/\\nnotes/\\n.env.local\\nlink-inc\\n' > .gitignore && printf '.env.local\\nlink-inc\\n' > .worktreeinclude && ${cargo} build -q && git add . && git commit -qm project && echo repo > .env.local && ln -s /etc/hosts link-inc`, rrepo)
    const nrepo = gitRepo('l2-reuse-nolock')
    must(`printf '{"name":"n"}' > package.json && printf 'node_modules/\\n' > .gitignore && git add . && git commit -qm project`, nrepo)
    const leads = {}
    for (const [id, dir] of [['u1', rrepo], ['u2', nrepo]]) {
      cli(['start', id, '--backend', 'fake', '--project', await proj(dir), ...fakeOpts()])
      await idle(id)
      cli(['models', '--session', id, '--fresh'], {}, 180000)
      await turn(id, `${id}0x say:1`)
      const grant = fs.readFileSync(`${DATA}/sessions/${id}/grant`, 'utf8').trim().split(' ')[1]
      leads[id] = { grant, wt: fs.realpathSync(wtPath(id)) }
    }
    const dir = make(`${ROOT}/reuse-files`)
    const merge = (lead) => `git -C '${leads[lead].wt}' merge -q --no-edit "$(git branch --show-current)"`
    const commit = (f) => `echo ${f} > ${f}.txt && git add ${f}.txt && git commit -qm ${f}`
    const facts = (f) => `printf 'target=%s notes=%s env=%s link=%s amark=%s lkmark=%s abs=%s nmark=%s status=[%s]\\n' "$(test -d target/debug && echo y)" "$(test -e notes && echo y)" "$(cat .env.local 2>/dev/null)" "$(test -L link-inc && echo y)" "$(test -e node_modules/.a-mark && echo y)" "$(test -e node_modules/.lk-mark && echo y)" "$(test -L target/abs && echo y)" "$(test -e node_modules/.n-mark && echo y)" "$(git status --porcelain | tr '\\n' ' ')" > ${dir}/${f}.facts`
    // mkdir first: a disk with no clones (ext4) starts a worktree without node_modules.
    const scripts = {
      a: `${cargo} build -q && mkdir -p node_modules && touch node_modules/.a-mark && ${commit('a')} && ${merge('u1')}`,
      b: `${facts('b')} && echo 2 > v.txt && ${cargo} build -q && test "$(./target/debug/r)" = 2 && git add v.txt && git commit -qm b && ${merge('u1')}`,
      h: `${cargo} build -q && ${commit('h$1')} && if [ "$1" != unmerged ]; then ${merge('u1')}; fi && case "$1" in dirty) echo x >> a.txt;; untracked) echo u > stray.txt;; ignored) mkdir -p notes && echo old > notes/old.txt;; include) echo mine > .env.local;; sparse) git sparse-checkout set src;; flags) git update-index --assume-unchanged a.txt;; esac`,
      lk: `${cargo} build -q && mkdir -p node_modules && touch node_modules/.lk-mark && ln -s "$(pwd -P)/v.txt" target/abs && ${commit('lk')} && ${merge('u1')}`,
      n: `mkdir -p node_modules && touch node_modules/.n-mark && printf '{"name":"n2"}' > package.json && git add . && git commit -qm n && ${merge('u2')}`,
      // The lead by name, not its folder: a folder path with a space would split as an argument.
      y: `${facts('y$1')} && ${commit('y$1')} && case "$2" in u1) ${merge('u1')};; u2) ${merge('u2')};; *) exit 3;; esac`,
    }
    for (const [k, s] of Object.entries(scripts)) fs.writeFileSync(`${dir}/${k}.sh`, `set -e\n${s}\n`)
    const env = (lead) => ({ ...process.env, CARGO_TARGET_DIR: '', BRIGADIER_DATA: DATA, BRIGADIER_SESSION: `${DATA}/sessions/${lead}`, BRIGADIER_GRANT: leads[lead].grant })
    const args = (n, run) => ['start', '--agent', 'fake', '--model', 'fake', '--title', n, `${n}w brigadier:check+"sh+${dir}/${run.replaceAll(' ', '+')}" say:1`]
    const resultOf = (lead, w) => finishedOf(lead, w)[0]?.text ?? null
    const wt = (w) => wtPath(w)
    const ino = (w) => { try { return fs.statSync(wt(w)).ino } catch { return null } }
    const firstStep = (n) => l2Ledger().find((x) => x.kind === 'recv' && x.b === `${n}w`)?.ts
    // Every worker's worktree folder by inode as it started, and the finished ones' as they were left.
    const all = [], left = new Map()
    const settle = async (lead, w) => { await idle(lead, 60000); await sleep(3000); for (const x of all.filter((y) => y.done)) { const i = ino(x.wid); if (i) left.set(i, x.wid) } }
    const begin = (lead, n, run) => {
      const at = now(), c = spawnSync(`${BIN}/brigadier`, args(n, run), { env: env(lead), stdio: 'ignore', timeout: 60000 })
      return { n, at, ok: c.status === 0 }
    }
    const finish = async (lead, s) => {
      const got = await waitFor(() => workerOf(`${s.n}w`) && resultOf(lead, workerOf(`${s.n}w`)), 180000, 300)
      const wid = workerOf(`${s.n}w`), first = firstStep(s.n)
      const x = { ...s, lead, wid, ino: ino(wid), first_ms: first ? first - s.at : null, done: got.ok, result: (resultOf(lead, wid) ?? '').split('\n').slice(0, 8).join('\n') }
      x.from = left.get(x.ino) ?? null
      all.push(x)
      await settle(lead)
      return x
    }
    const one = async (lead, n, run) => finish(lead, begin(lead, n, run))
    const fact = (f) => fs.existsSync(`${dir}/${f}.facts`) ? fs.readFileSync(`${dir}/${f}.facts`, 'utf8').trim() : ''
    const c = r.reuse = {}

    // Stale build output, untracked and ignored files, includes, and the earlier worker's own back.
    const A = await one('u1', 'ra', 'a.sh')
    c.a_kept_build = fs.existsSync(`${wt(A.wid)}/target/debug`)
    const B = await one('u1', 'rb', 'b.sh')
    c.b = fact('b')
    checks.d15_slot_keeps_its_build_till_taken = c.a_kept_build
    checks.d15_taken_by_the_next = B.from === A.wid
    // b.sh commits and merges only once its build on the old output prints the new value.
    c.b_merged = spawnSync('git', ['-C', leads.u1.wt, 'log', '--format=%s', '-3'], { encoding: 'utf8' }).stdout.split('\n').includes('b')
    checks.d15_stale_build_passes_check = B.done && c.b_merged && /^target=y /.test(c.b)
    checks.d15_nothing_untracked_left = /status=\[\]/.test(c.b)
    checks.d15_includes_fresh_and_links_stay_links = /env=repo /.test(c.b) && /link=y /.test(c.b)
    checks.d15_node_modules_kept_on_same_lockfile = /amark=y /.test(c.b)
    await turn(A.wid, 'ra2x say:1', 60000)
    const branchOf = (w) => JSON.parse(fs.readFileSync(`${DATA}/sessions/${w}/worktree.json`, 'utf8')).branch
    const head = (w) => spawnSync('git', ['-C', wt(w), 'branch', '--show-current'], { encoding: 'utf8' }).stdout.trim()
    c.back = { a: head(A.wid), a_branch: branchOf(A.wid), b: head(B.wid), b_branch: branchOf(B.wid), b_ino_same: ino(B.wid) === B.ino }
    checks.d15_earlier_gets_its_own_back = c.back.a === c.back.a_branch && c.back.b === c.back.b_branch && c.back.b_ino_same && c.back.a !== c.back.b
    await settle('u1')

    // Hazards in a would-be slot: none taken, none waited on.
    const hazards = {}
    for (const kind of ['process', 'index', 'cargo', 'dirty', 'untracked', 'unmerged', 'ignored', 'include', 'sparse', 'flags']) {
      const X = await one('u1', `rh${kind}`, `h.sh ${kind}`)
      let undo = () => {}
      if (kind === 'process') { const p = spawn('sleep', ['120'], { cwd: wt(X.wid), stdio: 'ignore' }); undo = () => p.kill() }
      if (kind === 'index') { const admin = JSON.parse(fs.readFileSync(`${DATA}/sessions/${X.wid}/worktree.json`, 'utf8')).admin; fs.writeFileSync(`${admin}/index.lock`, ''); undo = () => fs.rmSync(`${admin}/index.lock`) }
      if (kind === 'cargo') {
        const p = spawn('python3', ['-c', 'import fcntl,sys,time; f=open(sys.argv[1],"a"); fcntl.flock(f, fcntl.LOCK_EX); time.sleep(120)', `${fs.realpathSync(wt(X.wid))}/target/debug/.cargo-lock`], { cwd: '/', stdio: 'ignore' })
        await sleep(500); undo = () => p.kill()
      }
      const Y = await one('u1', `ry${kind}`, `y.sh ${kind} u1`)
      undo()
      hazards[kind] = { x_slot_build_kept: fs.existsSync(`${wt(X.wid)}/target`), taken_from: Y.from, x_still_there: fs.existsSync(`${wt(X.wid)}/.git`), first_ms: Y.first_ms, done: Y.done }
      // An unmerged branch doesn't stay so: Brigadier's merge queue lands it, and its slot is free.
      if (kind === 'unmerged') checks.d15_unmerged_merged_by_queue = Y.done && spawnSync('git', ['-C', leads.u1.wt, 'log', '--format=%s', '-20'], { encoding: 'utf8' }).stdout.split('\n').includes('hunmerged')
      else checks[`d15_${kind}_not_taken`] = Y.done && Y.from !== X.wid && hazards[kind].x_still_there
    }
    c.hazards = hazards

    // seed's rules on what's kept: a changed lockfile drops node_modules, a link into the old folder drops target.
    const LK = await one('u1', 'rlk', 'lk.sh')
    must(`printf ' ' >> package-lock.json && git commit -qam lock`, leads.u1.wt)
    const YL = await one('u1', 'rylk', `y.sh lk u1`)
    c.lk = { from: YL.from, facts: fact('ylk') }
    checks.d15_changed_lockfile_drops_node_modules = YL.from === LK.wid && /lkmark= /.test(c.lk.facts)
    checks.d15_link_into_old_folder_dropped = YL.from === LK.wid && /abs= /.test(c.lk.facts)
    const N = await one('u2', 'rn', 'n.sh')
    const YN = await one('u2', 'ryn', `y.sh n u2`)
    c.nolock = { from: YN.from, facts: fact('yn') }
    // Taken with its node_modules dropped, or not taken at all (a free would lose it): never kept.
    c.nolock.taken = YN.from === N.wid
    checks.d15_no_lockfile_drops_node_modules = YN.done && /nmark= /.test(c.nolock.facts)

    // Two at once, rounds of two starts with the slots the round before left.
    const rounds = []
    for (let k = 0; k < +(process.env.REUSE_ROUNDS ?? 8); k++) {
      const s = [`rp${k}`, `rq${k}`].map((n) => {
        const at = now(), p = spawn(`${BIN}/brigadier`, args(n, `y.sh ${n} u1`), { env: env('u1'), stdio: 'ignore' })
        return new Promise((res) => p.on('exit', (code) => res({ n, at, ok: code === 0 })))
      })
      const started = await Promise.all(s)
      const [p, q] = await Promise.all(started.map((x) => finish('u1', x)))
      rounds.push({ p: p.from, q: q.from, inos: [p.ino, q.ino], done: p.done && q.done })
    }
    c.rounds = rounds
    checks.d15_two_at_once_never_share = rounds.every((x) => x.done && x.inos[0] !== x.inos[1] && (x.p === null || x.p !== x.q))
    checks.d15_two_at_once_took_slots = rounds.some((x) => x.p && x.q)

    // Disk: what the held slots' kept build output takes, by the volume's own count, against taking it away as today.
    const used = () => +spawnSync('df', ['-k', ROOT], { encoding: 'utf8' }).stdout.trim().split('\n').at(-1).split(/\s+/)[2]
    const held = [...left.values()].filter((w) => fs.existsSync(`${wt(w)}/.git`) && fs.existsSync(`${wt(w)}/target`))
    spawnSync('sync'); await sleep(2000)
    const before = used()
    const du = +spawnSync('sh', ['-c', `du -sk ${held.map((w) => `'${wt(w)}/target' '${wt(w)}/node_modules'`).join(' ')} 2>/dev/null | awk '{s+=$1} END {print s}'`], { encoding: 'utf8' }).stdout.trim()
    for (const w of held) for (const d of ['target', 'node_modules']) fs.rmSync(`${wt(w)}/${d}`, { recursive: true, force: true })
    spawnSync('sync'); await sleep(5000)
    c.disk = { slots: held.length, extra_kb: before - used(), apparent_kb: du }

    // Start times: reused against fresh, first agent step from the start command.
    const ms = (xs) => xs.map((x) => x.first_ms).filter((v) => v != null).sort((a, b) => a - b)
    const median = (xs) => xs.length ? xs[Math.floor(xs.length / 2)] : null
    c.start = { reused: ms(all.filter((x) => x.from)), fresh: ms(all.filter((x) => !x.from)) }
    c.start.median = { reused: median(c.start.reused), fresh: median(c.start.fresh) }
    c.workers = all.map(({ n, wid, from, first_ms, done }) => ({ n, wid, from, first_ms, done }))

    // Deleting the lead takes every worktree, slot or not, and every worker's branch.
    for (const id of ['u1', 'u2']) { await cliAsync(['stop', id]); await cliAsync(['delete', id, '--branch', 'delete']) }
    const listed = (d) => spawnSync('git', ['-C', d, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).stdout.split('\n\n').filter(Boolean).length
    const branches = (d) => spawnSync('git', ['-C', d, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).stdout.trim().split('\n').filter((b) => b && b !== 'main')
    c.deleted = { worktrees: [listed(rrepo), listed(nrepo)], branches: [...branches(rrepo), ...branches(nrepo)], sessions: all.filter((x) => fs.existsSync(`${DATA}/sessions/${x.wid}`)).map((x) => x.wid) }
    checks.d15_delete_leaves_nothing = c.deleted.worktrees.every((n) => n === 1) && c.deleted.branches.length === 0 && c.deleted.sessions.length === 0
    drop(dir); drop(rrepo); drop(nrepo)
  })

  // 19, 22, 24: a failed check, a paste-only message, a mid-sentence command.
  await part('repros', async () => {
    start('q1', repo)
    await idle('q1', 10000)
    await turn('q1', 'q19x brigadier:check+"sh+fail.sh" brigadier:check+"sh+fail.sh"')
    // What each `brigadier check` printed, whatever its words: the agent quotes it after the step.
    const all = items('q1'), said = all.flatMap((i, k) => i.kind === 'tool' && /^brigadier check/.test(i.command ?? '') ? [all.slice(k + 1).find((x) => x.kind === 'text')?.text ?? ''] : [])
    r.i19 = said.map((t) => t.split('\n').filter((l) => l !== 'no').join(' ').slice(0, 200))
    checks.i19_failed_check_not_worded_credited = said.length === 2 && said.every((t) => t.split('\n').every((l) => !/^Credited/.test(l) || /fail|exit/i.test(l)))
    fs.writeFileSync(`${DATA}/paste.txt`, 'a pasted block\n')
    r.i22_attach = cli(['attach', 'q1', 'add', 'pa1', 'paste.txt', '--backend', 'fake', '--path', `${DATA}/paste.txt`]).out?.ok ?? null
    cli(['send', 'q1', '', '--parts', JSON.stringify({ parts: [{ kind: 'paste', attachmentId: 'pa1' }] })])
    await waitFor(() => l2Of('q1').recv.length >= 2, 30000, 200)
    await idle('q1', 30000)
    r.i22_read_by_agent = l2Of('q1').recv.length >= 2
    const user = await asksAgent('q1', ['read', 'q1', '--user'])
    r.i22 = user.out.slice(-400)
    // Both of the user's messages listed, the paste-only one too.
    checks.i22_paste_only_message_in_read_user = r.i22_read_by_agent && (user.out.match(/^\[q1#\d+ user/gm) ?? []).length === 2
    const typed = 'i24x please look /compact later'
    await turn('q1', typed)
    const conv = l2Sids('q1').map((s) => { try { return fs.readFileSync(`${DATA}/sessions/q1/fake/${s}.conv`, 'utf8') } catch { return '' } }).join('\n')
    r.i24 = conv.split('\n').find((l) => l.includes('i24x')) ?? null
    checks.i24_mid_sentence_command_left_in_place = r.i24 === typed
  })

  daemonLog.stop()
  const loops = l2Loops(daemonLog.seen)
  const faults = r.faults ?? []
  r.t4 = { sent: t4.sent, lost: t4.lost.length, doubled: t4.doubled.length, examples: [...t4.lost, ...t4.doubled].slice(0, 10) }
  const all5 = Object.values(t5).flat()
  r.t5 = { ...Object.fromEntries(Object.entries(t5).map(([k, v]) => [k, { n: v.length, p50: pct(v, 0.5), p95: pct(v, 0.95), max: v.length ? Math.max(...v) : null }])), all: { n: all5.length, p95: pct(all5, 0.95), over_3s: all5.filter((v) => v > 3000).length } }
  const injected = faults.filter((f) => !f.kind.startsWith('clean'))
  r.t6 = { injected: injected.length, clean_end: injected.filter((f) => f.ok).length, automatic: injected.filter((f) => f.ok && !f.recovered).length, user_recover: injected.filter((f) => f.ok && f.recovered).length, not_ended: injected.filter((f) => !f.ok).length, clean_runs_ok: faults.filter((f) => f.kind.startsWith('clean') && f.ok).length, loops, archived: r.archived }
  r.t19 = { deaths: deaths.length, with_cause: deaths.filter((d) => d.cause !== null && d.cause !== '').length, list: deaths, worker_start_ms: { n: r.t19_starts?.length ?? 0, p50: pct(r.t19_starts ?? [], 0.5), p95: pct(r.t19_starts ?? [], 0.95) } }
  r.t21 = { starts: r.routing?.length ?? 0, followed: (r.routing ?? []).filter((x) => x.ok).length }
  if (parts.includes('channels') || parts.includes('results')) {
    checks.t4_none_lost_or_doubled = t4.sent > 0 && !t4.lost.length && !t4.doubled.length
    checks.t5_p95_within_3s = all5.length > 0 && r.t5.all.p95 <= 3000
  }
  if (parts.includes('results')) checks.t19_worker_start_p95_within_30s = r.t19.worker_start_ms.n > 0 && r.t19.worker_start_ms.p95 <= 30000
  if (parts.includes('faults')) checks.t6_faults_end_clean = r.t6.injected > 0 && r.t6.clean_end / r.t6.injected >= 0.95 && r.t6.clean_runs_ok === 2
  const of = (re) => faults.filter((f) => re.test(f.kind))
  if (parts.includes('faults')) checks.t6_unchosen_deaths_carry_on = of(/^(agent|host|crash)\d/).every((f) => f.ok && !f.recovered)
  if (parts.includes('faults')) checks.t6_term_waits_for_recover = of(/(term|stop)\d/).every((f) => f.ok && f.recovered)
  checks.t6_no_retry_loops = !loops.length
  if (parts.includes('faults') || parts.includes('deaths')) checks.t19_every_death_has_a_cause = r.t19.deaths > 0 && r.t19.with_cause === r.t19.deaths
  if (parts.includes('routing')) checks.t21_starts_follow_routing = r.t21.starts > 0 && r.t21.followed === r.t21.starts
  for (const k of Object.keys(r)) if (k.endsWith('_error')) checks[`${k.slice(0, -6)}_ran`] = false
  r.leftovers = cleanup()
  drop(repo)
  delete process.env.BRIGADIER_FAKE_ACCOUNTS
  delete process.env.BRIGADIER_REBIRTH_AT
  checks.no_leftovers = r.leftovers.length === 0
  log(r)
  verdict('l2', checks)
}

// A model picked on the same account mid-turn waits for the next turn. An account
// picked while the lead waits on its worker: one row names the
// agent and the account and says "next" until the new account's turn starts, then "switched" once it writes; nothing starts by itself; the worker's
// result goes to the new account, in a fresh conversation. Before it, a CLI's own turn at its resume, taking none
// of our input (Claude's for a background command's notice), doesn't end the turn of the message it resumed for.
async function switchPick() {
  process.env.BRIGADIER_FAKE_ACCOUNTS = '1'
  freshData('switchpick')
  startDaemon()
  await sleep(1500)
  const r = {}
  const read = (id) => cli(['read', id]).all
  const rows = (id) => (cli(['thread', id]).out.items ?? []).filter((i) => !i.hidden)
  const setups = () => fs.readFileSync(`${DATA}/ledger`, 'utf8').split('\n').filter((l) => l.startsWith('setup '))
  // The notice: its CLI ends, so the next message resumes it.
  startFake('n1')
  cli(['send', 'n1', 'm0 say:1'])
  await settled('n1', 30000)
  const fake = `${DATA}/sessions/n1/fake`
  for (const f of fs.readdirSync(fake)) if (f.endsWith('.log')) fs.writeFileSync(`${fake}/${f.slice(0, -4)}.notice`, '')
  cli(['send', 'n1', 'm1 exit:0'])
  await settled('n1', 30000)
  cli(['send', 'n1', 'm2 say:2'])
  await settled('n1', 30000)
  const turns = cli(['thread', 'n1']).out.turns ?? [], ended = status(['n1']).n1?.last
  r.notice = { m2: ended?.text?.startsWith('m2') ? ended.id : null, told: !fs.readdirSync(fake).some((f) => f.endsWith('.notice')),
    turns: turns.map((t) => [t.id, t.origin, t.status]),
    said: rows('n1').filter((i) => i.kind === 'message' && i.role !== 'user').map((i) => [i.turnId, String(i.text).slice(0, 20)]) }
  // A model picked on the same account while a turn runs: that turn goes on, the next takes it [session-design-research D103].
  startFake('p1')
  cli(['models', '--session', 'p1', '--fresh'], {}, 180000)
  cli(['set', 'p1', '--agent', 'fake', '--model', 'fake', '--op', 'opa'])
  cli(['send', 'p1', 'm0 say:1'])
  await settled('p1', 30000)
  cli(['send', 'p1', 'm1 tool_sleep:6'])
  await waitFor(() => BUSY.has(status(['p1']).p1?.state), 15000)
  cli(['set', 'p1', '--agent', 'fake', '--model', 'fake-large', '--op', 'op0'])
  const line = () => rows('p1').filter((i) => i.kind === 'line' && i.reason === 'model').map((i) => ({ live: !!i.live, to: i.to }))
  await sleep(1000)
  const during = line()
  await settled('p1', 30000)
  const after = line()
  cli(['send', 'p1', 'm2 say:1'])
  await settled('p1', 30000)
  r.model = { during, ended: after, next: line(), on: setups().at(-1) }
  // The pick while its worker runs.
  const acct = cli(['accounts', 'add', 'fake', '--name', 'Personal'], {}, 60000).out
  // Its sign-in done, closed as its screen closes it, so its host goes.
  await waitFor(() => fs.existsSync(`${DATA}/accounts/${acct.account}/login`), 30000)
  cli(['setup', 'fake', 'close', '--account', acct.account])
  startFake('k1')
  cli(['send', 'k1', 'm0 ctx:10'])
  await settled('k1', 30000)
  cli(['models', '--session', 'k1', '--fresh'], {}, 180000)
  cli(['send', 'k1', "m1 brigadier:start+--agent+fake+--model+fake+--title+Hang+'w+hang:20'"])
  await waitFor(() => fs.existsSync(`${DATA}/sessions/k1/workers`) && fs.readdirSync(`${DATA}/sessions/k1/workers`).length, 30000)
  await settled('k1', 30000)
  const spawnsBefore = setups().filter((l) => l.split(' ')[1]).length
  r.set = cli(['set', 'k1', '--agent', 'fake', '--model', 'fake', '--account', acct.account, '--op', 'op1']).out
  await sleep(3000)
  const sw = () => rows('k1').filter((i) => i.kind === 'switch')
  r.waiting = { rows: sw().map((i) => ({ state: i.state, agent: i.agent, login: i.login })), state: status(['k1']).k1?.state,
    summaries: read('k1').filter((i) => i.kind === 'input' && i.origin === 'summary').length, spawns: setups().length - spawnsBefore }
  const result = (await waitFor(() => read('k1').find((i) => i.kind === 'input' && i.origin?.startsWith('result:')), 90000)).v
  await settled('k1', 60000)
  await sleep(2000)
  r.after = { result: result && { origin: result.origin, fresh: result.switch?.fresh ?? null }, rows: sw().map((i) => ({ state: i.state, agent: i.agent, login: i.login })),
    summaries: read('k1').filter((i) => i.kind === 'input' && i.origin === 'summary').length, setups: setups().slice(-3),
    finished: rows('k1').some((i) => i.kind === 'team' && i.word === 'finished'),
    live: (cli(['thread', 'k1']).out.turns ?? []).filter((t) => t.status === 'running' || t.held).length }
  // "setup <sid> <model> <effort> <account> <ts>": a fresh conversation is a sid never seen before.
  const [sid, on] = [(l) => l?.split(' ')[1], (l) => l?.split(' ')[4]], all = setups(), last = all.at(-1)
  r.leftovers = cleanup()
  delete process.env.BRIGADIER_FAKE_ACCOUNTS
  log({ drill: 'switchpick', ...r })
  verdict('switchpick', {
    notice_keeps_the_turn: r.notice.told && !!r.notice.m2 && r.notice.said.some(([t, x]) => t === r.notice.m2 && x.startsWith('line')) && !r.notice.turns.some(([, o]) => o === 'agent'),
    model_waits_for_the_next_turn: [r.model.during, r.model.ended].every((l) => l.length === 1 && l[0].live && l[0].to === 'fake-large') && r.model.next.length === 1 && !r.model.next[0].live && r.model.on?.split(' ')[2] === 'fake-large',
    row_names_agent_and_account: r.waiting.rows.length === 1 && r.waiting.rows[0].login === 'Personal' && r.waiting.rows[0].state === 'next',
    nothing_starts_by_itself: r.waiting.summaries === 0 && r.waiting.spawns === 0 && r.after.summaries === 0,
    result_goes_to_the_new_account: r.after.result?.fresh === true && on(last) === acct.account && all.filter((l) => sid(l) === sid(last)).length === 1,
    result_row_shown: r.after.finished,
    one_row_switched: r.after.rows.length === 1 && r.after.rows[0].state === 'switched',
    no_leftovers: r.leftovers.length === 0,
  })
}

const [drill, arg] = process.argv.slice(2)
if (!BIN) throw new Error('set BIN to a folder with the brigadier binaries')
fs.mkdirSync(ROOT, { recursive: true })
// The drills that replace binaries do it in a copy of their own: BIN may be a live install's, or
// `${ROOT}/bin` itself.
if (['killloop', 'hang'].includes(drill)) {
  const own = make(`${ROOT}/drill-bin`)
  for (const f of fs.readdirSync(BIN)) if (/^brigadier[\w-]*(\.exe)?$/.test(f)) fs.copyFileSync(`${BIN}/${f}`, `${own}/${f}`)
  BIN = own
}
const run = { killloop: () => killloop(+(arg ?? 30)), hang, procs: procsDrill, detach, catalogue, scale, sleep: sleepDrill, sleepprep: sleepPrep, sleepcheck: sleepCheck, clock: clockDrill, rebirth: rebirthDrill, skeleton: skeletonDrill, standing, handoff: handoffDrill, summary: summaryDrill, peers: peersDrill, rewindfiles: rewindDrill, speed, agentcheck: agentCheck, npmfind: npmFind, ghlogins: ghLogins, noidentity: noIdentity, consoles, gateway: gatewayDrill, inherit: inheritDrill, asks: asksDrill, askslead: asksLead, draw: drawDrill, continuity: () => continuity(...process.argv.slice(3)), longhaul: () => longhaul(...process.argv.slice(3)), state: () => stateDrill(...process.argv.slice(3)).catch((e) => { cleanup(); log({ drill: 'state', arm: process.argv[3], seed: +(process.argv[4] ?? 1), backend: process.argv[5] ?? 'fake', result: 'failed', error: e.message }); process.exitCode = 1 }), device: deviceDrill, devicesgo: devicesGo, quitall: quitAll, l2: l2Drill, switchpick: switchPick, failstart: failStart }[drill]
if (!run) throw new Error('drills: killloop [minutes], hang, procs, detach, catalogue, scale, sleep, sleepprep, sleepcheck, clock, rebirth, skeleton, standing, handoff, summary, peers, rewindfiles, speed, agentcheck, npmfind, ghlogins, noidentity, consoles, gateway, inherit, asks, askslead, continuity <arm> [seed] [backend], longhaul <arm> [seed] [backend], draw, device, devicesgo, quitall, l2, switchpick, failstart')
await run()
