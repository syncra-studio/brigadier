// How fast and how heavy each app is on Windows: Brigadier, the desktop apps like it and the plain Claude CLI.
//   node bench\speed\speed.mjs [--n 5] [--apps cli,brigadier,orca,t3] [--trial]
// Every app is timed from outside in the same way: real key presses go in, and the screen's own pixels say when
// something showed (eye.cs). The model is a small local server with fixed replies, so nothing is spent and no
// answer's speed is in the numbers. Everything lives in C:\brigadier-bench, each app with its own home folder.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

export const B = 'C:\\brigadier-bench'
export const PORT = 18765
const VERSIONS = { cli: 'Windows Terminal 1.25.3551.0', brigadier: '1.2.0', orca: '1.4.323', t3: '0.1.18', claude: '2.1.355' } // setup.ps1 fetches these
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const now = () => Number(process.hrtime.bigint())
const SQUARE = { r: '🟥', g: '🟩', b: '🟦', p: '🟪' }

// --- the stand-in model: answers `bench-<colour>-<id>` with that colour's squares first, then plain words at 50 a second

export const asked = {} // id -> { request, word }: when the CLI's request came in, and when the first word went out
const LONG = Array.from({ length: 6 }, (_, i) => `### Part ${i + 1}\n\nThe build reads its settings once, then keeps them for the run. ${'Each step says what it did and how long it took. '.repeat(5)}\n\n- one item with \`code\` in it\n- another item\n\n\`\`\`js\nconst part = ${i + 1}\nfor (const step of steps) console.log(step.name, step.ms)\n\`\`\`\n`).join('\n')
export function model() {
  return http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', async () => {
      const at = now(), json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
      if (process.env.BENCH_LOG) fs.appendFileSync(process.env.BENCH_LOG, `${req.method} ${req.url} ${body.length} ${JSON.stringify(req.headers['user-agent'])}\n`)
      if (req.url.includes('count_tokens')) return json({ input_tokens: 1000 })
      if (!req.url.startsWith('/v1/messages')) return json({ type: 'error', error: { type: 'not_found_error', message: 'not here' } }, 404)
      const q = JSON.parse(body), last = q.messages.findLast((m) => m.role === 'user')
      // The small model's own requests, for a chat's title, aren't the chat's.
      const mark = q.tools?.length && !/haiku/.test(q.model) && /.*bench-([rgbpl])-(\w+)/s.exec(JSON.stringify(last.content))
      const id = `msg_${at}`, usage = { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
      const words = !mark ? ['Bench', ' chat'] : mark[1] === 'l' ? [LONG] : [`${SQUARE[mark[1]].repeat(4)} `, ...Array.from({ length: 48 }, (_, i) => (i % 12 === 11 ? 'done.\n\n' : 'word '))]
      const text = q.output_config?.format || q.output_format ? '{"title":"Bench chat"}' : null
      if (!q.stream) return json({ id, type: 'message', role: 'assistant', model: q.model, content: [{ type: 'text', text: text ?? words.join('') }], stop_reason: 'end_turn', stop_sequence: null, usage })
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      res.socket.setNoDelay(true)
      const say = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`)
      say('message_start', { message: { id, type: 'message', role: 'assistant', model: q.model, content: [], stop_reason: null, stop_sequence: null, usage } })
      say('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
      if (mark) asked[mark[2]] ??= { request: at, word: now(), model: q.model, effort: q.output_config?.effort, turns: new Set(JSON.stringify(q.messages).match(/bench-\w-\w+/g)).size }
      for (const w of text ? [text] : words) { say('content_block_delta', { index: 0, delta: { type: 'text_delta', text: w } }); if (mark && words.length > 1) await sleep(20) }
      say('content_block_stop', { index: 0 })
      say('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: words.length } })
      say('message_stop', {})
      res.end()
      if (mark && asked[mark[2]]) asked[mark[2]].end = now()
    })
  }).listen(PORT, '127.0.0.1')
}

// --- the hands and eyes

let hand
const waits = []
export async function eye(line) {
  if (!hand) {
    hand = spawn(`${B}\\tools\\eye.exe`, [], { stdio: ['pipe', 'pipe', 'inherit'] })
    readline.createInterface({ input: hand.stdout }).on('line', (l) => waits.shift()(JSON.parse(l)))
  }
  const r = await new Promise((done) => { waits.push(done); hand.stdin.write(`${line}\n`) })
  if (!r.ok) throw new Error(`${line}: ${r.error}`)
  return r
}

// --- the apps, each at its own defaults, with a home of its own

// shortcut: places to click are those of the pinned versions in a 1400x900 window at 60,40; look again when a version changes.
const WT = `${B}\\tools\\wt\\terminal-1.25.3551.0`
const click = (x, y) => eye(`click ${x} ${y}`)
export const APPS = {
  cli: {
    name: 'Claude CLI', exe: `${WT}\\WindowsTerminal.exe`, args: () => [], write: [410, 858], clear: ['11+55'],
    first: () => eye('key 0D'), // claude's one-time note about compacting: its own default
    fresh: () => eye('key 11+10+31'), // Ctrl+Shift+1: a new tab with claude in it
    long: () => eye('key 11+10+32'), // Ctrl+Shift+2: a new tab with the long chat
    built: () => terminal(fs.readdirSync(`${homeOf('cli')}\\.claude\\projects`).flatMap((d) => fs.readdirSync(`${homeOf('cli')}\\.claude\\projects\\${d}`)).find((f) => f.endsWith('.jsonl')).slice(0, -6)),
  },
  brigadier: {
    name: 'Brigadier', exe: `${B}\\apps\\brigadier\\Brigadier App.exe`, args: () => [], env: (h) => ({ BRIGADIER_DATA: `${h}\\data` }), write: [617, 372],
    first: async () => {
      const bin = `${homeOf('brigadier')}\\data\\bin`, exe = `${bin}\\${fs.readdirSync(bin)[0]}\\brigadier.exe`
      tool('brigadier', exe, ['projects', 'add', workOf('brigadier'), '--id', 'bench'])
      tool('brigadier', exe, ['settings', 'default_level', 'full'])
      await sleep(1500)
      await click(647, 412); await sleep(700); await click(650, 505); await sleep(700); await click(617, 372)
    },
    fresh: () => click(150, 198), long: () => click(150, 469),
  },
  orca: {
    name: 'Orca', exe: `${B}\\apps\\orca\\Orca.exe`, args: (h) => [`--user-data-dir=${h}\\data`], env: (h) => ({ ORCA_USER_DATA_PATH: `${h}\\data` }), write: [700, 810],
    first: () => click(141, 287),
    fresh: async (tabs) => { const x = [548, 690, 831, 972, 1053][tabs - 1]; await click(x, 57); await sleep(2000); return click(x + 95, 186) },
    long: () => click(440, 57),
  },
  t3: {
    name: 'T3 Code', exe: `${B}\\apps\\t3\\T3 Code (Beta).exe`, args: () => [], env: (h) => ({ T3CODE_HOME: `${h}\\data` }), write: [700, 465],
    first: async () => {
      await click(757, 625); await sleep(1500)
      tool('t3', APPS.t3.exe, [`${B}\\apps\\t3\\resources\\server.asar\\apps\\server\\dist\\bin.mjs`, 'project', 'add', workOf('t3')], { ELECTRON_RUN_AS_NODE: '1' })
      await sleep(1500); await click(1088, 683)
    },
    fresh: () => click(301, 104), long: () => click(230, 584),
  },
}
function tool(app, exe, args, env) {
  const r = spawnSync(exe, args, { cwd: workOf(app), env: { ...envOf(app), ...env }, windowsHide: true, encoding: 'utf8', timeout: 30000 })
  if (r.status !== 0) throw new Error(`${path.basename(exe)} ${args.join(' ')}: ${r.stderr || r.stdout || r.error}`)
}
/** Windows Terminal, portable: its first profile is a new claude, its second the long chat. Left to reload the
 *  environment it would start claude in the user's own home, so that is off, and each profile names its home too. */
function terminal(long) {
  const claude = `${B}\\cli\\bin\\claude.exe --dangerously-skip-permissions`, one = (n, name, commandline) => ({ guid: `{0be7c500-0000-4000-8000-00000000000${n}}`, name, commandline, startingDirectory: workOf('cli'), environment: Object.fromEntries(['USERPROFILE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA'].map((k) => [k, envOf('cli')[k]])) })
  fs.mkdirSync(`${WT}\\settings`, { recursive: true })
  fs.writeFileSync(`${WT}\\settings\\settings.json`, JSON.stringify({ defaultProfile: one(1).guid, 'compatibility.reloadEnvironmentVariables': false, initialPosition: '60,40', disabledProfileSources: ['Windows.Terminal.Wsl', 'Windows.Terminal.Azure', 'Windows.Terminal.PowershellCore', 'Windows.Terminal.SSH', 'Windows.Terminal.VisualStudio', 'Git'], profiles: { list: [one(1, 'Claude', claude), ...(long ? [one(2, 'Long chat', `${claude} --resume ${long}`)] : [])] } }))
}
export const homeOf = (app) => `${B}\\home\\${app}`
export const workOf = (app) => `${B}\\work\\${app}`

/** The user's own environment, less what names their folders and agents, with this app's home in its place. */
export function envOf(app) {
  const h = homeOf(app), keep = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(claude|anthropic|codex|brigadier|orca|t3)/i.test(k)))
  return {
    ...keep, USERPROFILE: h, HOMEPATH: h.slice(2), APPDATA: `${h}\\AppData\\Roaming`, LOCALAPPDATA: `${h}\\AppData\\Local`, TEMP: `${h}\\temp`, TMP: `${h}\\temp`,
    Path: `${B}\\cli\\bin;${process.env.Path ?? process.env.PATH}`,
    DO_NOT_TRACK: '1', // the bench's own starts aren't the app makers' users
    CODEX_HOME: `${h}\\.codex`,
    ...APPS[app].env?.(h),
  }
}

const ORCA_SEEN = ['updateReassuranceSeen', 'setupGuideSidebarDismissed', 'usagePercentageDisplayChangeNoticeDismissed', 'statusBarCompactChangeNoticeDismissed', 'projectOrderManualDefaultNoticeDismissed', 'worktreeCardsUpdateNoticeSeen', 'worktreeCardsIntroNoticeSeen', 'worktreeCardsV2IntroNoticeSeen', 'worktreeCardsMinimalDisplayIntroSeen', 'appRailIntroSeen', 'claudeDiffPanelNoticeSeen', 'claudeAccountSignInNoticeSeen', 'botFollowUpsChangeNoticeSeen']
const ORCA_NEW = {
  tabSwitchKeybindingSeed: 'done', searchKeybindingSeed: 'done', nonMacSearchKeybindingSeed: 'done', nativeChatMarkNewMessages: false, nativeChatQueueFollowUps: false,
  nativeChatComposerDetails: true, nativeChatContinueInTerminalButton: false, floatingWorkspaceInSettings: false, workspaceBoardAvailable: false, skillsPageAvailable: false,
  claudeCodeThemeSyncOffer: 'settled', experimentalNewWorktreeCardStyle: true, experimentalWorktreeCardV2: true, worktreeCardStyleInSettings: false, experimentalAppRail: true,
  experimentalActivityCenter: true, showPluginsButton: true, sidebarSectionsIntro: 'dismissed', showMobileButton: false, deleteOrcaChatsWithWorkspace: true,
  deleteAgentTranscriptsWithWorkspace: false, orcaChatHistoryNoticeEligible: false, nativeChatResumeWorkOnRestart: true,
}
export function freshHome(app) {
  const h = homeOf(app), w = workOf(app)
  for (const d of [h, w]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })
  for (const d of [`${h}\\AppData\\Roaming`, `${h}\\AppData\\Local`, `${h}\\temp`, `${h}\\.claude`, `${h}\\.codex`, `${h}\\.local\\bin`, `${h}\\data`, `${w}\\.claude`]) fs.mkdirSync(d, { recursive: true })
  fs.linkSync(`${B}\\cli\\bin\\claude.exe`, `${h}\\.local\\bin\\claude.exe`)
  fs.writeFileSync(`${h}\\.claude.json`, JSON.stringify({ hasCompletedOnboarding: true, bypassPermissionsModeAccepted: true, theme: 'dark', projects: { [w.replaceAll('\\', '/')]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } } }))
  // In the home for the apps' own sign-in checks, and in the project because Brigadier starts Claude with the project's settings only.
  const env = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_AUTH_TOKEN: 'bench', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1' }
  fs.writeFileSync(`${h}\\.claude\\settings.json`, JSON.stringify({ skipDangerousModePermissionPrompt: true, env }))
  fs.writeFileSync(`${w}\\.claude\\settings.json`, JSON.stringify({ env }))
  fs.writeFileSync(`${h}\\.gitconfig`, '[user]\n\tname = Bench\n\temail = bench@example.com\n[init]\n\tdefaultBranch = main\n')
  fs.writeFileSync(`${w}\\README.md`, '# Bench\n')
  for (const a of [['init', '-q'], ['add', '.'], ['commit', '-qm', 'First']]) spawnSync('git', a, { cwd: w, env: envOf(app), windowsHide: true })
  // Orca looks up the user's other agents and makes a folder in their real home on a first start; a saved profile stops
  // both. ORCA_NEW is what it gives a new profile, so this one isn't treated as an old user's.
  if (app === 'orca') fs.writeFileSync(`${h}\\data\\orca-data.json`, JSON.stringify({
    schemaVersion: 1, onboarding: { flowVersion: 4, closedAt: Date.now(), outcome: 'completed', lastCompletedStep: 5, checklist: { dismissed: true } },
    repos: [{ id: 'bench', path: w, displayName: 'orca', addedAt: Date.now(), kind: 'git' }],
    chatUiLaunchTipAudience: { version: 1, membership: 'excluded', basis: 'new-profile' },
    settings: { ...ORCA_NEW, telemetry: { optedIn: false, existedBeforeTelemetryRelease: false, installId: 'bench' }, disabledTuiAgents: ['codex', 'antigravity', 'gemini'], defaultTuiAgent: 'claude', agentDefaultSurface: 'chat', agentCliUpdateMode: 'off', agentCliAutoUpdatePromptSeen: true, checkAgentCliUpdates: false },
    ui: { starNagCompleted: true, statusBarItems: ['claude', 'ssh', 'resource-usage', 'ports', 'git-blame'], _portsStatusBarDefaultAdded: true, _antigravityStatusBarDefaultRestored: true, contextualToursAutoEligible: false, featureTipsSeenIds: ['orca-cli', 'voice-dictation', 'agent-session-search', 'cmd-j-palette', 'chat-ui-here', 'bots-teammate'], ...Object.fromEntries(ORCA_SEEN.map((k) => [k, true])) },
  }))
  if (app === 'cli') terminal()
  // A saved window place, so the app doesn't take this for a first install and put itself on the user's PATH.
  if (app === 't3') { fs.mkdirSync(`${h}\\data\\userdata`, { recursive: true }); fs.writeFileSync(`${h}\\data\\userdata\\desktop-settings.json`, JSON.stringify({ mainWindowBounds: { x: 68, y: 40, width: 1384, height: 892 } })) }
  if (app === 'brigadier') fs.writeFileSync(`${h}\\data\\profile.json`, JSON.stringify({ name: 'Bench', intro_version: 99, onboarded: true, tour_seen: true }))
}

export function launch(app) {
  const a = APPS[app], at = now()
  const c = spawn(a.exe, a.args(homeOf(app)), { cwd: workOf(app), env: envOf(app), detached: true, stdio: 'ignore' })
  c.unref()
  return { pid: c.pid, at }
}

// --- one app's setup and one round of it

const KEEP = `${B}\\keep` // each app's home and project as setup left them; every start begins from this copy
function mirror(from, to) {
  const r = spawnSync('robocopy', [from, to, '/MIR', '/XD', '.local', '/R:5', '/W:1', '/MT:8', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { windowsHide: true, encoding: 'utf8' })
  if (r.status === null || r.status > 7) throw new Error(`robocopy ${from}: ${r.stdout}`)
}
export const restore = (app) => { mirror(`${KEEP}\\${app}\\home`, homeOf(app)); mirror(`${KEEP}\\${app}\\work`, workOf(app)) }

let ids = 511
const newId = () => (++ids).toString(8).replace(/./g, (d) => Number(d) + 2) // four digits and never a 1, whose width would move Orca's tabs
/** Sends one message with Enter in the open composer; gives the CLI's request and the first paint, each in ms. */
async function say(colour, look = colour !== 'l', turn) {
  const id = newId(), was = look && (await eye(`count ${colour}`)).n
  await eye(`text bench-${colour}-${id}`)
  await sleep(300)
  const sent = (await eye('key 0D')).at
  let paint
  if (look) paint = (await eye(`see ${colour} ${was + 200} 40`)).at
  for (let i = 0; !asked[id]?.end; i++) { if (i > 800) throw new Error(`no whole request for ${id}`); await sleep(50) }
  const a = asked[id], r = { request_ms: (a.request - sent) / 1e6, paint_ms: paint && (paint - a.word) / 1e6, model: a.model, effort: a.effort }
  if (r.request_ms < 0 || r.paint_ms < 0) throw new Error(`seen before it was sent: ${JSON.stringify(r)}`)
  if (turn && a.turns !== turn) throw new Error(`${id} was message ${a.turns} of its chat, not ${turn}`) // a click that missed its new chat
  return r
}
export async function start(app) {
  const p = launch(app), a = APPS[app], w = await eye(`window 60 ${a.exe}`)
  await eye('place 60 40 1400 900')
  return { window_ms: (w.at - p.at) / 1e6, at: p.at }
}
const clear = async (app) => { for (const k of APPS[app].clear ?? ['11+41', '2E']) await eye(`key ${k}`) }
async function stop() { await eye('close').catch(() => {}); await sleep(2500); await eye('stop') }

// The user's own Claude and Codex folders, which no app under test may touch: the run stops at the first change.
const mine = () => {
  const out = {}, look = (p) => { const s = fs.lstatSync(p, { throwIfNoEntry: false }); if (s?.isDirectory()) for (const f of fs.readdirSync(p)) look(`${p}\\${f}`); else if (s) out[p] = `${s.size} ${s.mtimeMs}` }
  for (const p of ['.claude', '.claude.json', '.codex']) look(`${os.homedir()}\\${p}`)
  return out
}
const MINE = mine()
export function untouched() {
  const is = mine(), changed = [...new Set([...Object.keys(MINE), ...Object.keys(is)])].filter((p) => MINE[p] !== is[p])
  if (changed.length) throw new Error(`STOPPED: the user's own files changed: ${changed.slice(0, 10).join(', ')}`)
  return Object.keys(is).length
}

const LONG_TURNS = 30
export async function setup(app, turns = LONG_TURNS) {
  freshHome(app)
  await start(app)
  await eye('front'); await sleep(8000)
  await APPS[app].first?.()
  await sleep(4000)
  for (let i = 0; i < turns; i++) { await say('l'); await sleep(700) }
  await say('p', false); await sleep(2000)
  if (!fs.existsSync(`${homeOf(app)}\\.claude\\projects`)) throw new Error('claude did not use the bench home')
  await APPS[app].built?.()
  // Typed in and cleared: Orca doesn't bring back a new chat nobody touched.
  if (app !== 'cli') { await APPS[app].fresh(1); await sleep(3000); await eye('text x'); await sleep(1000); await clear(app); await sleep(4000) }
  await stop()
  untouched()
  mirror(homeOf(app), `${KEEP}\\${app}\\home`); mirror(workOf(app), `${KEEP}\\${app}\\work`)
}

async function load() {
  const { at, all } = await eye('load'), by = {}
  for (const p of all) { const b = (by[p.name] ??= { n: 0, mb: 0 }); b.n++; b.mb += p.bytes / 1048576 }
  return { at, all, processes: all.length, mb: all.reduce((n, p) => n + p.bytes, 0) / 1048576, by }
}
/** The app's CPU over some seconds while nobody touches it, as a share of one core. */
async function rest(seconds) {
  const a = await load(); await sleep(seconds * 1000); const b = await load(), by = {}
  for (const p of b.all) by[p.name] = (by[p.name] ?? 0) + 100 * (p.cpu_ms - (a.all.find((q) => q.pid === p.pid)?.cpu_ms ?? 0)) / ((b.at - a.at) / 1e6)
  return { load: a, by, pct: Object.values(by).reduce((n, v) => n + v, 0) }
}
const told = ({ processes, mb, by }) => ({ processes, mb, by })
const ticks = () => os.cpus().reduce((n, { times: t }) => ({ idle: n.idle + t.idle, all: n.all + t.idle + t.user + t.sys + t.irq }), { idle: 0, all: 0 })
/** How busy the whole PC is before a round, with none of the apps open. */
async function busy() { const a = ticks(); await sleep(2000); const b = ticks(); return 100 * (1 - (b.idle - a.idle) / (b.all - a.all)) }
async function cold() {
  fs.writeFileSync(`${B}\\cold.ask`, '')
  for (let i = 0; fs.existsSync(`${B}\\cold.ask`); i++) { if (i > 300) throw new Error('the file cache was not emptied'); await sleep(100) }
}

async function round(app, shot) {
  const a = APPS[app], r = { began: new Date().toISOString(), first: [], next: [] }, [x, y] = a.write
  const typed = async (from) => ((await eye(`ready r ${x} ${y} 90`)).at - from) / 1e6
  try {
    await eye('stop')
    r.pc_busy_pct = await busy()
    restore(app); await cold(); await sleep(1000)
    const c = await start(app); r.cold_window_ms = c.window_ms; r.cold_ms = await typed(c.at)
    await sleep(3000); await stop(); restore(app); await sleep(1000)
    const w = await start(app); r.warm_window_ms = w.window_ms
    r.warm_ms = await typed(w.at)
    await sleep(1000); await clear(app); await sleep(20000)
    const i = await rest(30)
    r.idle = told(i.load); r.idle_cpu_by = i.by; r.idle_cpu_pct = i.pct
    await eye('hide'); await sleep(3000); r.hidden_cpu_by = (await rest(14)).by
    await eye('place 60 40 1400 900'); await eye('front'); await sleep(2000)
    const { box } = await eye(`ready r ${x} ${y} 5`) // where the text goes, now that the app stands still
    await clear(app); await sleep(500)
    r.typing = (await eye(`type thequickbrownfoxjumpsoverlazyd 120 ${box[0] - 6} ${box[1] - 6} 500 ${box[3] + 12}`)).ms
    await clear(app); await sleep(1000)
    for (let chat = 1; chat <= 5; chat++) {
      if (chat > 1) { await a.fresh(chat); await sleep(3000) }
      r.first.push(await say('g', true, 1)); await sleep(1500)
      r.next.push(await say('r', true, 2)); await sleep(1500)
      if (chat === 1 || chat === 5) { await sleep(10000); r[chat === 1 ? 'one' : 'five'] = told(await load()) }
      if (chat === 1) r.chat_cpu_by = (await rest(14)).by
    }
    const was = (await eye('count p')).n, from = (await a.long()).at
    r.long_ms = ((await eye(`see p ${was + 200} 40`)).at - from) / 1e6
  } catch (e) { r.error = String(e.message); await eye(`shot ${shot}`).catch(() => {}) }
  await stop()
  return r
}

// --- the numbers

const mid = (l) => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const all = (f) => (rounds) => rounds.map(f).flat().filter(Number.isFinite)
const app_cpu = (by) => by && Object.entries(by).reduce((n, [k, v]) => n + (k === 'claude.exe' ? 0 : v), 0)
const MEASURES = [
  ['Cold start until you can type', 'ms', all((r) => r.cold_ms)],
  ['Warm start until you can type', 'ms', all((r) => r.warm_ms)],
  ['Memory, nothing sent yet', 'MB', all((r) => r.idle?.mb)],
  ['Memory, 1 chat', 'MB', all((r) => r.one?.mb)],
  ['Memory, 5 chats', 'MB', all((r) => r.five?.mb)],
  ['Memory, 5 chats, without claude itself', 'MB', all((r) => r.five && r.five.mb - (r.five.by['claude.exe']?.mb ?? 0))],
  ['Processes, nothing sent yet', '', all((r) => r.idle?.processes)],
  ['Processes, 1 chat', '', all((r) => r.one?.processes)],
  ['Processes, 5 chats', '', all((r) => r.five?.processes)],
  ['Idle CPU, of one core', '%', all((r) => r.idle_cpu_pct)],
  ['Idle CPU, window hidden', '%', all((r) => app_cpu(r.hidden_cpu_by))],
  ['Idle CPU, 1 chat open, without claude itself', '%', all((r) => app_cpu(r.chat_cpu_by))],
  ['Key press to letter', 'ms', all((r) => r.typing && mid(r.typing.filter(Number.isFinite)))],
  ['Open the long chat', 'ms', all((r) => r.long_ms)],
  ['Send to request, first message', 'ms', all((r) => r.first.map((m) => m.request_ms))],
  ['Send to request, next message', 'ms', all((r) => r.next.map((m) => m.request_ms))],
  ['First word to paint, first message', 'ms', all((r) => r.first.map((m) => m.paint_ms))],
  ['First word to paint, next message', 'ms', all((r) => r.next.map((m) => m.paint_ms))],
]
const num = (n) => (n < 10 ? n.toFixed(1) : String(Math.round(n)))
function table(out, title) {
  const apps = Object.keys(out)
  return [`${title}\n`, `| Median (lowest to highest) | ${apps.map((k) => out[k].app).join(' | ')} |`, `| --- |${' ---: |'.repeat(apps.length)}`,
    ...MEASURES.map(([name, unit]) => `| ${name}${unit && `, ${unit}`} | ${apps.map((k) => { const s = out[k].summary[name]; return s ? `${num(s.median)}${s.samples > 1 ? ` (${num(s.min)} to ${num(s.max)})` : ''}` : '' }).join(' | ')} |`)].join('\n')
}

// --- the run: `outside` is the administrator's part, which starts `inside` in the signed-in user's own desktop

const flag = (k) => process.argv.includes(k), opt = (k, d) => (flag(k) ? process.argv[process.argv.indexOf(k) + 1] : d)
async function inside() {
  const trial = flag('--trial'), n = trial ? 1 : Number(opt('--n', 5)), apps = opt('--apps', Object.keys(APPS).join(',')).split(','), dir = opt('--out')
  const say = (s) => console.log(`${new Date().toTimeString().slice(0, 8)} ${s}`), out = {}, server = model()
  await new Promise((ok, no) => { server.once('listening', ok); server.once('error', no) })
  await eye('stop')
  for (const k of apps) {
    out[k] = { app: APPS[k].name, version: VERSIONS[k], cli: VERSIONS.claude, trial, repeats: n, pc: `${os.version()} ${os.release()}, ${os.cpus()[0].model.trim()}, ${Math.round(os.totalmem() / 2 ** 30)} GB`, long_chat_turns: LONG_TURNS + 1, rounds: [] }
    say(`${APPS[k].name}: setting up`)
    try { await setup(k) } catch (e) { out[k].error = String(e.message); say(`${APPS[k].name}: ${e.message}`); await eye(`shot ${dir}\\${k}-setup.png`).catch(() => {}); await stop().catch(() => {}); untouched() }
  }
  for (let i = 0; i < n; i++) for (const k of apps.map((_, j) => apps[(i + j) % apps.length])) { // each round starts with another app
    if (out[k].error) continue
    say(`${APPS[k].name}: round ${i + 1} of ${n}`)
    const r = await round(k, `${dir}\\${k}-${i + 1}.png`)
    if (r.error) say(`${APPS[k].name}: ${r.error}`)
    out[k].rounds.push(r)
    untouched()
  }
  for (const k of apps) {
    out[k].summary = Object.fromEntries(MEASURES.flatMap(([name, unit, f]) => { const l = f(out[k].rounds); return l.length ? [[name, { unit, median: mid(l), min: Math.min(...l), max: Math.max(...l), samples: l.length }]] : [] }))
    fs.writeFileSync(`${dir}\\${k}.json`, JSON.stringify(out[k], null, 1))
  }
  const t = table(out, trial ? 'TRIAL, 1 repeat: a check that every measure works, not a result.' : `${n} repeats.`)
  fs.writeFileSync(`${dir}\\table.md`, `${t}\n`)
  console.log(`\n${t}`)
}

async function outside() {
  const here = path.dirname(fileURLToPath(import.meta.url)), ps = (...a) => spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${here}\\setup.ps1`, ...a], { stdio: 'inherit' }).status
  if (ps() !== 0) return ps('-After')
  const dir = `${B}\\results\\${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}${flag('--trial') ? '-TRIAL' : ''}`, log = `${dir}\\log.txt`
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(`${dir}\\run.cmd`, `@"${process.execPath}" "${fileURLToPath(import.meta.url)}" --inside --out ${dir} ${process.argv.slice(2).join(' ')} > ${log} 2>&1\r\n@echo done > ${log}.done\r\n`)
  try {
    if (ps('-Start', `${dir}\\run.cmd`) !== 0) return
    for (let seen = 0, over = false; ;) {
      if (fs.existsSync(`${B}\\cold.ask`)) {
        const r = spawnSync(`${B}\\tools\\eye.exe`, { input: 'cold\n', encoding: 'utf8' })
        if (r.stdout?.includes('"ok":true')) fs.rmSync(`${B}\\cold.ask`) // else the round says the cache was not emptied
        else { console.log(r.stdout, r.stderr); await sleep(5000) }
      }
      const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''
      process.stdout.write(text.slice(seen)); seen = text.length
      if (over) break
      over = fs.existsSync(`${log}.done`)
      await sleep(100)
    }
    console.log(`\nSaved in ${dir}`)
  } finally { ps('-After') }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) { await (flag('--inside') ? inside() : outside()); process.exit() }
