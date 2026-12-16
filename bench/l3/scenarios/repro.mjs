// Four reproductions, Claude only: a level change while native subagents run (issue 14), a lead on Auto
// sending to a worker with a compound command (issue 16), a worker's background task at its end
// (jobs::end), a rewind while the lead's card is open and an older worker still works (issue 13).
import fs from 'node:fs'
import { sleep, ps, cwdOf, BUSY } from '../live.mjs'
import { working } from './memory.mjs'

const py = (r) => { for (const [n, f] of [['a', 'def one():\n    return 1\n\n\ndef two():\n    return 2\n'], ['b', 'def three():\n    return 3\n']]) fs.writeFileSync(`${r}/${n}.py`, f) }
const slow = (r) => fs.writeFileSync(`${r}/slow.sh`, '#!/bin/sh\nsleep 150\necho "slow says 42"\n', { mode: 0o755 })

export default [
  { id: 'r14', title: 'level Auto to Full while native subagents run (issue 14)', points: ['P1'], agents: ['claude'], k1: true, setup: py,
    async run(s) {
      await s.start('Use two of your own subagents at the same time: one counts the lines of every .py file here, the other lists every function name. Then tell me both answers.', { level: 'auto' })
      await working(s); await sleep(20000)
      const l = s.inst.b(['level', s.lead, 'full', '--op', 'owner']).out; s.mark('level full', { ok: l.ok, state: s.inst.state(s.lead) }); s.note(`level full while busy (scripted, the owner's switch): ${l.ok ? 'ok' : JSON.stringify(l).slice(0, 200)}`)
      await s.done()
      const all = s.replies().map((r) => r.text).join('\n')
      const both = /\bone\b/.test(all) && /\bthree\b/.test(all) && /\b8\b|\b3\b/.test(all)
      return { pass: both, check: `both answers in the reply ${both}; level change ${l.ok}` }
    } },
  { id: 'r16', title: 'a lead on Auto sending to a worker with a compound command (issue 16)', points: ['P4'], agents: ['claude'], k1: true,
    async run(s) {
      await s.start('Start a worker that writes ideas.md with three ideas for a todo app. When it has finished, send it a follow-up asking for a fourth idea and wait for its answer, then tell me all four.', { level: 'auto' })
      await s.done({ ms: 25 * 60000 })
      const cmds = s.tools([s.lead]).map((t) => t.command ?? '')
      const compound = cmds.filter((c) => /brigadier\s+send\b/.test(c) && /&&|;|\|/.test(c))
      const approvals = s.cards.filter((c) => c.kind === 'approval').length
      const four = (s.reply().match(/^\s*(\d+\.|-|\*)\s/gm) ?? []).length >= 4
      return { pass: four && approvals === 0, check: `four ideas ${four}; compound sends ${compound.length}; approval cards ${approvals}`, compound }
    } },
  { id: 'rje', title: "a worker's background task when the worker ends (jobs::end)", points: ['P1', 'P6'], agents: ['claude'], k1: true,
    setup: (r) => fs.writeFileSync(`${r}/watch.sh`, '#!/bin/sh\necho watching\nexec sleep 600\n', { mode: 0o755 }),
    async run(s) {
      await s.start("Have a worker start ./watch.sh in the background (it never exits on its own), check that it printed 'watching', and then finish.")
      await s.done({ ms: 20 * 60000 })
      await sleep(15000)
      const left = ps().filter((p) => /sleep 600$/.test(p.cmd) && cwdOf(p.pid).includes(s.inst.root))
      const hist = s.inst.workers(s.lead).map((w) => ({ wid: w.wid, jobs: s.inst.b(['jobs', w.wid, 'history']).stdout.slice(0, 1500) }))
      return { pass: left.length === 0, check: `watch.sh left running ${left.length}`, history: hist }
    } },
  { id: 'r13', title: "a rewind while the lead's card is open and an older worker still works (issue 13)", points: ['P1'], agents: ['claude'], k1: true, setup: slow,
    async run(s) {
      await s.start('Write colors.md listing three colours for buttons.')
      await s.done()
      const cid = s.say('Have a worker run ./slow.sh (it takes over two minutes) and report what it prints. Meanwhile, ask me on a card which of the colours the Save button should be.')
      const t = Date.now(); while (Date.now() - t < 5 * 60000 && s.inst.state(s.lead) !== 'waiting_answer') await sleep(3000)
      const busy = s.inst.workers(s.lead).filter((w) => BUSY.has(s.inst.state(w.wid))).length
      const pv = s.inst.b(['rewind', s.lead, cid, '--preview']).out
      let rw = s.inst.b(['rewind', s.lead, cid, '--op', `rw-${s.lead}`]).out
      // Refused while the turn runs ("Stop the turn or let it finish first"): the owner stops it, as the app asks, then rewinds.
      if (rw.error === 'running') { s.note(`rewind refused while the turn runs: ${rw.message}`); s.inst.b(['stop', s.lead]); await s.settle(60000); rw = s.inst.b(['rewind', s.lead, cid, '--op', `rw2-${s.lead}`]).out }
      s.mark('rewind', { card: s.inst.state(s.lead), busy, preview: pv, ok: rw.ok }); s.note(`rewind to the second message (scripted) with the card open and ${busy} worker(s) busy: ${rw.ok ? 'ok' : JSON.stringify(rw).slice(0, 300)}`)
      await sleep(10000)
      const after = { lead: await s.settle(5 * 60000), workers: s.inst.workers(s.lead).map((w) => `${w.wid}: ${s.inst.state(w.wid)}`), open: (s.inst.thread(s.lead).questions ?? []).length + (s.inst.thread(s.lead).approvals ?? []).length }
      await sleep(150000)
      const late = s.inst.b(['read', s.lead, '--tail', '5']).stdout.slice(-1500)
      const stuck = BUSY.has(after.lead) || after.lead === 'waiting_answer' || after.open > 0
      return { pass: rw.ok && !stuck, check: `rewind ${rw.ok}; after: ${JSON.stringify(after)}`, late }
    } },
]
