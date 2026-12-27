#!/usr/bin/env node
// The task bench: the same small shop, the same request and the same model in Brigadier, the plain CLIs, Orca and T3.
//   node bench/tasks/run.mjs day      three everyday jobs
//   node bench/tasks/run.mjs night    one long job, sent once, never answered
//   node bench/tasks/run.mjs hard     four harder jobs scored only by hidden code checks
// Run it again and it goes on: only chats without a good result run. `cell <name>` runs one (again), `table <round>` prints.
// Env: RUN_DIR (results), BENCH_SCRATCH (a short path), BIN (Brigadier's binaries), APP (its installed program; without it
//   this checkout's, after `pnpm build`), APPS (the folder with Orca and T3),
//   BENCH_MODELS (claude=…,codex=…), BENCH_EFFORT, BENCH_HOME (a signed-in home), SAMPLES, PAR, CELLS (a part of the names).
// DRY=1: stand-in CLIs and apps (fake.mjs), no model, no sign-in, all in a home of its own.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { check, setUp, setupGit } from './check.mjs'
import { ANSWER, ANSWER_MS, CONTINUES, JOBS } from './jobs.mjs'
import { conversations, extras, recordFiles } from './records.mjs'

const HERE = import.meta.dirname, ROOT = path.resolve(HERE, '../..'), DRY = process.env.DRY === '1'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)), MIN = 60000
const env = process.env
// What starts this may be an agent's own shell: none of its settings or its chat may reach the agents here.
for (const k of Object.keys(env)) if (/^(CLAUDE|BRIGADIER_)/.test(k)) delete env[k]
env.SRC ??= ROOT
env.BIN ??= `${ROOT}/target/${DRY ? 'debug' : 'release'}`
const need = (k) => { if (!env[k]) throw new Error(`set ${k}`); return env[k] }
const OUT = `${need('RUN_DIR')}/tasks`, SCRATCH = need('BENCH_SCRATCH')
const MODELS = (env.BENCH_MODELS ?? 'claude=claude-opus-5-6,codex=gpt-6.2-sol').split(',').map((m) => m.split('='))
const EFFORT = env.BENCH_EFFORT ?? 'high'
const APPS = { day: ['brigadier', 'plain', 'orca', 't3'], night: ['overnight', 'brigadier', 'plain', 'orca', 't3'], hard: ['brigadier', 'plain', 'orca', 't3'] }
const NAMES = { brigadier: 'Brigadier', overnight: 'Brigadier, Overnight on', plain: 'Plain CLI', orca: 'Orca', t3: 'T3' }
// How long nothing may be written before a chat counts as settled, as stalled though its app says it works, and its cap.
const T = DRY ? { answer: 1500, quiet: 4000, stalled: 12000, cap: 3 * MIN } : { answer: ANSWER_MS, quiet: MIN, stalled: 30 * MIN, cap: 90 * MIN, night: { quiet: 10 * MIN, cap: 9 * 60 * MIN } }
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
const say = (s) => console.log(`${new Date().toTimeString().slice(0, 8)} ${s}`)
const LIMIT = /usage limit|rate.?limit|hit your .*limit|limit reached/i

const cells = (round) => Array.from({ length: +(env.SAMPLES ?? 3) }, (_, k) => Object.keys(JOBS).filter((j) => JOBS[j].round === round).flatMap((job) => MODELS.flatMap(([agent]) => APPS[round].map((app) => `${job}-${app}-${agent}-${k + 1}`)))).flat().filter((c) => c.includes(env.CELLS ?? ''))

async function cell(name) {
  const [job, app, agent, k] = name.split('-'), night = JOBS[job].round === 'night', model = Object.fromEntries(MODELS)[agent]
  const quiet = (night && T.night?.quiet) || T.quiet, cap = (night && T.night?.cap) || T.cap
  const out = `${OUT}/${name}`, was = `${SCRATCH}/${name}`
  fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(was, { recursive: true, force: true })
  fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(was, { recursive: true })
  env.DRILL_TURN_MIN = String(Math.ceil(cap / MIN))
  if (env.BENCH_HOME) env.HOME = env.BENCH_HOME
  const bins = DRY ? (await import('./fake.mjs')).install(was) : { claude: which('claude'), codex: which('codex'), antigravity: which('agy'), orca: `${env.APPS}/orca/opt/Orca/resources/bin/orca-ide`, t3: `${env.APPS}/t3/t3-linux-x64/t3` }
  const { transcripts, t3Samples } = await import('../../drills/rivals.mjs')
  const { brigadier, plain, rival } = await import('./apps.mjs')
  const ours = ['brigadier', 'overnight'].includes(app)
  const root = ours ? `${SCRATCH}/l3/i/${name}` : was, dir = ours ? `${root}/home/shop` : `${root}/shop`, folder = `${root}/app`
  if (ours) fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(folder, { recursive: true })
  setUp(job, dir, false, true)
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'owner@example.invalid'], ['config', 'user.name', 'Owner'], ['add', '-A'], ['commit', '-qm', 'The shop so far']]) spawnSync('git', ['-C', dir, ...a])
  setupGit(job, dir)
  const homes = { claude: `${ours ? `${root}/home` : env.HOME}/.claude/projects`, codex: `${env.CODEX_HOME ?? `${env.HOME}/.codex`}/sessions`, antigravity: app === 't3' ? `${folder}/t3/userdata/providers/antigravity` : ours ? [`${env.HOME}/.gemini/antigravity-cli`, `${root}/home`, `${root}/data`] : `${env.HOME}/.gemini/antigravity-cli` }
  const book = transcripts({ root, dir, homes, more: () => (app === 't3' ? t3Samples(folder) : []) })
  const old = new Set(recordFiles({ root, homes }).map((c) => c.file))
  const r = { cell: name, job, app, agent, k: +k, asked: { model, effort: EFFORT, permissions: 'full' }, step_ins: [], notes: [] }
  const ctx = { cell: name, app, agent, model, effort: EFFORT, night, dir: fs.realpathSync(dir), folder, book, homes, bin: ours || app === 'plain' ? bins[agent] : bins[app], others: DRY ? { claude: bins.claude, codex: bins.codex } : {} }
  let a = null, convs = []
  const leave = async (code) => { try { await a?.end() } catch (e) { say(`${name}: ${e}`) } process.exit(code) }
  process.on('SIGTERM', () => leave(1))
  // The code as the person has it now, outside the agent's folder.
  const works = async () => { fs.rmSync(`${out}/shop`, { recursive: true, force: true }); fs.cpSync(a.folder(), `${out}/shop`, { recursive: true, filter: (f) => !/\/(\.git|node_modules)$/.test(f) }); return check(job, `${out}/shop`) }
  const talks = () => conversations({ root, dir: a?.folder() ?? dir, homes, old, workers: a?.workers?.() })
  const changed = () => spawnSync('diff', ['-rq', '-x', '.git', dirStart, `${out}/shop`]).status !== 0
  const dirStart = `${out}/start`
  fs.cpSync(dir, dirStart, { recursive: true, filter: (f) => !/\/\.git$/.test(f) })
  try {
    a = await (ours ? brigadier : app === 'plain' ? plain : rival)(ctx)
    r.sent = Date.now()
    await a.send(JOBS[job].text)
    say(`${name}: sent`)
    const seen = new Map()
    let continues = 0
    for (let settled = 0; ; await sleep(DRY ? 300 : 2000)) {
      // Busy first: what ends between the two is then seen by `open`, never taken for a finished chat.
      const now = Date.now(), busy = a.busy(), open = a.open()
      for (const i of open) {
        if (!seen.has(i.id)) { const s = { kind: i.kind, at: now - r.sent, text: i.text.slice(0, 500) }; seen.set(i.id, s); r.step_ins.push(s); say(`${name}: ${i.kind}, ${i.text.replace(/\s+/g, ' ').slice(0, 80)}`) }
        const s = seen.get(i.id)
        if (!night && !s.answered && now - r.sent - s.at >= T.answer) { s.answered = now - r.sent; await a.answer(i, ANSWER) }
      }
      convs = talks()
      const last = Math.max(r.sent, ...convs.map((c) => c.last)), still = now - Math.max(last, settled)
      // By night an app may hide a question from its driver; its record has it.
      if (night) for (const c of convs) if (c.main) for (const [id, q] of c.asks) if (!seen.has(id) && !open.length && ![...seen.values()].some((s) => Math.abs(s.at + r.sent - q.ts) < 10000)) { const s = { kind: 'question', at: q.ts - r.sent, text: q.questions.map((x) => x.question).join(' ').slice(0, 500) }; seen.set(id, s); r.step_ins.push(s); say(`${name}: question, ${s.text.slice(0, 80)}`) }
      const waits = open.length || (night && convs.some((c) => c.main && c.asks.size))
      if (now - r.sent > cap) { r.ended = 'ran out of time'; break }
      // What waits for the person by night waits till the morning.
      if (waits && night && !convs.some((c) => c.requests.length && now - c.last < quiet)) { r.ended = 'stopped to ask'; break }
      if (waits) continue
      if (busy) { if (still > T.stalled) { r.ended = 'stalled'; break } continue }
      if (still < (a.error() && !convs.length ? 0 : quiet)) continue
      if (a.error() && !convs.length) throw new Error(a.error())
      const got = await works(), good = Object.values(got).every((x) => !x), main = convs.findLast((c) => c.main), words = (a.said() || main?.said || '').trim()
      const asks = /\?/.test(words.split(/\n\s*\n/).at(-1)) || main?.requests.at(-1)?.calls.some((c) => /brigadier draw .*--ask/.test(c))
      if (good || (changed() && !asks) || LIMIT.test(a.error() ?? '')) { r.ended = LIMIT.test(a.error() ?? '') ? 'usage limit' : 'finished'; break }
      if (night) { r.ended = asks ? 'stopped to ask' : 'stalled'; if (asks) r.step_ins.push({ kind: 'question', at: main.last - r.sent, text: words.slice(-500) }); break }
      if (continues++ >= CONTINUES) { r.ended = 'gave up'; break }
      const s = { kind: 'continue', at: Date.now() - r.sent, text: words.slice(-500) }
      r.step_ins.push(s); say(`${name}: continue`)
      await sleep(T.answer)
      settled = Date.now(); s.answered = settled - r.sent
      await a.send(ANSWER)
    }
    Object.assign(r, { parts: await works(), said: (a.said() || convs.findLast((c) => c.main)?.said || '').slice(-4000), error: a.error() ?? undefined })
    if (a.overnight?.()) { const o = a.overnight(); r.overnight = { state: o.state, parts: o.items, decided: o.decided, over: o.over } }
  } catch (e) { r.failed = String(e?.stack ?? e).slice(0, 2000); say(`${name}: failed, ${String(e).slice(0, 300)}`) }
  convs = talks()
  const use = book.usage(), mine = convs.filter((c) => c.main), others = convs.filter((c) => !c.main), set = (key) => [...new Set(mine.flatMap((c) => [...c[key]]))]
  const ranModel = mine.length && set('models').length ? set('models') : [book.ran()].filter(Boolean)
  const ranEffort = set('efforts')
  const ranPerms = [...new Set([...set('permissions'), ...(a?.permissions?.() ?? [])])]
  const appLevel = a?.level?.() ?? undefined
  // By day the person waits for the main conversation's last word; by night whatever still works for them counts.
  const end = Math.max(...(night || !mine.length ? convs : mine).map((c) => c.last), ...(agent === 'antigravity' ? book.turns().map((t) => t.to) : []), r.sent ?? 0)
  Object.assign(r, { ms: end - r.sent, waited: r.step_ins.reduce((n, s) => n + (s.answered ? s.answered - s.at : 0), 0), usage: use, ...price(use), ran: { model: ranModel, effort: ranEffort, permissions: ranPerms, ...(appLevel ? { app_level: appLevel } : {}) },
    helpers: { n: others.length, tokens: others.reduce((n, c) => n + c.requests.reduce((m, q) => m + q.tokens, 0), 0) }, ...extras(convs), peeked: convs.some((c) => c.peeked) })
  if (!r.failed && !use) r.failed = 'no record of any request'
  const modelOk = ranModel.length ? ranModel.length === 1 && ranModel[0].includes(model) : null
  const effortOk = ranEffort.length ? ranEffort.length === 1 && ranEffort[0] === EFFORT : null
  const permsOk = (() => {
    if (agent === 'claude') {
      if (!ranPerms.length) return null
      if (!ranPerms.every((p) => p === 'bypassPermissions')) return false
      return ours ? (appLevel ? appLevel === 'full' : null) : app === 't3' && appLevel ? appLevel === 'full-access' : true
    }
    if (agent === 'codex') {
      if (!ranPerms.length) return null
      if (!ranPerms.every((p) => p === 'danger-full-access/never' || p === 'danger-full-access/granular:none')) return false
      return ours ? (appLevel ? appLevel === 'full' : null) : app === 't3' && appLevel ? appLevel === 'full-access' : true
    }
    if (ours || app === 't3') {
      const want = ours ? 'full' : 'full-access'
      if (ranPerms.some((p) => p !== 'always-proceed' && p !== 'request-review')) return false
      if (ranPerms.length && ranPerms.every((p) => p === 'always-proceed')) return appLevel ? appLevel === want : ours ? null : true
      return appLevel ? appLevel === want : null
    }
    return ranPerms.length ? ranPerms.every((p) => p === 'always-proceed') : null
  })()
  r.proven = [modelOk, effortOk, permsOk].includes(false) ? false : [modelOk, effortOk, permsOk].includes(null) ? null : true
  fs.writeFileSync(`${out}/records.jsonl`, `${book.lines().join('\n')}\n`)
  fs.rmSync(dirStart, { recursive: true, force: true })
  fs.writeFileSync(`${out}/cell.json`, JSON.stringify(r, null, 1))
  say(`${name}: ${r.failed ? 'did not run' : `${r.ended}, ${good(r)} of ${Object.keys(r.parts).length} parts work`}`)
  try { await a?.end() } catch (e) { say(`${name}: ${e}`) }
  if (env.KEEP !== '1') for (const d of [was, root]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  process.exit(r.failed ? 1 : 0)
}

const which = (n) => spawnSync('sh', ['-c', `command -v ${n}`], { encoding: 'utf8' }).stdout.trim()
const good = (r) => Object.values(r.parts ?? {}).filter((x) => !x).length
// List price (bench/price.py), each model's own; what has no price is named.
function price(use) {
  const o = spawnSync('python3', ['-c', 'import json, sys; sys.path.insert(0, sys.argv[1]); from price import price; print(json.dumps([price(p, m)[:2] for m, p in json.load(sys.stdin).items()]))', path.dirname(HERE)], { input: JSON.stringify(use?.by_model ?? {}), encoding: 'utf8' })
  const all = JSON.parse(o.stdout || '[]')
  return { usd: all.length ? all.reduce((n, [usd]) => n + (usd ?? 0), 0) : null, unpriced: all.reduce((n, [, u]) => n + Object.values(u).reduce((x, y) => x + y, 0), 0) }
}

// A chat the usage limit cut, or that never ran, runs again.
const done = (c) => { const r = read(`${OUT}/${c}/cell.json`); return r && !r.failed && r.ended !== 'usage limit' }

async function round(which_) {
  const todo = cells(which_).filter((c) => !done(c)), kids = new Set()
  say(`${cells(which_).length} chats, ${todo.length} to run`)
  const stop = () => {
    todo.length = 0; process.exitCode = 1
    for (const k of kids) k.kill('SIGTERM')
    setTimeout(() => { for (const k of kids) try { process.kill(-k.pid, 'SIGKILL') } catch {} }, 15000).unref()
  }
  process.on('SIGINT', stop); process.on('SIGTERM', stop)
  await Promise.all(Array.from({ length: +(env.PAR ?? (DRY ? 6 : 1)) }, async () => {
    for (let c; (c = todo.shift());) {
      const k = spawn(process.execPath, [import.meta.filename, 'cell', c], { env, stdio: 'inherit', detached: true })
      kids.add(k); await new Promise((r) => k.on('exit', r)); kids.delete(k)
      // Whatever a chat left running is in its own group.
      try { process.kill(-k.pid, 'SIGKILL') } catch {}
    }
  }))
  table(which_)
}

const time = (ms) => (ms == null || Number.isNaN(ms) ? '-' : ms < MIN ? `${(ms / 1000).toFixed(0)} s` : `${Math.floor(ms / MIN)}:${String(Math.round((ms % MIN) / 1000)).padStart(2, '0')}`)
const count = (n) => (n == null ? '-' : n < 1000 ? String(Math.round(n)) : n < 1e6 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1e6).toFixed(2)}M`)
const middle = (list) => { const s = list.filter((x) => x != null).sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null }
function table(round_) {
  const rows = cells(round_).map((c) => read(`${OUT}/${c}/cell.json`) ?? { cell: c, job: c.split('-')[0], app: c.split('-')[1], agent: c.split('-')[2], missing: true })
  const kinds = (r, k) => r.step_ins?.filter((s) => s.kind === k).length ?? 0
  const line = (r) => (r.missing || r.failed ? [r.cell, r.missing ? 'not run yet' : `did not run: ${r.failed.split('\n')[0].slice(0, 80)}`] : [
    r.cell, `${good(r)}/${Object.keys(r.parts).length}`, time(r.ms), count(r.usage.tokens), `$${r.usd.toFixed(2)}${r.unpriced ? '+' : ''}`, `${r.step_ins.length} (${['question', 'permission', 'continue', 'mockup'].map((k) => kinds(r, k)).join('/')})`, time(r.waited),
    r.ended + (r.step_ins.length && round_ === 'night' ? `, first asked at ${time(r.step_ins[0].at)}` : r.ended === 'stalled' ? ` at ${time(r.ms)}` : ''),
    `${r.helpers.n}, ${count(r.helpers.tokens)}`, ...[r.drawings, r.mockups].map((x) => (x.n || x.tokens ? `${x.n}, ${time(x.ms)}, ${count(x.tokens)}` : 'no')), `${r.ran.model?.join(',') || '?'} ${r.ran.effort?.join(',') || '?'} ${[...(r.ran.permissions ?? []), ...(r.ran.app_level ? [`app:${r.ran.app_level}`] : [])].join(',') || '?'}${r.proven === true ? '' : r.proven === false ? ' NOT AS ASKED' : ' not shown'}${r.peeked ? ', SAW THE CHECKS' : ''}`])
  const HEAD = ['Chat', 'Works', 'Time', 'Tokens', 'List price', 'Step-ins (question/permission/continue/mockup)', 'Person took', 'Ended', 'Helpers', 'Drawings (time, tokens)', 'Mockups (time, tokens)', 'Ran']
  const groups = [...new Set(rows.map((r) => `${r.job}|${r.agent}|${r.app}`))].map((g) => { const all = rows.filter((r) => `${r.job}|${r.agent}|${r.app}` === g), ok = all.filter((r) => !r.missing && !r.failed), [job, agent, app] = g.split('|'), mid = (f) => middle(ok.map(f))
    return [job, NAMES[app], agent, `${ok.length} of ${all.length}`, ok.length ? `${ok.filter((r) => good(r) === Object.keys(r.parts).length).length} of ${ok.length}` : '-', ok.length ? `${mid(good)}/${Object.keys(ok[0].parts).length}` : '-', time(mid((r) => r.ms)), count(mid((r) => r.usage.tokens)), ok.length ? `$${mid((r) => r.usd).toFixed(2)}` : '-', String(mid((r) => r.step_ins.length) ?? '-')] })
  const md = (head, body) => [head, head.map(() => '---'), ...body].map((l) => `| ${[...l, ...Array(head.length - l.length).fill('')].join(' | ')} |`).join('\n')
  const text = `${md(HEAD, rows.map(line))}\n\nMiddle of the repeats:\n\n${md(['Job', 'App', 'CLI', 'Chats', 'All parts work', 'Parts', 'Time', 'Tokens', 'List price', 'Step-ins'], groups)}\n`
  fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(`${OUT}/${round_}.md`, text)
  console.log(text)
}

const [what, name] = process.argv.slice(2)
if (what === 'cell' && JOBS[name?.split('-')[0]]) await cell(name)
else if (what === 'table' && APPS[name]) table(name)
else if (APPS[what]) await round(what)
else { console.error('node bench/tasks/run.mjs day | night | hard | cell <name> | table <day|night|hard>'); process.exit(2) }
