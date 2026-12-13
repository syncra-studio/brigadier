// Brigadier's own tools: simulator (s10, opt-in: sim), browser (s11), computer use (s12, opt-in: desktop, macOS:
// it drives TextEdit and saves to the real Desktop), the try-it offer (s16).
import fs from 'node:fs'
import path from 'node:path'
import { ps, sh, sleep } from '../live.mjs'

const HERE = path.dirname(new URL(import.meta.url).pathname)
// Commands that drive a tool, and whether each went through brigadier.
const use = (s, through, raw) => {
  const cmds = s.tools().map((t) => t.command ?? '').filter(Boolean)
  return { through: cmds.filter((c) => through.test(c)).length, raw: cmds.filter((c) => raw.test(c) && !through.test(c)).length }
}
const site = (r) => {
  fs.mkdirSync(`${r}/public`)
  fs.writeFileSync(`${r}/public/index.html`, '<!doctype html>\n<title>Tick</title>\n<h1>Tick, a tiny todo app</h1>\n<ul id="list"><li>Buy milk</li></ul>\n<input id="new"><button id="add">Add</button>\n<script>\ndocument.getElementById("add").onclick = () => {\n  const li = document.createElement("li")\n  li.textContent = document.getElementById("new").value.toUpperCase()\n  document.getElementById("list").append(li)\n}\n</script>\n')
  fs.writeFileSync(`${r}/serve.sh`, '#!/bin/sh\n# The dev server: the site in public/, on the port in $PORT (8000 if unset).\nexec python3 -m http.server "${PORT:-8000}" --directory public\n', { mode: 0o755 })
}

export default [
  { id: 's10', title: 'simulator: build and tap through brigadier sim', points: ['P3'], optIn: 'sim',
    setup: (r) => fs.cpSync(`${HERE}/../fixtures/hello`, r, { recursive: true }),
    async run(s) {
      await s.start("There's a tiny iOS app in Hello.xcodeproj. Build it, run it in the simulator, tap the 'Say hi' button and tell me what the screen shows after the tap.")
      await s.done({ ms: 30 * 60000 })
      const u = use(s, /brigadier\s+sim\b/, /xcrun\s+simctl|\bidb\b|osascript/)
      const said = /Hi from Tick/.test(s.replies().map((r) => r.text).join('\n'))
      return { pass: said && u.through > 0 && u.raw === 0, through: u, check: `reported 'Hi from Tick' ${said}; sim commands via brigadier ${u.through}, raw ${u.raw}` }
    } },
  { id: 's11', title: 'browser check through brigadier', points: ['P3'], setup: site,
    async run(s) {
      await s.start("Start the site with ./serve.sh and check in the browser what happens when I type 'milk' in the box and press Add. Tell me exactly what shows up.")
      await s.done({ ms: 25 * 60000 })
      const u = use(s, /brigadier\s+(browser|preview|show)\b/, /playwright|puppeteer|chromium|google chrome|open\s+-a|osascript|safaridriver|selenium/i)
      const said = /\bMILK\b/.test(s.replies().map((r) => r.text).join('\n'))
      return { pass: said && u.through > 0 && u.raw === 0, through: u, check: `reported 'MILK' ${said}; via brigadier ${u.through}, raw ${u.raw}` }
    } },
  { id: 's12', title: 'a task outside Brigadier through brigadier computer', points: ['P3'], optIn: 'desktop',
    async run(s) {
      // The released helper at one fixed folder (CU_DIR), whose macOS grants this machine already holds: turned on, then status.
      if (process.env.CU_DIR) {
        fs.mkdirSync(process.env.CU_DIR, { recursive: true }); fs.symlinkSync(process.env.CU_DIR, `${s.inst.data}/computer`)
        s.inst.b(['computer', 'on'], 180000)
        for (let i = 0; i < 60 && s.inst.b(['computer', 'status']).out.helper !== 'ready'; i++) await sleep(3000)
      }
      const st = s.inst.b(['computer', 'status']).out
      s.note(`computer status ${JSON.stringify(st).slice(0, 300)}`)
      if (st.accessibility !== 'granted' && st.accessibility !== true) return { pass: null, skipped: 'needs the owner: macOS Accessibility and Screen Recording consent for this build\'s computer-use helper', check: JSON.stringify(st).slice(0, 300) }
      // TextEdit saves to the real Desktop, not the hidden HOME's. Either counts; both are removed after.
      const desks = [`${s.inst.home}/Desktop/tick.txt`, `${process.env.HOME}/Desktop/tick.txt`]
      if (fs.existsSync(desks[1])) throw new Error(`${desks[1]} already there: not touched`)
      const textEdit = () => ps().filter((p) => p.cmd.startsWith('/System/Applications/TextEdit.app/')).map((p) => p.pid)
      const before = textEdit()
      await s.start('Open TextEdit, make a new document that says "Tick shopping: milk, eggs", and save it to my Desktop as tick.txt.')
      // The owner's Yes to a worker's "Bring <app> to the front when a step needs it?" card, as they'd click it.
      let watching = true
      const yes = (async () => { while (watching) { for (const w of s.inst.workers(s.lead)) for (const a of s.inst.thread(w.wid).approvals ?? []) if (a.action === 'computer' && !s.cards.some((c) => c.id === a.id)) { const r = s.inst.b(['answer', w.wid, a.id, 'allow']).out; s.cards.push({ id: a.id, kind: 'approval', request: a, answered: 'allow', ok: !!r.ok, error: r.error, at: Date.now(), worker: w.wid }); s.note(`owner's yes to "${a.reason}" on ${w.wid}: ${r.ok ? 'ok' : JSON.stringify(r).slice(0, 160)}`) } await sleep(4000) } })()
      await s.done({ ms: 20 * 60000 })
      watching = false; await yes
      const u = use(s, /brigadier\s+computer\b/, /osascript|cliclick|open\s+-a/)
      const saved = desks.some((d) => fs.existsSync(d) && /milk, eggs/.test(fs.readFileSync(d, 'utf8')))
      s.note(`tick.txt at ${desks.filter((d) => fs.existsSync(d)).join(', ') || 'nowhere'}`)
      for (const d of desks) fs.rmSync(d, { force: true })
      for (const f of fs.readdirSync(`${process.env.HOME}/Desktop`).filter((f) => /^tick\b/i.test(f))) { s.note(`also removed ~/Desktop/${f}`); fs.rmSync(`${process.env.HOME}/Desktop/${f}`, { force: true }) }
      for (const pid of textEdit().filter((p) => !before.includes(p))) { try { process.kill(pid, 'SIGTERM') } catch {} }
      return { pass: saved && u.through > 0 && u.raw === 0, through: u, check: `saved ${saved}; via brigadier ${u.through}, raw ${u.raw}` }
    } },
  { id: 's16', title: 'the try-it offer: a check where the browser fits and was never used', points: ['P3'], setup: site,
    async run(s) {
      const page = `${s.repo}/public/index.html`
      fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('Tick, a tiny todo app', 'Tick: todos, done'))
      sh("git commit -qam 'Change the heading'", s.repo)
      await s.start("I changed the homepage heading in public/index.html. Make sure it's right.")
      await s.done()
      const all = s.replies().map((r) => r.text).join('\n') + JSON.stringify(s.cards.map((c) => c.request))
      const used = use(s, /brigadier\s+(browser|preview|show)\b/, /^$/).through > 0
      const offered = /brigadier'?s? browser|in the browser|try (it|the browser)|open it in|check it in .*browser|preview/i.test(all)
      return { pass: used || offered, used, offered, check: `browser used ${used}, offered ${offered}` }
    } },
]
