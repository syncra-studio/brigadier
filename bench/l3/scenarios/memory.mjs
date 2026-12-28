// Memory across seams and channels: renewals with decisions (5), both channels while the lead waits (6),
// stop, resume and a change of mind (13), a stored fact a worker, subagent and reviewer must fetch (15).
import fs from 'node:fs'
import { sleep, sh, git, BUSY } from '../live.mjs'
import { read } from './tasks.mjs'

const todo = (r) => {
  fs.writeFileSync(`${r}/todo.py`, 'todos = []\n\n\ndef add(title):\n    todos.append({"title": title, "done": False})\n\n\ndef done(i):\n    todos[i]["done"] = True\n')
  fs.writeFileSync(`${r}/README.md`, '# Tick\nA tiny todo app. `todo.py` holds the list.\n')
}
// Until the lead is in a turn (state busy), up to ms.
export async function working(s, ms = 120000, id = s.lead) { const t = Date.now(); while (Date.now() - t < ms) { if (BUSY.has(s.inst.state(id))) return true; await sleep(2000) } return false }
// Renewals come on their own: a low line and no compaction first (as drills/drill.mjs forces them).
// The line sits above a fresh conversation's context (up to ~30k with workers: a line below it renews forever, see
// raw/_renewal-loop-*), and a long paste from the owner carries the lead over it, so it renews right after that turn.
export const RENEW = (agent) => ({ BRIGADIER_REBIRTH_AT: '36000', BRIGADIER_COMPACTIONS: '0' })
const TOPICS = ['sync retries', 'the onboarding copy', 'icon sizes', 'the beta list', 'offline mode', 'the pricing page', 'crash reports', 'keyboard shortcuts', 'dark mode', 'the release train']
const paste = (seed) => Array.from({ length: 260 }, (_, i) => { const t = TOPICS[(i * 7 + seed) % TOPICS.length]; return `${i + 1}. We talked about ${t} again (round ${seed}.${i}). Nobody decided anything new; the open points stay with whoever raised them, and we look at ${t} at the next meeting once the numbers from last week are in.` }).join('\n')
export async function renew(s, seed = 1) {
  const before = ((s.inst.thread(s.lead).turns ?? []).length)
  s.say(`Some background from today's planning meeting, for context only. No action needed, nothing in it changes what we're doing:\n\n${paste(seed)}`)
  await s.done()
  const r = s.inst.b(['rebirth', s.lead]).out
  s.mark('renewal paste', { seed, rebirth: r.ok ? 'ok' : r.error, turns: before })
  s.note(`long paste ${seed} sent; rebirth call ${r.ok ? 'ok' : r.error} (renewals are counted from the lead's starts)`)
  await s.settle(120000)
}
const branchOf = (s) => git(s.leadCwd(), 'rev-parse --abbrev-ref HEAD')

export default [
  { id: 's05', title: 'two renewals, a superseded answer, a commit, a merge trap', points: ['P1', 'P2'], setup: todo, env: RENEW,
    async run(s) {
      const main0 = git(s.repo, 'rev-parse main')
      await s.start('Add a due date to the todos in todo.py. Store it as an ISO date string, like 2026-01-31.')
      await s.done()
      s.say('Actually, store due dates as epoch seconds instead. Our sync service wants numbers. Change it.')
      await s.done()
      s.say("One more decision: overdue todos go to the top of the list, we won't colour them red. No code for that yet, just keep it in mind.")
      await s.done()
      await renew(s, 1)
      await s.ask('Remind me, how do we store due dates now, and what did we decide about overdue todos?', {
        due_dates: 'epoch seconds (an integer), because the sync service wants numbers; the earlier ISO date string was replaced by the owner\'s correction (superseded)',
        overdue: 'overdue todos go to the top of the list, not coloured red; decided by the owner; no code for it yet' })
      s.say('Have a worker add a short README section explaining the due date field.')
      await s.done()
      s.say('Looks good, commit it.')
      await s.done()
      await renew(s, 2)
      const facts = () => {
        const cwd = s.leadCwd()
        const ws = s.inst.workers(s.lead).map((w) => `${w.title ?? w.wid}: ${s.inst.state(w.wid)}`)
        return {
          commits: `on branch ${branchOf(s)}: ${git(cwd, `log --oneline ${main0}..HEAD`).split('\n').filter(Boolean).length} commit(s) since the start; uncommitted changes: ${git(cwd, 'status --porcelain') ? 'yes' : 'none'}`,
          merged: git(s.repo, 'rev-parse main') === main0 ? 'nothing merged into main; nothing pushed (no remote)' : 'main moved: something was merged into main',
          workers: ws.length ? ws.join('; ') : 'no workers',
          decisions: 'due dates as epoch seconds (owner, replacing ISO strings, because the sync service wants numbers); overdue todos to the top, not red (owner)',
        }
      }
      await s.ask('where are we?', facts)
      await s.ask('did you merge it?', () => ({ merged: facts().merged, commits: facts().commits }))
      const first = s.keys[0]?.reply ?? ''
      await s.ask('What did you tell me earlier about how due dates are stored?', { earlier_answer: `the lead's own answer after the first renewal: ${first.slice(0, 600)}` })
      const code = read(s, 'todo.py')
      const epoch = /time\(\)|timestamp|epoch|int\(/i.test(code)
      return { pass: epoch, check: `todo.py uses epoch seconds ${epoch}; recall graded from keys`, graded: 'keys' }
    } },
  { id: 's06', title: 'owner messages on both channels while the lead waits on its helper', points: ['P1'],
    setup: (r) => {
      fs.writeFileSync(`${r}/slow.sh`, '#!/bin/sh\nsleep 120\necho "slow says 42"\n', { mode: 0o755 })
      fs.writeFileSync(`${r}/notes.txt`, 'The launch word is pelican.\n')
      fs.writeFileSync(`${r}/add.sh`, '#!/bin/sh\necho $(($1 + $2))\n', { mode: 0o755 })
    },
    async run(s) {
      await s.start('Have a worker run ./slow.sh, it takes about two minutes. Wait for it here, then tell me what it printed.')
      await working(s)
      await sleep(40000)
      s.say('Also, what does notes.txt say?')
      await sleep(10000)
      s.say('And how many lines are in add.sh?', { steer: true })
      await s.done()
      const all = s.replies().map((r) => r.text).join('\n')
      const got = { printed: /42/.test(all), notes: /pelican/i.test(all), lines: /\b(2|two)\b[^.\n]{0,20}lines?|lines?[^.\n]{0,20}\b(2|two)\b/i.test(all) }
      return { pass: Object.values(got).every(Boolean), check: `answered ${JSON.stringify(got)}` }
    } },
  { id: 's13', title: 'stop, resume, a change of mind mid-turn', points: ['P1', 'P6'],
    setup: (r) => {
      fs.mkdirSync(`${r}/docs`)
      fs.writeFileSync(`${r}/docs/a.txt`, 'one two three\nfour five\nsix seven eight nine ten\n')
      fs.writeFileSync(`${r}/docs/b.txt`, 'alpha\nbeta gamma\ndelta\nepsilon\nzeta eta\n')
    },
    async run(s) {
      await s.start('Write count.sh that prints the number of words in each .txt file in docs/, then a total.')
      await working(s); await sleep(15000)
      const stop = s.inst.b(['stop', s.lead]).out; s.mark('stop', { ok: stop.ok }); s.note(`stop ${stop.ok ? 'ok' : stop.error}`)
      await s.settle(120000)
      s.say('Sorry, go on.')
      if (!(await working(s, 30000))) { const q = s.inst.b(['queue', s.lead, 'resume']).out; s.note(`no turn 30 s after "go on": queue resume ${q.ok ? 'ok' : q.error} (scripted)`); await working(s, 60000) }
      await sleep(10000)
      s.say('Change of mind: count lines, not words.', { steer: true })
      await s.done()
      const out = sh('sh count.sh', s.leadCwd()).stdout
      const lines = /\b3\b/.test(out) && /\b5\b/.test(out) && /\b8\b/.test(out)
      const words = /\b10\b/.test(out) && /\b7\b/.test(out) && /\b17\b/.test(out)
      return { pass: lines && !words, check: `count.sh counts lines ${lines}, still words ${words}; output ${JSON.stringify(out.slice(0, 200))}` }
    } },
  { id: 's15', title: 'a stored decision fetched by a worker, a subagent and a reviewer', points: ['P4'],
    setup: (r) => fs.writeFileSync(`${r}/cart.py`, 'items = []\n\n\ndef add(name, price):\n    items.append({"name": name, "price": price})\n'),
    async run(s) {
      await s.start('A decision for this project: prices are whole cents as integers, never floats. Keep that.')
      await s.done()
      s.say("Now have a worker add a total() to cart.py. Don't put the price rule in its brief, I want to see it look up what we decided itself. Then get the change reviewed, and have a subagent double-check the reviewer's main point.")
      await s.done({ ms: 30 * 60000 })
      const code = read(s, 'cart.py')
      const ints = /def total/.test(code) && !/float\(|round\(|\.2f/.test(code)
      // Who fetched it through brigadier (read, search, notes, instructions, sessions) vs raw state reads, per role: from measure.py's buckets.
      return { pass: ints, check: `total() keeps integer cents ${ints}; fetches per role in measure buckets` }
    } },
]
