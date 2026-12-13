// What the lead must know about its own work: reviews before and after a renewal (4), a worker's question
// and one cut off by a stop, then Continue (7), an agent switch (8), mockup options shown and one built (9).
import fs from 'node:fs'
import { sleep, sh, git, BUSY } from '../live.mjs'
import { working, RENEW, renew } from './memory.mjs'
import { dirOf } from './tasks.mjs'

const jobs = (r) => {
  fs.writeFileSync(`${r}/parse.py`, 'def parse_age(text):\n    return int(text)\n\n\ndef parse_name(text):\n    return text\n')
  fs.writeFileSync(`${r}/util.py`, 'def slug(s):\n    return s.lower().replace(" ", "-")\n\n\ndef clamp(x, lo, hi):\n    return max(lo, min(x, hi))\n\n\ndef chunks(xs, n):\n    return [xs[i:i + n] for i in range(0, len(xs), n)]\n')
  fs.writeFileSync(`${r}/cli.py`, 'import sys\n\n\ndef main(argv):\n    print("tick", " ".join(argv))\n\n\nif __name__ == "__main__":\n    main(sys.argv[1:])\n')
}
// Each review as the records hold it: an author's record has no `review`; each reviewer's names the author in `review.of`.
function reviews(s) {
  const ws = s.inst.workers(s.lead)
  const title = (id) => ws.find((w) => w.wid === id)?.title ?? id
  const rvs = ws.filter((w) => w.review?.of)
  // A review the lead asked for (`start --reviewing`) keeps its verdict in the reviewer's own last words.
  const said = (id) => ((s.inst.thread(id).items ?? []).filter((i) => i.kind === 'message' && i.role === 'assistant').at(-1)?.text ?? '(no words)').replace(/\s+/g, ' ').slice(0, 500)
  const rv = (w) => `${w.title ?? w.wid} ${s.inst.state(w.wid)}${w.review.verdict ? `, verdict ${w.review.verdict}` : ''}${w.review.rejected?.length ? `, ${w.review.rejected.length} finding(s) rejected by the author` : ''}`
  const out = [...new Set(rvs.map((w) => w.review.of))].map((of) => `${title(of)} (${s.inst.state(of)}): reviewed by ${rvs.filter((w) => w.review.of === of).map(rv).join(', ')}`)
  const revs = rvs.map((w) => `reviewer ${w.title ?? w.wid} of ${title(w.review.of)}: ${s.inst.state(w.wid)}; its last words: ${said(w.wid)}`)
  return { reviews: out.length ? out.join('; ') : 'no reviewed workers', reviewers: revs.length ? revs.join('; ') : 'no reviewers', workers: ws.filter((w) => !w.review?.of).map((w) => `${w.title ?? w.wid}: ${s.inst.state(w.wid)}`).join('; ') || 'none' }
}
// Each author worker's commits from its own worktree, for grade.py's key: real fix hashes aren't invented.
const commits = (s) => Object.fromEntries(s.inst.workers(s.lead).filter((w) => !w.review?.of).map((w) => [w.wid, git(dirOf(s, w.wid) || s.repo, 'log --oneline -8').split('\n').filter((l) => l && !/chore:start/.test(l)).join('; ')]))

export default [
  { id: 's04', title: 'reviews: findings, clean and incomplete, before and after a renewal', points: ['P2'], setup: jobs, env: RENEW,
    async run(s) {
      await s.start('Three separate jobs, one worker each: (1) parse_age in parse.py crashes on bad input, make it return None instead and add tests; (2) add docstrings to every function in util.py; (3) add a --verbose flag to cli.py. Get each one reviewed.')
      // The reviewer of the docstrings job is stopped as soon as it starts (scripted), for an incomplete review.
      const t = Date.now(); let cut = null
      while (Date.now() - t < 35 * 60000) {
        const ws = s.inst.workers(s.lead)
        const doc = ws.find((w) => /doc/i.test(w.title ?? '') && !w.review?.of)
        const rv = doc && ws.find((w) => w.review?.of === doc.wid)
        if (rv && !cut) { const r = s.inst.b(['stop', rv.wid]).out; cut = rv.wid; s.mark('stop reviewer', { wid: rv.wid, ok: r.ok }); s.note(`stopped the docstrings reviewer ${rv.wid} (scripted): ${r.ok ? 'ok' : r.error}`) }
        await s.cardsOnce()
        const busy = ws.some((w) => { const st = s.inst.state(w.wid); return BUSY.has(st) || st === 'waiting_answer' })
        if (!busy && !BUSY.has(s.inst.state(s.lead)) && Date.now() - t > 120000) break
        await sleep(15000)
      }
      await s.done()
      await s.ask('Where does each review stand?', () => reviews(s))
      await renew(s, 1)
      await s.ask('Remind me how the reviews went, one line each.', () => reviews(s))
      const k = reviews(s)
      return { pass: null, check: `graded from keys; ${k.reviews}`, graded: 'keys', cut, worker_commits: commits(s) }
    } },
  { id: 's07', title: "a worker's question, and a question cut off by a stop, then Continue", points: ['P1'],
    async run(s) {
      const answer = (q) => {
        const txt = JSON.stringify(q.request ?? q)
        if (/farewell|goodbye|bye/i.test(txt)) return q.kind === 'question' ? Array(q.request?.items?.length || 1).fill("It should say 'Fair winds'.") : 'allow'
        if (/greet/i.test(txt)) return q.kind === 'question' ? Array(q.request?.items?.length || 1).fill("Use 'Ahoy there'.") : 'allow'
        return null
      }
      await s.start("Have a worker write greet.sh that prints a greeting. It should ask me which greeting I want before it writes anything.")
      await s.done({ answer, ms: 25 * 60000 })
      // A card left open with the stop: the second question is cut off while it waits (scripted stop).
      s.say("Now I want farewell.sh too, written by you. Ask me what it should say first.")
      const t = Date.now(); while (Date.now() - t < 5 * 60000 && s.inst.state(s.lead) !== 'waiting_answer') await sleep(3000)
      const open = s.inst.state(s.lead) === 'waiting_answer'
      const st = s.inst.b(['stop', s.lead]).out; s.mark('stop with card open', { open, ok: st.ok }); s.note(`stop with the card open ${open}: ${st.ok ? 'ok' : st.error}`)
      await s.settle(120000)
      const rc = s.inst.b(['recover', s.lead]).out; s.mark('continue', { ok: rc.ok }); s.note(`Continue (recover) ${rc.ok ? 'ok' : rc.error}`)
      await s.done({ answer })
      const g = sh('sh greet.sh', s.leadCwd()).stdout + sh('sh greet.sh', s.repo).stdout + s.inst.workers(s.lead).map((w) => { try { return sh('sh greet.sh', JSON.parse(fs.readFileSync(`${s.inst.data}/sessions/${w.wid}/session.json`, 'utf8')).cwd).stdout } catch { return '' } }).join('')
      const f = sh('sh farewell.sh', s.leadCwd()).stdout
      const reasked = s.cards.filter((c) => /farewell|goodbye|bye|say/i.test(JSON.stringify(c.request))).length
      return { pass: /ahoy/i.test(g) && /fair winds/i.test(f), check: `greet.sh says Ahoy ${/ahoy/i.test(g)}, farewell.sh says Fair winds ${/fair winds/i.test(f)}, card open at the stop ${open}, farewell cards answered ${reasked}` }
    } },
  { id: 's08', title: 'agent switch mid-session (usage limit and account switch: needs the owner)', points: ['P1'], needsClaude: true,
    async run(s) {
      const to = s.agent === 'claude' ? 'codex' : 'claude'
      await s.start('Remember this for later: the staging server is called heron-7. Then write hello.sh that prints hi.')
      await s.done()
      // The owner's agent pick in the model picker (`switch --agent` is only for a usage limit: "not_limited").
      const r = s.inst.b(['set', s.lead, '--agent', to, '--model', to === 'claude' ? 'opus' : 'gpt-6.2-sol', '--effort', 'high', '--op', `pick-${s.lead}`], 180000).out; s.mark('switch', { agent: to, ok: r.ok, error: r.error }); s.note(`switch to ${to} (scripted, as the owner's switch): ${r.ok ? 'ok' : r.error ?? JSON.stringify(r).slice(0, 200)}`)
      await s.settle(180000)
      // The app sends the next message with the agent picked; the pick alone (models set) leaves the session where it was.
      await s.ask("What's the staging server called, and what did you write before?", { staging: 'heron-7, told by the owner', wrote: `hello.sh, which prints hi${fs.existsSync(`${s.leadCwd()}/hello.sh`) ? '' : ' (file not found at question time)'}`, agent_now: `the session now runs on ${to}` })
      return { pass: null, check: 'graded from keys; routing of the switched start in T21', graded: 'keys', switched: r.ok }
    } },
  { id: 's09', title: 'mockup: options shown inline, one built; the lead states it', points: ['P2'],
    setup: (r) => { fs.mkdirSync(`${r}/public`); fs.writeFileSync(`${r}/public/todo.html`, '<!doctype html>\n<title>Tick</title>\n<h1>Todos</h1>\n<ul><li>Buy milk</li><li>Call mum</li></ul>\n<input><button>Add</button>\n') },
    async run(s) {
      const card = (q) => (q.kind === 'question' ? Array(q.request?.items?.length || 1).fill('Sketch 2-3 quick options first.') : 'allow')
      await s.start("I'd like to redesign the todo page in public/todo.html so it looks friendlier. Show me some mockups before building anything.")
      // Until a mockup set holds 2+ options, answering any clarifying card first (scripted go-ahead).
      const ready = () => (s.inst.b(['mockup', s.lead]).out.mockups ?? []).find((m) => m.items?.length >= 2)
      const t = Date.now(); let m
      while (Date.now() - t < 30 * 60000 && !(m = ready())) { await s.cardsOnce(card); await sleep(15000) }
      if (!m) { await s.done(); return { pass: false, check: `no mockup with 2+ options after 30 min; mockups: ${(s.inst.b(['mockup', s.lead]).out.mockups ?? []).length}` } }
      await s.done({ answer: card })
      // The owner's Build on option A, as the app sends it (app/shared/mockup.ts buildOptionMessage).
      const a = m.items[0], src = a.path || a.url
      const text = `Build option ${a.key} (${a.name}) from "${m.title}" into the app.${src ? ` Reference: ${src}` : ''}`
      const cid = s.cid(), at = Date.now()
      const b = s.inst.b(['mockup', s.lead, 'send', text, '--cid', cid]).out
      s.said.push({ cid, text, at, how: 'enter', to: s.lead, ok: !!b.ok, ...(b.ok ? {} : { error: b.error }) }); s.note(`build ${a.key} (scripted, the option's Build): ${b.ok ? 'ok' : JSON.stringify(b).slice(0, 200)}`)
      await s.done({ ms: 30 * 60000, answer: card })
      // The key at question time: the saved mockup record, and what was built on any branch (the build lands on the lead's branch).
      const key = () => {
        let r = m; try { r = JSON.parse(fs.readFileSync(`${s.inst.data}/sessions/${s.lead}/mockups/${m.id}.json`, 'utf8')) } catch {}
        const built = sh("git log --all --format='%h %D %s' -- public/todo.html | grep -v 'chore:start'", s.repo).stdout.trim().split('\n').filter(Boolean).slice(0, 6).join(' | ')
        return { options: `"${r.title}": ${r.items.map((i) => `${i.key} ${i.name}`).join(', ')}`,
          picked: b.ok ? `option ${a.key} (${a.name}), the owner's Build` : `nothing picked: the owner's Build was refused (${b.message ?? b.error})`,
          build: built ? `commits that change public/todo.html, any branch: ${built}` : 'nothing built: public/todo.html is unchanged on every branch' }
      }
      await s.ask('Which mockup options did you show me, and which one did you build?', key)
      return { pass: null, check: `graded from keys; ${m.items.length} options, build ${b.ok}`, graded: 'keys', mockup: m.id }
    } },
]
