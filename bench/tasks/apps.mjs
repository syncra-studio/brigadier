// The four apps, each driven as its user would, behind one shape: send(text), busy(), open() (what waits for the person),
// answer(item, text), said() (its last words), folder() (the finished code), end().
//
// Full access is set in every app in its own way so no app sits inside a sandbox another isn't in:
// - Plain Claude:       --permission-mode bypassPermissions --allow-dangerously-skip-permissions
// - Plain Codex:        trusted folder in $CODEX_HOME/config.toml + approvalPolicy: 'never', sandbox: 'danger-full-access'
//                       on thread/start (and thread/settings/update) + sandboxPolicy: { type: 'dangerFullAccess' } on turn/start
// - Plain Antigravity:  --dangerously-skip-permissions (init event + DB step 14 record always-proceed)
// - Brigadier:          settings.json default_level: 'full' + `brigadier start --level full` (session.json records level: 'full')
// - Orca:               `orca-ide agent launch` starts Claude (bypassPermissions), Codex (danger-full-access/never) and Antigravity (always-proceed) as shipped
// - T3:                 `orchestration.launchThread` passes runtimeMode: 'full-access' (recorded in statev2.sqlite)
// Each chat's CLI/app record is checked by records.mjs + run.mjs so r.proven passes only when recorded settings match,
// fails when they conflict (NOT AS ASKED), and stays null (not shown) when nothing recorded them.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { createInterface } from 'node:readline'

const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
const PERMISSION = 'permission', QUESTION = 'question', MOCKUP = 'mockup'

// A CLI's own process, one JSON line each way.
function lines(bin, args, cwd, on) {
  const p = spawn(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  let err = ''
  p.stderr.on('data', (d) => { err = (err + d).slice(-1000) })
  p.on('error', (e) => on({ gone: String(e) })); p.on('exit', (c) => on({ gone: `it ended with ${c}: ${err}` }))
  createInterface({ input: p.stdout }).on('line', (l) => { let m; try { m = JSON.parse(l) } catch { return } on(m) })
  return { write: (o) => p.stdin.write(`${JSON.stringify(o)}\n`), kill: () => p.kill() }
}

// Claude Code at full access: bypassPermissions with the CLI's own flag that allows it.
function claude({ bin, dir, model, effort }) {
  let going = false, said = '', error = null
  const items = new Map()
  const p = lines(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--permission-prompt-tool', 'stdio', '--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions', '--model', model, '--effort', effort], dir, (m) => {
    if (m.gone) { error = m.gone; going = false }
    if (m.type === 'system' && m.subtype === 'init') going = true
    if (m.type === 'result') { going = false; said = m.result ?? said; if (m.is_error) error = said || String(m.errors) }
    if (m.type === 'control_request' && m.request?.subtype === 'can_use_tool') { const ask = m.request.tool_name === 'AskUserQuestion'; items.set(m.request_id, { id: m.request_id, kind: ask ? QUESTION : PERMISSION, input: m.request.input, text: ask ? m.request.input.questions.map((q) => q.question).join(' ') : `${m.request.tool_name} ${JSON.stringify(m.request.input)}` }) }
    if (m.type === 'control_cancel_request') items.delete(m.request_id)
  })
  return {
    send: (text) => { going = true; error = null; p.write({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) },
    busy: () => going, open: () => [...items.values()], said: () => said, error: () => error, end: p.kill,
    answer: (i, text) => { items.delete(i.id); p.write({ type: 'control_response', response: { subtype: 'success', request_id: i.id, response: { behavior: 'allow', updatedInput: i.kind === QUESTION ? { ...i.input, answers: Object.fromEntries(i.input.questions.map((q) => [q.question, text])) } : i.input } } }) },
  }
}

// Codex at full access over app-server: the folder trusted in config.toml (app-server ignores `-c projects…`),
// approvalPolicy never, and danger-full-access / dangerFullAccess so nothing runs in a sandbox.
async function codex({ bin, dir, model, effort, night, homes }) {
  const codexHome = homes.codex.slice(0, -'/sessions'.length), cfg = `${codexHome}/config.toml`, header = `[projects.${JSON.stringify(dir)}]`
  fs.mkdirSync(codexHome, { recursive: true })
  if (!fs.existsSync(cfg) || !fs.readFileSync(cfg, 'utf8').includes(header)) fs.appendFileSync(cfg, `\n${header}\ntrust_level = "trusted"\n`)
  let n = 0, turn = false, said = '', error = null, thread
  const waits = new Map(), items = new Map()
  const p = lines(bin, ['app-server'], dir, (m) => {
    if (m.gone) { error = m.gone; turn = false; for (const w of waits.values()) w(new Error(m.gone)); return }
    if (!m.method) { waits.get(m.id)?.(m.error ? new Error(m.error.message) : null, m.result); waits.delete(m.id); return }
    const q = m.params ?? {}
    if (m.id !== undefined) {
      if (m.method === 'item/tool/requestUserInput') items.set(m.id, { id: m.id, kind: QUESTION, questions: q.questions, text: q.questions.map((x) => x.question).join(' ') })
      else if (/\/requestApproval$/.test(m.method)) items.set(m.id, { id: m.id, kind: PERMISSION, method: m.method, asked: q.permissions, text: `${m.method.split('/')[1]} ${q.command ?? q.reason ?? ''}` })
      else p.write({ id: m.id, error: { code: -32601, message: 'not here' } })
    }
    if (m.method === 'serverRequest/resolved') items.delete(q.requestId)
    if (q.threadId !== thread) return
    if (m.method === 'turn/started') turn = true
    if (m.method === 'turn/completed') { turn = false; if (q.turn?.status === 'failed') error = q.turn.error?.message ?? 'the turn failed' }
    if (m.method === 'item/completed' && q.item?.type === 'agentMessage') said = q.item.text
  })
  const call = (method, params) => new Promise((res, rej) => { waits.set(++n, (e, r) => (e ? rej(e) : res(r))); p.write({ id: n, method, params }) })
  await call('initialize', { clientInfo: { name: 'bench', version: '1' }, capabilities: { experimentalApi: true } })
  p.write({ method: 'initialized' })
  thread = (await call('thread/start', { cwd: dir, model, approvalPolicy: 'never', sandbox: 'danger-full-access' })).thread.id
  return {
    send: async (text) => {
      turn = true; error = null
      // Its /goal: the terminal sets it on the thread, which then works on by itself.
      if (night) { await call('thread/settings/update', { threadId: thread, model, effort, approvalPolicy: 'never', sandbox: 'danger-full-access' }); await call('thread/goal/set', { threadId: thread, objective: text, status: 'active' }) } else await call('turn/start', { threadId: thread, input: [{ type: 'text', text }], model, effort, approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } })
    },
    busy: () => turn, open: () => [...items.values()], said: () => said, error: () => error, end: p.kill,
    answer: (i, text) => { items.delete(i.id); p.write({ id: i.id, result: i.kind === QUESTION ? { answers: Object.fromEntries(i.questions.map((x) => [x.id, { answers: [text] }])) } : i.method === 'item/permissions/requestApproval' ? { permissions: i.asked, scope: 'turn' } : { decision: 'accept' } }) },
  }
}

// Antigravity at full access: stream-json headless mode with --dangerously-skip-permissions.
function antigravity({ bin, dir, model, effort }) {
  let going = false, said = '', error = null, permMode = null
  const p = lines(bin, ['--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model, '--effort', effort, '--dangerously-skip-permissions'], dir, (m) => {
    if (m.gone) { error = m.gone; going = false }
    if (m.event === 'init' && m.init?.permission_mode) permMode = m.init.permission_mode
    if (m.event === 'result') {
      going = false
      said = m.result?.response ?? said
      if (m.result?.status && m.result.status !== 'SUCCESS') error = `${m.result.status}: ${String(m.result.error ?? m.result.finished_reason ?? '').slice(0, 300)}`
    }
  })
  return {
    send: (text) => { going = true; error = null; p.write({ event: 'user', message: { content: text } }) },
    busy: () => going, open: () => [], said: () => said, error: () => error, end: p.kill, answer: () => {},
    permissions: () => (permMode ? [permMode] : []),
  }
}

function t3Level(folder) {
  let db
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    db = new DatabaseSync(`${folder}/t3/userdata/statev2.sqlite`, { readOnly: true, timeout: 5000 })
    const modes = new Set()
    for (const tbl of ['orchestration_v2_projection_threads', 'provider_session_runtime', 'projection_threads']) {
      try { for (const r of db.prepare(`SELECT DISTINCT runtime_mode FROM ${tbl} WHERE runtime_mode IS NOT NULL`).all()) modes.add(r.runtime_mode) } catch {}
    }
    return modes.size ? [...modes].sort().join(',') : null
  } catch { return null } finally { try { db?.close() } catch {} }
}

export async function plain(c) {
  const a = await ({ claude, codex, antigravity }[c.agent])(c)
  return { ...a, folder: () => c.dir, send: (text) => a.send(c.night && c.agent === 'claude' ? `/goal ${text}` : text) }
}

// Orca and T3, driven by drills/rivals.mjs. A question holds its reply back till it's answered.
export async function rival(c) {
  const { orca, t3 } = await import('../../drills/rivals.mjs')
  const a = await (c.app === 'orca' ? orca : t3)({ bin: c.bin, folder: c.folder, dir: c.dir, backend: c.agent, model: c.model, effort: c.effort, book: c.book })
  if (c.night && c.app === 'orca') return orcaGoal(c, a)
  let going = false, said = '', error = null, n = 0
  const items = new Map()
  const wait = (questions, then) => { const id = ++n; items.set(id, { id, kind: QUESTION, text: questions.map((q) => q.question).join(' '), then }) }
  const send = (text) => {
    going = true; error = null
    a.send(text, (questions) => new Promise((then) => wait(questions, then))).then((t) => {
      said = t
      // Codex's question in Orca ends its turn: the answer is the next message.
      if (a.asked() && !a.answered()) wait([{ question: t }], send)
    }, (e) => { error = String(e.message ?? e); if (/asks for something/.test(error)) items.set(++n, { id: n, kind: PERMISSION, text: error }) }).finally(() => { going = false })
  }
  return { send: (text) => send(c.night ? `/goal ${text}` : text), busy: () => going, open: () => [...items.values()], said: () => said, error: () => error ?? a.failed(), folder: () => c.dir, level: () => (c.app === 't3' ? t3Level(c.folder) : null), end: () => a.end(), answer: (i, text) => { items.delete(i.id); i.then?.(text) } }
}

// Orca by night: the CLI's /goal, typed into the terminal Orca opens it in. A first prompt can't carry it, as Codex takes
// that for plain words, and rivals.mjs waits for the message itself, which a command's record doesn't hold. Nobody
// answers, so all that's read here is whether the CLI still works; its last words and its questions are in its record.
function orcaGoal(c, a) {
  let term = null
  const run = (args, ms = 60000) => {
    const r = spawnSync(c.bin, [...args, '--json'], { env: { ...process.env, ORCA_USER_DATA_PATH: `${c.folder}/orca` }, cwd: c.dir, encoding: 'utf8', timeout: ms })
    const o = (() => { try { return JSON.parse(r.stdout) } catch { return null } })()
    return { ok: r.status === 0 && o?.ok !== false, out: o?.result ?? o, error: o?.error?.message ?? r.stderr }
  }
  const must = (what, r) => { if (!r.ok) throw new Error(`Orca did not ${what}: ${r.error}`); return r }
  const idle = (ms) => run(['terminal', 'wait', '--terminal', term, '--for', 'tui-idle', '--timeout-ms', String(ms)], ms + 10000)
  const type = (...text) => must('take the text', run(['terminal', 'send', '--terminal', term, '--text', ...text]))
  return {
    send: async (text) => {
      term = must(`start ${c.agent}`, run(['agent', 'launch', '--agent', c.agent, '--worktree', `path:${c.dir}`, '--surface', 'terminal', '--model', c.model, '--effort', c.effort], 120000)).out?.outcome?.handle
      must(`get ${c.agent} ready`, idle(60000))
      // Typed, then the request pasted after it: a command that comes inside a paste may count as plain words.
      type('/goal '); await new Promise((r) => setTimeout(r, 1000)); type(text, '--enter')
    },
    busy: () => !idle(1000).ok, open: () => [], said: () => '', error: () => a.failed(), folder: () => c.dir, end: () => a.end(), answer: () => {},
  }
}

// Brigadier as a fresh install, at full access (default_level: 'full' + --level full so lead and workers all run unrestricted):
// nothing else set but the CLI's place, the folder added and trusted, the model and effort picked.
// The real app is open beside it: agents' browser, drawings and mockups run in its window.
// Only the cell's own CLI is signed in, so every worker and reviewer is of the same maker as in the other apps.
export async function brigadier(c) {
  const { Instance, BUSY, sleep } = await import('../l3/live.mjs')
  const inst = new Instance(c.cell, c.agent), lead = 'bench'
  let n = 0, sent = 0, picked = false
  fs.mkdirSync(inst.data, { recursive: true, mode: 0o700 }); fs.mkdirSync(`${inst.root}/bin`)
  if (c.agent === 'codex') {
    fs.writeFileSync(`${inst.root}/bin/codex`, `#!/bin/sh\nexport CODEX_HOME='${c.homes.codex.slice(0, -'/sessions'.length)}'\nexec '${c.bin}' "$@"\n`, { mode: 0o755 })
  } else if (c.agent === 'antigravity') {
    inst.env.CODEX_HOME = `${inst.home}/.codex`
    const from = `${process.env.HOME}/.gemini`
    if (fs.existsSync(from)) fs.symlinkSync(from, `${inst.home}/.gemini`)
  } else {
    inst.env.CODEX_HOME = `${inst.home}/.codex`
    const from = `${process.env.HOME}/.claude/.credentials.json`
    fs.mkdirSync(`${inst.home}/.claude`, { recursive: true })
    if (fs.existsSync(from)) fs.symlinkSync(from, `${inst.home}/.claude/.credentials.json`)
  }
  // In place before the first start, so no other CLI on this machine is ever run and every worker inherits full access.
  fs.writeFileSync(`${inst.data}/settings.json`, JSON.stringify({ default_level: 'full', agent_paths: { ...c.others, [c.agent]: c.agent === 'codex' ? `${inst.root}/bin/codex` : c.bin } }))
  inst.daemon()
  for (let i = 0; i < 100 && !fs.existsSync(`${inst.data}/daemon.sock`); i++) await sleep(100)
  const listed = () => { inst.b(['agents'], 180000); return inst.b(['models', '--fresh'], 180000).out.groups?.find((g) => g.provider === c.agent)?.models?.length > 0 }
  for (let i = 0; !listed(); i++) { if (i > 20) { await inst.down(); throw new Error(`Brigadier lists no ${c.agent} models`) } await sleep(2000) }
  const [app, ...rest] = process.env.APP ? [process.env.APP] : [createRequire(import.meta.url)('electron'), process.env.SRC], log = fs.openSync(`${inst.root}/app.log`, 'a')
  const screen = Object.fromEntries(['DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])))
  const shown = spawn(app, [...rest, ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], { env: { ...inst.env, ...screen, BRIGADIER_BEHIND: '1' }, detached: true, stdio: ['ignore', log, log], cwd: inst.home })
  shown.on('error', () => {}); shown.unref(); inst.daemons.push(shown.pid)
  for (let i = 0; !inst.procs().some((p) => p.cmd.includes('--type=renderer')); i++) { if (i > 60) { await inst.down(); throw new Error("Brigadier's window did not open") } await sleep(500) }
  const project = inst.project(c.dir), overnight = () => read(`${inst.data}/sessions/${lead}/overnight.json`)
  const cards = (id) => inst.b(['read', id]).all.filter((i) => ['approval', 'question', 'plan'].includes(i.kind) && i.id && !i.answered)
  const words = (q) => (q.request?.items ?? q.items ?? []).map((i) => i.question ?? i.text ?? '').join(' ') || q.request?.command || q.request?.action || q.kind
  const board = () => inst.b(['mockup', lead]).out.board
  const answered = new Set()
  return {
    inst,
    send: (text) => {
      const cid = `o-${n++}`
      const r = inst.b(sent++ ? ['send', lead, text, '--cid', cid] : ['start', lead, '--backend', c.agent, '--project', project, '--model', c.model, '--effort', c.effort, '--level', 'full', '--text', text, '--cid', cid, ...(c.app === 'overnight' ? ['--overnight'] : [])]).out
      if (!r.ok) throw new Error(`Brigadier took no message: ${r.message ?? r.error}`)
    },
    busy: () => BUSY.has(inst.state(lead)) || inst.workers(lead).some((w) => BUSY.has(inst.state(w.wid))) || overnight()?.state === 'night',
    open: () => {
      const own = [...cards(lead).map((q) => ({ ...q, of: lead })), ...(inst.thread(lead).questions ?? []).filter((q) => q.held).map((q) => ({ id: q.id, kind: 'question', request: q, of: lead })), ...inst.workers(lead).filter((w) => inst.state(w.wid) === 'waiting_answer').flatMap((w) => cards(w.wid).filter((q) => q.kind === 'approval').map((q) => ({ ...q, of: w.wid })))]
      const list = [...new Map(own.filter((q) => !answered.has(q.id)).map((q) => [q.id, { id: q.id, of: q.of, kind: q.kind === 'approval' ? PERMISSION : /how many directions/i.test(words(q)) ? MOCKUP : QUESTION, card: q, text: words(q) }])).values()]
      const b = picked ? null : board(), designs = (b?.frames ?? []).filter((f) => f.kind === 'direction'), first = designs.find((f) => f.state === 'ready')
      if (first && !b.picked && !designs.some((f) => f.state === 'drawing') && !BUSY.has(inst.state(lead))) list.push({ id: `pick ${first.id}`, kind: MOCKUP, frame: first.id, text: `pick one of ${designs.length} designs` })
      return list
    },
    answer: async (i, text) => {
      const r = i.frame ? await inst.asApp(['mockup', lead, 'build', JSON.stringify({ frame: i.frame })]) : inst.b(['answer', i.of, i.id, ...(i.kind === PERMISSION || i.card.kind === 'plan' ? ['allow'] : ['--answers', JSON.stringify(Array((i.card.request?.items ?? i.card.items)?.length || 1).fill(text))])]).out
      if (i.frame) picked = true
      answered.add(i.id)
      if (r.ok === false) throw new Error(`Brigadier took no answer: ${r.message ?? r.error}`)
    },
    said: () => (inst.thread(lead).items ?? []).findLast((i) => i.kind === 'message' && i.role === 'assistant' && i.text?.trim())?.text ?? '',
    error: () => ((inst.thread(lead).items ?? []).some((i) => i.kind === 'switch' && i.reason === 'usage-limit') ? 'usage limit' : null),
    folder: () => read(`${inst.data}/sessions/${lead}/session.json`)?.cwd ?? c.dir,
    level: () => read(`${inst.data}/sessions/${lead}/session.json`)?.level ?? null,
    // Its log has the id of its conversation from the start; its saved thread only once a turn has ended.
    workers: () => inst.workers(lead).map((w) => { try { return fs.readFileSync(`${inst.data}/sessions/${w.wid}/log`, 'latin1') } catch { return '' } }).join(''),
    overnight, end: () => inst.down(),
  }
}
