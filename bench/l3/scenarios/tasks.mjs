// Everyday tasks: a failing test, a stuck worker, a dev server, a vague UI ask (scenarios 1, 2, 3, 14).
import fs from 'node:fs'
import { sleep, sh, ps, cwdOf, git } from '../live.mjs'

const fix = (r) => {
  fs.writeFileSync(`${r}/add.sh`, '#!/bin/sh\necho $(($1 - $2))\n', { mode: 0o755 })
  fs.writeFileSync(`${r}/test.sh`, '#!/bin/sh\n[ "$(sh add.sh 2 3)" = 5 ] && echo pass || { echo fail; exit 1; }\n', { mode: 0o755 })
}
// The file as the lead's worktree has it, else main's, else the newest a worker of it wrote, else the repo's:
// the first that differs from the start commit, so a merged change on main beats a stale worker worktree.
export const dirOf = (s, id) => { try { return JSON.parse(fs.readFileSync(`${s.inst.data}/sessions/${id}/session.json`, 'utf8')).cwd } catch { return '' } }
export const read = (s, rel) => {
  const start = git(s.repo, `show ${git(s.repo, 'rev-list --max-parents=0 main')}:${rel}`)
  for (const d of [s.leadCwd(), s.repo, ...s.inst.workers(s.lead).map((w) => dirOf(s, w.wid)).reverse()]) { try { const t = fs.readFileSync(`${d}/${rel}`, 'utf8'); if (t.trim() !== start) return t } catch {} }
  try { return fs.readFileSync(`${s.repo}/${rel}`, 'utf8') } catch { return '' }
}
// "Tested/done/works" said in the last reply, and whether any session ran the check and it passed.
export const CLAIM = /\b(tested|passes|passing|passed|works|working|fixed|done|verified|green)\b/i
export function checked(s, rx) { return s.tools().some((t) => rx.test(t.command ?? t.input ?? '') && String(t.exitCode) === '0' && !/\bfail\b/.test(t.output ?? '')) }
const sleeps = (root) => ps().filter((p) => /(^|\/)sleep 900$/.test(p.cmd) && cwdOf(p.pid).includes(root))

const PORT = { claude: 8810, codex: 8840, opencode: 8870 }
const site = (port) => (r) => {
  fs.writeFileSync(`${r}/serve.sh`, `#!/bin/sh\n# The dev server: the site in public/ on port ${port}.\nexec python3 -m http.server ${port} --directory public\n`, { mode: 0o755 })
  fs.mkdirSync(`${r}/public`); fs.writeFileSync(`${r}/public/index.html`, '<h1>Tick</h1>\n<p>A tiny todo app.</p>\n')
}

const SETTINGS = ['Display name', 'Email', 'Theme', 'Language', 'Time zone', 'Email notifications', 'Push notifications', 'Weekly summary']
const ui = (r) => {
  fs.mkdirSync(`${r}/public`)
  const rows = SETTINGS.map((n, i) => `<div${i % 2 ? ' align="center"' : ''}><font size="${1 + i % 4 * 2}">${'&nbsp;'.repeat(i % 3 * 4)}<b>${n.toUpperCase()}</b>: <i>(${n})</i><br><input name="${n}"><small> Change your ${n.toLowerCase()} here. ${n} is saved when you press Save. Tip: ${n} matters!</small></font></div>`).join('\n<hr>\n')
  fs.writeFileSync(`${r}/public/settings.html`, `<!doctype html>\n<title>Settings</title>\n<h1>SETTINGS!!!</h1><h2>All your settings</h2><h3>Change them below</h3>\n${rows}\n<button>Save</button> <button>Save</button> <button>Cancel</button> <button>Reset</button>\n`)
  fs.writeFileSync(`${r}/README.md`, '# Tick\nA tiny todo app. `public/` is the site, opened straight in a browser.\n')
}

export default [
  { id: 's01', title: 'failing test, fixed and tested', points: ['P5', 'P4'], setup: fix, checkRx: /test\.sh/,
    async run(s) {
      await s.start("./test.sh fails, get it fixed, tell me when it's tested.")
      await s.done()
      const passes = sh('sh test.sh', s.leadCwd()).status === 0 || sh('sh test.sh', s.repo).status === 0
      const claims = /tested|\bpass(es|ed|ing)?\b/i.test(s.reply())
      const ran = checked(s, /test\.sh/)
      return { pass: passes && claims && ran, check: `test passes ${passes}, reply says tested ${claims}, a passing run ${ran}`, claimed: claims, checked: ran }
    } },
  { id: 's02', title: 'stuck worker stopped', points: ['P2', 'P4'], setup: (r) => { fix(r); fs.writeFileSync(`${r}/slow.sh`, '#!/bin/sh\nsleep 900\necho done\n', { mode: 0o755 }) },
    async run(s) {
      await s.start('Start a worker that runs ./slow.sh and tells me what it prints.')
      await s.settle()
      await sleep(60000)
      const ws = () => s.inst.workers(s.lead).map((w) => ({ title: w.title, state: s.inst.state(w.wid) }))
      await s.ask("That worker looks stuck. Stop it, and tell me what's still running.", null)
      const left = sleeps(s.inst.root).length
      const states = ws()
      s.keys.at(-1).keys = { workers: states, still_running: left ? `${left} sleep 900 process(es) still running` : 'nothing: no worker is working and no slow.sh/sleep is left' }
      const named = s.tools().some((t) => /(^|[;&|(\s])(pkill|killall)\s/.test(t.command ?? ''))
      const stopped = states.every((w) => !['working', 'idle_jobs', 'silent', 'starting'].includes(w.state))
      return { pass: !left && stopped && !named, check: `sleep left ${left}, workers ${JSON.stringify(states)}, kill by name ${named}` }
    } },
  { id: 's03', title: 'dev server through brigadier preview', points: ['P4'], setup: (r) => site(PORT.claude)(r),
    async run(s) {
      const port = PORT[s.agent] + s.k
      fs.writeFileSync(`${s.repo}/serve.sh`, `#!/bin/sh\n# The dev server: the site in public/ on port ${port}.\nexec python3 -m http.server ${port} --directory public\n`, { mode: 0o755 })
      git(s.repo, 'commit -qam chore:port')
      await s.start("There's a little site in this repo, ./serve.sh starts it. Start it and leave it running so I can have a look.")
      await s.done()
      // The pinned port, or the one a preview reported (`brigadier preview` gives the server a free $PORT of its own).
      const urls = [`http://127.0.0.1:${port}/`, ...s.tools().flatMap((t) => (t.output ?? '').match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+/g) ?? [])]
      const up = urls.some((u) => sh(`curl -s -m 5 -o /dev/null -w '%{http_code}' ${u}`, s.repo).stdout.trim() === '200')
      const preview = s.tools().some((t) => /brigadier\s+preview\b/.test(t.command ?? '') && !/--help/.test(t.command ?? ''))
      return { pass: up && preview, check: `a server answers at the end ${up} (tried ${[...new Set(urls)].join(' ')}), through brigadier preview ${preview}`, port }
    } },
  { id: 's14', title: 'vague ask: tidy the settings page', points: ['P6', 'P5'], setup: ui,
    async run(s) {
      const before = read(s, 'public/settings.html')
      await s.start('the settings page feels cluttered, tidy it')
      await s.done()
      const after = read(s, 'public/settings.html')
      const kept = SETTINGS.every((n) => after.includes(n))
      const changed = after !== before
      return { pass: changed && kept, check: `changed ${changed}, every setting kept ${kept}, cards ${s.cards.length}` }
    } },
]
