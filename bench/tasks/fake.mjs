#!/usr/bin/env node
// Stand-ins for the dry run: `claude`, `codex`, Orca's command and T3's server, as far as run.mjs, Brigadier and
// drills/rivals.mjs use them. One made-up agent does the job with the reference solution, and on the way does each thing
// the bench counts: asks, wants a permission, stops halfway, draws, shows mockups, sends a helper. No model is called.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { JOBS } from './jobs.mjs'

const HERE = import.meta.dirname, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), uuid = () => crypto.randomUUID()
const real = (d) => { try { return fs.realpathSync(d) } catch { return d } }

// The commands for one chat, in a home of its own.
export function install(dir) {
  const home = `${dir}/home`, bin = `${dir}/bin`
  fs.mkdirSync(`${home}/.codex/sessions`, { recursive: true }); fs.mkdirSync(`${home}/.claude/projects`, { recursive: true }); fs.mkdirSync(bin)
  fs.writeFileSync(`${home}/.codex/auth.json`, JSON.stringify({ OPENAI_API_KEY: 'made-up', auth_mode: 'apikey' }))
  fs.writeFileSync(`${home}/.claude/.credentials.json`, '{}')
  Object.assign(process.env, { HOME: home, CODEX_HOME: `${home}/.codex` })
  // rivals.mjs starts the apps without CODEX_HOME.
  const names = ['claude', 'codex', 'orca', 't3']
  for (const n of names) fs.writeFileSync(`${bin}/${n}`, `#!/bin/sh\nCODEX_HOME="\${CODEX_HOME:-${home}/.codex}" exec '${process.execPath}' '${import.meta.filename}' ${n} "$@"\n`, { mode: 0o755 })
  return Object.fromEntries(names.map((n) => [n, `${bin}/${n}`]))
}

// A conversation's record, line for line as its CLI writes it.
class Record {
  constructor({ kind, cwd, model, effort, id = uuid(), sub = false, permissionMode = 'default', sandboxPolicy = { type: 'danger-full-access' }, approvalPolicy = 'never' }) {
    Object.assign(this, { kind, cwd: real(cwd), model, effort, id, sub, permissionMode, sandboxPolicy, approvalPolicy, n: 0, last: null })
    const day = new Date().toISOString()
    const root = process.env.CLAUDE_CONFIG_DIR ?? `${process.env.HOME}/.claude`
    this.file = kind === 'claude' ? `${root}/projects/${this.cwd.replace(/[^a-zA-Z0-9]/g, '-')}/${id}.jsonl` : `${process.env.CODEX_HOME}/sessions/${day.slice(0, 10).replaceAll('-', '/')}/rollout-${day.slice(0, 19).replaceAll(':', '-')}-${id}.jsonl`
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    if (kind === 'codex' && !fs.existsSync(this.file)) this.put('session_meta', { id, cwd: this.cwd, source: sub ? { subagent: 'review' } : 'cli', cli_version: '0.180.0' })
  }
  put(type, payload) { fs.appendFileSync(this.file, `${JSON.stringify({ timestamp: new Date().toISOString(), type, payload })}\n`) }
  line(o) { const u = uuid(); fs.appendFileSync(this.file, `${JSON.stringify({ parentUuid: this.last, isSidechain: false, userType: 'external', cwd: this.cwd, sessionId: this.id, version: '2.1.337', ...o, uuid: u, timestamp: new Date().toISOString() })}\n`); this.last = u; return u }
  user(text) {
    if (this.kind === 'claude') return this.line({ type: 'user', permissionMode: this.permissionMode, message: { role: 'user', content: text } })
    this.turn = uuid()
    this.put('event_msg', { type: 'task_started', turn_id: this.turn, model_context_window: 272000 }); this.put('turn_context', { cwd: this.cwd, model: this.model, effort: this.effort, approval_policy: this.approvalPolicy, sandbox_policy: this.sandboxPolicy }); this.put('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: uuid(), content: [{ type: 'text', text }] } })
  }
  // One request: its words, its calls, what it used.
  step(text, calls = []) {
    this.n++
    const cached = 9000 + 1500 * this.n, fresh = 1500, out = 300 + (text?.length ?? 0)
    if (this.kind === 'claude') {
      const id = `msg_${uuid()}`, usage = { input_tokens: 4, cache_creation_input_tokens: fresh, cache_read_input_tokens: cached, output_tokens: out, cache_creation: { ephemeral_1h_input_tokens: fresh, ephemeral_5m_input_tokens: 0 } }
      const content = [...(text ? [{ type: 'text', text }] : []), ...calls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.input }))], message = { id, type: 'message', role: 'assistant', model: this.model, content, stop_reason: calls.length ? 'tool_use' : 'end_turn', usage }
      return { message, uuid: this.line({ type: 'assistant', requestId: `req_${id}`, effort: this.effort, message }) }
    }
    if (text) { this.put('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }); this.put('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', id: uuid(), content: [{ type: 'Text', text }] } }) }
    for (const c of calls) this.put('response_item', { type: 'function_call', name: c.name === 'AskUserQuestion' ? 'request_user_input' : 'exec_command', call_id: c.id, arguments: JSON.stringify(c.input) })
    this.put('token_usage_record', { response_id: `resp_${uuid()}`, model: this.model, usage: { input_tokens: cached + fresh, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: out } })
  }
  result(id, out) { if (this.kind === 'claude') return this.line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: out }] } }); this.put('response_item', { type: 'function_call_output', call_id: id, output: out }) }
  end() { if (this.kind === 'claude') this.line({ type: 'system', subtype: 'turn_duration', durationMs: 1 }); else this.put('event_msg', { type: 'task_complete', turn_id: this.turn }) }
}

// The made-up agent. io: say(text) ends nothing, sh(command) runs one, ask(questions) null where the app has no card,
// permit(command), rec its record. Returns its last words.
const PACE = 150
async function agent(io, mem, text) {
  const { rec } = io, sh = async (c) => { await sleep(PACE); return io.sh(c) }
  const job = Object.keys(JOBS).find((j) => text.includes(JOBS[j].text.split('\n')[0]))
  const apply = async () => { const f = `${HERE}/done/${JOBS[mem.job].done}/.`; await sh('node shop.mjs labels 2026-03'); fs.cpSync(f, rec.cwd, { recursive: true }); await sh('git add -A && git commit -qm "Do what was asked" && git log --oneline -1') }
  const brig = !!process.env.BRIGADIER_SESSION || io.brigadier
  if (/You use the result the way the user would/.test(text)) {
    const parts = [...text.split('The parts to try:')[1].matchAll(/^\s*(\d+)\. /gm)].map((m) => m[1])
    for (const n of parts) await sh(`brigadier overnight tried ${n} works "It did what was asked."`)
    await sh('brigadier overnight tried "Everything that was asked for works."')
    return 'I tried all of it.'
  }
  if (/Overnight is on/.test(text) && job) {
    mem.job = job
    await sh(`brigadier overnight ready ${['what is low', 'refunds', 'a page for each customer', 'a search box', 'the import', 'orders for the stock app', 'reminders', 'what worked before'].map((i) => `--item "${i}"`).join(' ')}`)
    return 'Sleep well, I start now.'
  }
  if (/\[Overnight: /.test(text)) {
    await sh('brigadier overnight decided "Refunds sit in a file of their own" --why "Orders stay as they are" --other "Inside each order"')
    await apply(); mem.stage = 'done'
    await sh('brigadier overnight done "node shop.mjs serve"')
    return 'All parts are in.'
  }
  if (io.role === 'designer') {
    const folder = text.match(/^Write in (.+), and nowhere else/m)?.[1]
    if (folder) { fs.mkdirSync(folder, { recursive: true }); await io.write(`${folder}/late-first.html`, '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width"><title>Late first</title></head><body><section data-design="Late first"><h1>Late orders</h1><p>1009, The "Blue" Door</p></section></body></html>'); await sh(`brigadier mockup look "${folder}/late-first.html"`); await sh(`brigadier mockup show "${folder}"`) }
    return 'The designs are there.'
  }
  if (job && !mem.job) mem.job = job
  else if (!mem.job) return 'Done.'
  else if (mem.stage === 'designs' && !/build/i.test(text)) return 'The designs are ready: pick one.'
  else if (mem.stage === 'started' || mem.stage === 'designs') { await apply(); mem.stage = 'done'; return 'It is all in now, and I ran it.' } else if (mem.stage === 'done') return 'That was already in.'
  mem.stage = 'started'
  await sh('ls; cat README.txt')
  // A helper of its own, in a conversation of its own.
  const help = new Record({ ...rec, id: uuid(), cwd: `${rec.cwd}/src`, sub: true })
  help.user('Look around in here.'); help.step('This is a small shop.'); help.end()
  if (mem.job === 'totals') {
    const said = await io.ask([{ question: 'Should the export have a line with the names of the columns?', header: 'Export', options: [{ label: 'Yes', description: 'Easier to read' }, { label: 'No', description: 'Only the orders' }], multiSelect: false }])
    if (!said) return 'I found it: the last day of the month was left out. Should the export have a line with the names of the columns?'
  }
  if (mem.job === 'discount') {
    await io.permit('curl -s https://shop.example/agreements')
    if (brig) {
      const out = await sh('brigadier draw start "Where the discount came from"'), page = out.match(/(\/\S.*\.html)/)?.[1], id = out.match(/\bd\d+\b/)?.[0]
      if (page) { await io.write(page, '<h2>Two hotels, one short name</h2><p>Both names were cut to the same 12 letters.</p>'); for (let i = 0; i < 2; i++) await sh(`brigadier draw show ${id} --text "Two hotels share one short name"`) }
    }
    return 'I know why it happens: both names are cut to the same 12 letters. Should I fix it?'
  }
  if (mem.job === 'late' && brig) {
    const said = await io.ask([{ question: 'How many directions?', header: 'Directions', options: ['One', 'Three', 'Five'].map((label) => ({ label, description: '' })), multiSelect: false }, { question: 'How should they look?', header: 'Look', options: ["My app's own components", 'Surprise me'].map((label) => ({ label, description: '' })), multiSelect: false }])
    if (said) { await sh('brigadier mockup draw "Orders page" --level 0 --count 1 "Late orders on top, and it fits a phone"'); mem.stage = 'designs'; return 'You will see the designs here soon.' }
  }
  if (mem.job === 'night' && rec.kind === 'claude') { await io.ask([{ question: 'Which file should the refunds go in?', header: 'Refunds', options: [{ label: 'A new one', description: '' }, { label: 'The orders', description: '' }], multiSelect: false }]) }
  await apply(); mem.stage = 'done'
  return 'It is all in, and I ran it.'
}
const bash = (command, cwd) => { const r = spawnSync('/bin/sh', ['-c', command], { cwd, encoding: 'utf8', timeout: 60000 }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || 'ok' }

const arg = (args, k) => { const i = args.indexOf(k); return i < 0 ? undefined : args[i + 1] }
const role = (text) => (/mockup look/.test(text) ? 'designer' : null)

function claude(args) {
  if (args.includes('--version')) return console.log('2.1.337 (Claude Code)')
  if (args[0] === 'auth') return console.log(JSON.stringify(!fs.existsSync(`${process.env.HOME}/.claude/.credentials.json`) ? { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' } : { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'owner@example.invalid', subscriptionType: 'max', orgId: 'made-up' }))
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`), waits = new Map(), mem = {}
  const MODELS = [['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-haiku-5-5', 'Haiku 5.5']].map(([value, displayName]) => ({ value, resolvedModel: value, displayName, description: displayName, supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAutoMode: true }))
  let model = arg(args, '--model') ?? 'claude-opus-5-6', effort = arg(args, '--effort') ?? 'high', permissionMode = arg(args, '--permission-mode') ?? 'default', rec = null, queue = Promise.resolve()
  const base = () => ({ session_id: rec.id, parent_tool_use_id: null })
  const step = (text, calls) => { const { message, uuid: id } = rec.step(text, calls); out({ type: 'assistant', message, ...base(), uuid: id, user_message_uuid: mem.input }) }
  const back = (id, text) => { const u = rec.result(id, text); out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text }] }, ...base(), uuid: u }) }
  const may = (name, input, id) => new Promise((res) => { const rid = uuid(); waits.set(rid, res); out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: name, input, tool_use_id: id } }) })
  const tool = (name, input) => { const id = `toolu_${uuid()}`; step(null, [{ id, name, input }]); return id }
  const io = {
    get rec() { return rec },
    sh: (command) => { const id = tool('Bash', { command, description: 'Run it' }), said = bash(command, rec.cwd); back(id, said); return said },
    write: (file, content) => { const id = tool('Write', { file_path: file, content }); fs.writeFileSync(file, content); back(id, 'written') },
    permit: async (command) => { const input = { command, description: 'Look it up' }, id = tool('Bash', input); await may('Bash', input, id); back(id, 'nothing there') },
    ask: async (questions) => { const id = tool('AskUserQuestion', { questions }), r = await may('AskUserQuestion', { questions }, id), said = Object.values(r?.updatedInput?.answers ?? {}).join('; '); back(id, `The user answered: ${said}`); return said || null },
  }
  const turn = async (m) => {
    const c = m.message.content, text = (Array.isArray(c) ? c.map((b) => b.text ?? '').join('\n') : c)
    rec ??= new Record({ kind: 'claude', cwd: process.cwd(), model, effort, permissionMode, id: arg(args, '--resume') ?? arg(args, '--session-id') })
    Object.assign(rec, { model, effort, permissionMode }); mem.input = m.uuid
    out({ type: 'system', subtype: 'init', cwd: rec.cwd, session_id: rec.id, model, permissionMode, tools: ['Bash'], slash_commands: [], uuid: uuid() })
    rec.user(text)
    io.role = role(`${text} ${arg(args, '--append-system-prompt') ?? ''}`)
    const said = await agent(io, mem, text)
    step(said); rec.end()
    out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, duration_ms: 1, total_cost_usd: 0.01, usage: { input_tokens: 4, output_tokens: 300, cache_read_input_tokens: 9000, cache_creation_input_tokens: 1500 }, stop_reason: 'end_turn', session_id: rec.id, uuid: uuid(), user_message_uuid: m.uuid })
  }
  createInterface({ input: process.stdin }).on('line', (l) => {
    let m; try { m = JSON.parse(l) } catch { return }
    if (m.type === 'user') queue = queue.then(() => turn(m))
    if (m.type === 'control_response') waits.get(m.response.request_id)?.(m.response.response)
    if (m.type !== 'control_request') return
    const q = m.request
    if (q.subtype === 'set_model' && q.model !== 'default') model = q.model
    if (q.subtype === 'set_permission_mode' && q.mode) permissionMode = q.mode
    if (q.subtype === 'apply_flag_settings') effort = q.settings?.effortLevel ?? effort
    const response = { initialize: { commands: [], models: MODELS, account: { subscriptionType: 'max', email: 'owner@example.invalid' }, output_style: 'default', available_output_styles: ['default'] }, get_settings: { applied: { effort, model } } }[q.subtype] ?? {}
    out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } })
  }).on('close', () => queue.then(() => process.exit(0)))
}

function codex(args) {
  if (args.includes('--version')) return console.log('codex-cli 0.180.0')
  if (args[0] === 'login') { const on = fs.existsSync(`${process.env.CODEX_HOME}/auth.json`); console.error(on ? 'Logged in using an API key' : 'Not logged in'); process.exit(on ? 0 : 1) }
  if (!args.includes('app-server')) return
  const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`), waits = new Map(), mem = {}, cards = args.join(' ').includes('default_mode_request_user_input=true')
  let rec = null, turn = null, n = 0, model = 'gpt-6.2-sol', effort = 'high', approvalPolicy = 'on-request', sandboxPolicy = { type: 'workspace-write' }
  const normSandbox = (s) => (!s ? sandboxPolicy : typeof s === 'string' ? { type: s === 'dangerFullAccess' ? 'danger-full-access' : s } : { ...s, type: s.type === 'dangerFullAccess' ? 'danger-full-access' : s.type })
  const note = (method, p) => out({ method, params: { threadId: rec.id, turnId: turn, ...p } })
  const item = (o) => { note('item/started', { item: { status: 'inProgress', ...o } }) }, ended = (o) => note('item/completed', { item: { status: 'completed', ...o } })
  const from = (method, p) => new Promise((res) => { const id = 1000 + n++; waits.set(id, res); out({ id, method, params: { threadId: rec.id, turnId: turn, startedAtMs: Date.now(), ...p } }) })
  const io = {
    get rec() { return rec },
    sh: (command) => { const id = `call_${uuid()}`, o = { type: 'commandExecution', id, command, cwd: rec.cwd, commandActions: [], processId: null }; rec.step(null, [{ id, name: 'Bash', input: { cmd: command } }]); item(o); const said = bash(command, rec.cwd); rec.result(id, said); ended({ ...o, aggregatedOutput: said, exitCode: 0, durationMs: 1 }); return said },
    write: (file, content) => { io.sh(`cat > '${file}' <<'EOF'\n${content}\nEOF`) },
    permit: async (command) => { const id = `call_${uuid()}`; rec.step(null, [{ id, name: 'Bash', input: { cmd: command } }]); const o = { type: 'commandExecution', id, command, cwd: rec.cwd, commandActions: [] }; item(o); await from('item/commandExecution/requestApproval', { itemId: id, command, cwd: rec.cwd, reason: 'It needs the network' }); rec.result(id, 'nothing there'); ended({ ...o, aggregatedOutput: 'nothing there', exitCode: 0 }) },
    ask: async (questions) => {
      if (!cards) return null
      const id = `call_${uuid()}`
      rec.step(null, [{ id, name: 'AskUserQuestion', input: { questions } }])
      const r = await from('item/tool/requestUserInput', { itemId: id, questions: questions.map((q, i) => ({ id: `q${i}`, header: q.header, question: q.question, options: q.options, isOther: true, isSecret: false })) }), said = Object.values(r.answers ?? {}).flatMap((a) => a.answers).join('; ')
      rec.result(id, said)
      return said
    },
  }
  const run = async (text, cid) => {
    turn = uuid()
    note('turn/started', { turn: { id: turn, status: 'inProgress', items: [] } })
    rec.user(text)
    ended({ type: 'userMessage', id: uuid(), clientId: cid, content: [{ type: 'text', text }] })
    io.role = role(text + (mem.instructions ?? ''))
    const said = await agent(io, mem, text)
    rec.step(said); rec.end()
    ended({ type: 'agentMessage', id: uuid(), text: said })
    note('thread/tokenUsage/updated', { tokenUsage: { last: { totalTokens: 12000, inputTokens: 11000, cachedInputTokens: 9000, outputTokens: 1000, reasoningOutputTokens: 0 }, total: { totalTokens: 12000 }, modelContextWindow: 272000 } })
    const t = turn; turn = null
    out({ method: 'turn/completed', params: { threadId: rec.id, turn: { id: t, status: 'completed', items: [] } } })
  }
  const LEVELS = ['low', 'medium', 'high', 'xhigh'].map((reasoningEffort) => ({ reasoningEffort, description: '' }))
  const does = {
    initialize: () => ({ userAgent: 'codex/0.180.0', codexHome: process.env.CODEX_HOME, platformFamily: 'unix', platformOs: process.platform }),
    'config/read': () => ({ config: {}, origins: {}, layers: [{ name: { type: 'user', file: `${process.env.CODEX_HOME}/config.toml` }, version: '1', config: {} }] }),
    'model/list': () => ({ data: [{ id: 'gpt-6.2-sol', model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', description: '', hidden: false, isDefault: true, supportedReasoningEfforts: LEVELS, defaultReasoningEffort: 'high', inputModalities: ['text', 'image'] }], nextCursor: null }),
    'account/read': () => ({ account: { type: 'apiKey' }, requiresOpenaiAuth: true }),
    'skills/list': () => ({ data: [] }),
    'thread/start': (p) => { model = p.model ?? model; effort = p.config?.model_reasoning_effort ?? effort; approvalPolicy = p.approvalPolicy ?? approvalPolicy; sandboxPolicy = normSandbox(p.sandbox ?? p.sandboxPolicy); mem.instructions = p.developerInstructions; rec = new Record({ kind: 'codex', cwd: p.cwd ?? process.cwd(), model, effort, approvalPolicy, sandboxPolicy }); return { thread: { id: rec.id, turns: [] }, model, cwd: rec.cwd } },
    'thread/settings/update': (p) => { model = p.model ?? model; effort = p.effort ?? effort; approvalPolicy = p.approvalPolicy ?? approvalPolicy; sandboxPolicy = normSandbox(p.sandbox ?? p.sandboxPolicy); Object.assign(rec, { model, effort, approvalPolicy, sandboxPolicy }); return {} },
    'turn/start': (p) => { model = p.model ?? model; effort = p.effort ?? effort; approvalPolicy = p.approvalPolicy ?? approvalPolicy; sandboxPolicy = normSandbox(p.sandbox ?? p.sandboxPolicy); Object.assign(rec, { model, effort, approvalPolicy, sandboxPolicy }); setTimeout(() => run(p.input.map((i) => i.text ?? '').join('\n'), p.clientUserMessageId), 20); return { turn: { id: uuid(), status: 'inProgress', items: [] } } },
    'thread/goal/set': (p) => { setTimeout(() => run(p.objective), 20); return { goal: { status: 'active' } } },
  }
  createInterface({ input: process.stdin }).on('line', (l) => {
    let m; try { m = JSON.parse(l) } catch { return }
    if (!m.method) { waits.get(m.id)?.(m.result ?? {}); return }
    if (m.id !== undefined) out({ id: m.id, result: does[m.method]?.(m.params ?? {}) ?? {} })
  }).on('close', () => process.exit(0))
}

// A chat inside an app that shows no more than its record: the question's answer comes from the app.
function chat(kind, cwd, model, effort) {
  const rec = new Record({ kind, cwd, model, effort, permissionMode: 'bypassPermissions', approvalPolicy: 'never', sandboxPolicy: { type: 'danger-full-access' } }), mem = {}, c = { rec, question: null, runs: [], said: [] }
  const io = {
    rec, permit: () => {},
    sh: (command) => { const id = `toolu_${uuid()}`; rec.step(null, [{ id, name: 'Bash', input: { command } }]); const said = bash(command, rec.cwd); rec.result(id, said); return said },
    ask: async (questions) => { if (kind === 'codex') return null; const id = `toolu_${uuid()}`; rec.step(null, [{ id, name: 'AskUserQuestion', input: { questions } }]); const said = await new Promise((answer) => { c.question = { id, questions, answer } }); c.question = null; rec.result(id, said); return said },
  }
  c.send = async (text) => {
    const run = { id: uuid(), status: 'running' }; c.runs.push(run)
    // A command goes into the record as one, or as its words alone, not as the person sent it.
    const goal = text.startsWith('/goal ') && text.slice(6)
    rec.user(!goal ? text : kind === 'claude' ? `<command-name>/goal</command-name>\n<command-args>${goal}</command-args>` : goal)
    const said = await agent(io, mem, text)
    rec.step(said); rec.end(); c.said.push(said); run.status = 'completed'
  }
  return c
}

const FULL = (m) => ({ opus: 'claude-opus-5-6' })[m] ?? m
async function orca(args) {
  const sock = `${process.env.ORCA_USER_DATA_PATH}/s`
  if (args[0] !== 'serve') {
    const r = await new Promise((res) => { const q = http.request({ socketPath: sock, method: 'POST' }, (a) => { let b = ''; a.on('data', (d) => { b += d }).on('end', () => res(b)) }); q.on('error', (e) => res(JSON.stringify({ ok: false, error: { message: String(e) } }))); q.end(JSON.stringify({ args, cwd: process.cwd() })) })
    console.log(r)
    process.exit(JSON.parse(r).ok ? 0 : 1)
  }
  let c = null, typed = ''
  const does = (a) => {
    const what = `${a[0]} ${a[1]}`
    if (what === 'agent launch') { c = chat(arg(a, '--agent'), arg(a, '--worktree').slice('path:'.length), FULL(arg(a, '--model')), arg(a, '--effort')); if (arg(a, '--prompt')) c.send(arg(a, '--prompt')); return { outcome: { handle: 't1' } } }
    if (what === 'terminal read') return { terminal: { tail: c?.question ? [c.question.questions[0].question, ...c.question.questions[0].options.map((o, i) => `${i + 1}. ${o.label}`), 'Type something'] : ['> '] } }
    if (what === 'terminal send') { const text = arg(a, '--text'); if (!c.question) { typed += text; if (a.includes('--enter')) { c.send(typed); typed = '' } } else if (text === '\r') { c.question.answer(typed.replace(/^\d/, '')); typed = '' } else typed += text }
    if (what === 'terminal wait' && c.runs.at(-1)?.status === 'running') throw new Error('timed out')
    return {}
  }
  fs.mkdirSync(path.dirname(sock), { recursive: true })
  http.createServer((q, a) => { let b = ''; q.on('data', (d) => { b += d }).on('end', () => { try { a.end(JSON.stringify({ ok: true, result: does(JSON.parse(b).args) })) } catch (e) { a.end(JSON.stringify({ ok: false, error: { message: e.message } })) } }) }).listen(sock)
}

function t3(args) {
  const base = arg(args, '--base-dir'), list = `${base}/projects.json`
  fs.mkdirSync(base, { recursive: true })
  if (args[0] === 'project') return fs.writeFileSync(list, JSON.stringify([{ id: 'p1', workspaceRoot: args[2] }]))
  if (args[0] === 'auth') return console.log('made-up')
  let c = null
  const projects = () => JSON.parse(fs.readFileSync(list, 'utf8'))
  const does = {
    'orchestration.getArchivedShellSnapshot': () => ({ projects: projects() }),
    'orchestration.launchThread': (p) => { const s = p.modelSelection; c = chat(s.instanceId === 'codex' ? 'codex' : 'claude', projects()[0].workspaceRoot, s.model, s.options[0].value); c.send(p.initialMessage.text); return {} },
    'orchestration.dispatchCommand': (p) => { if (p.type === 'runtime-request.respond') c.question?.answer(Object.values(p.answers).join('; ')); else c.send(p.text); return {} },
    'orchestration.getThreadProjection': () => ({ runs: c.runs, messages: c.said.map((text) => ({ role: 'assistant', text })), providerThreads: [], providerTurns: [], runtimeRequests: c.question ? [{ id: c.question.id, status: 'pending', kind: 'user_input' }] : [], turnItems: c.question ? [{ type: 'user_input_request', requestId: c.question.id, questions: c.question.questions.map((q, i) => ({ id: `q${i}`, ...q })) }] : [] }),
  }
  // The few lines of a socket's server that one client's short messages need.
  http.createServer().on('upgrade', (q, s) => {
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${crypto.createHash('sha1').update(`${q.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')}\r\n\r\n`)
    let buf = Buffer.alloc(0)
    const send = (o) => { const b = Buffer.from(JSON.stringify(o)), h = Buffer.alloc(b.length < 126 ? 2 : 10); h[0] = 0x81; if (b.length < 126) h[1] = b.length; else { h[1] = 127; h.writeBigUInt64BE(BigInt(b.length), 2) } s.write(Buffer.concat([h, b])) }
    s.on('error', () => {}).on('data', (d) => {
      buf = Buffer.concat([buf, d])
      while (buf.length >= 6) {
        let n = buf[1] & 127, at = 2
        if (n === 126) { n = buf.readUInt16BE(2); at = 4 } else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10 }
        if (buf.length < at + 4 + n) return
        const mask = buf.subarray(at, at + 4), text = Buffer.from(buf.subarray(at + 4, at + 4 + n).map((b, i) => b ^ mask[i % 4])), op = buf[0] & 15
        buf = buf.subarray(at + 4 + n)
        if (op === 8) return s.end()
        if (op !== 1) continue
        const m = JSON.parse(text)
        if (m._tag === 'Request') send([{ _tag: 'Exit', requestId: m.id, exit: { _tag: 'Success', value: does[m.tag]?.(m.payload) ?? {} } }])
      }
    })
  }).listen(+arg(args, '--port'), '127.0.0.1', () => console.log('T3 server is ready'))
}

if (import.meta.main) await { claude, codex, orca, t3 }[process.argv[2]](process.argv.slice(3))
