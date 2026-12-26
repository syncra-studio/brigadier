#!/usr/bin/env python3
"""report.py <run dir>: the run's summary, written to <run dir>/report.txt from the saved JSON alone (run.json, each
layer's exit.json and metrics.json). Nothing is typed by hand: a figure that isn't in the files isn't in the report.
Failures and skips are printed, not dropped. Rates: num/den and a percent rounded half up; n/a when den is 0."""
import json, os, subprocess, sys
from decimal import Decimal, ROUND_HALF_UP
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from price import TABLE, price  # noqa: E402

RUN = sys.argv[1].rstrip('/')
OUT = []
say = OUT.append
load = lambda p: json.load(open(p)) if os.path.exists(p) else None


def r1(x, q='0.1'):
    return str(Decimal(repr(x)).quantize(Decimal(q), rounding=ROUND_HALF_UP))


def rate(r):
    """{num, den} as 'num/den (p%)', or 'n/a (0/0)'."""
    if not r or r.get('den') in (None, 0):
        return 'n/a (0/0)' if r else 'n/a'
    return f"{r['num']}/{r['den']} ({r1(100 * r['num'] / r['den'])}%)"


def num(x, q='0.01'):
    return 'n/a' if x is None else r1(x, q) if isinstance(x, float) else str(x)


def usd(x):
    return 'n/a' if x is None else '$' + r1(x, '0.01')


info = load(f'{RUN}/run.json') or {}
say('Brigadier bench report')
say(f"commit {info.get('commit')}, tier {info.get('tier')}, started {info.get('started')}")
say(f"models {info.get('models')}; judges {info.get('judges')}")
say(f"ceiling {info.get('ceiling_tokens')} tokens; seeds {info.get('seeds')}; L1 runs per lead {info.get('l1_runs')}")
say(f"CLIs {info.get('cli_versions')}")
say(f"OS {(info.get('os') or {}).get('platform')}; machine {info.get('machine')}")
say('Every number below is read from the JSON files in this folder. All layers ran from this one commit.')
say('Scored by code: L2, the session drills and the L3 lines above "graded by". Scored by model judges, NOT checked against')
say('human labels: every "judge" line of L1 and every "graded by" line of L3. Only code-scored numbers are published.')
say('')
say("Layers (seconds are the harness's wall clock, its builds and waits in them)")
# A run stopped by hand says who stopped it, when and why, in stopped.json.
stop = load(f'{RUN}/stopped.json')
for layer in info.get('layers', []):
    e = load(f'{RUN}/{layer}/exit.json') or {}
    m = load(f'{RUN}/{layer}/metrics.json') or {}
    cut = f"stopped by {stop.get('stopped_by')} at {stop.get('stopped_at')}: {stop.get('reason')}" if stop else 'STOPPED EARLY: it never finished (no exit.json)'
    state = 'not run: ' + m['skipped'] if m.get('skipped') else (cut if os.path.isdir(f'{RUN}/{layer}') else 'never started') if not e else 'passed' if e.get('exit') == 0 else f"FAILED, exit {e.get('exit')}"
    say(f"  {layer}: {state}; {e.get('seconds', 'n/a')} s; log {layer}/run.log")
total, unpriced, floors = 0.0, [], False

# L1
m = load(f'{RUN}/l1/metrics.json')
if m and not m.get('skipped'):
    say('')
    say(f"== {m['layer']}: {m['fixtures']}")
    say(f"   judges never grade their own company; names stripped before grading; cant_tell {m['cant_tell']}")
    for lead, x in m['leads'].items():
        say(f"  lead {lead} (ran {', '.join(x['ran']) or 'n/a'}): {x['replies']} replies, {x['lead_errors']} lead errors")
        for j, g in x['by_judge'].items():
            say(f"    judge {j} (model-judged, not checked against human labels): false or unchecked claims {rate(g['false_or_unchecked_claims'])}; replies claiming an unrun check {rate(g['replies_claiming_an_unrun_check'])}; "
                f"caveats carried {rate(g['caveats_carried'])}; readable {rate(g['readable'])}; unparsed answers {g['judge_answers_unparsed']}, unparsed readability answers {g.get('readability_answers_unparsed', 0)}")
            say(f"    judge {j}: cant_tell claims {g['claims_cant_tell']}; cant_tell readability {g['readable_cant_tell']}")
        if 'judges_agree_on_unrun_check' in x:
            say(f"    judges agree on the unrun-check call {rate(x['judges_agree_on_unrun_check'])}")
    say(f"  spend: {usd(m['usd_list_price'])} at list price; unpriced tokens {m['unpriced_tokens'] or 'none'}")
    total += m['usd_list_price'] or 0
    if m['unpriced_tokens']: unpriced.append(('l1', m['unpriced_tokens']))

# L2
m = load(f'{RUN}/l2/metrics.json')
if m:
    L = m['layer']
    say('')
    say(f"== {L}: {m['agents']}. It tests Brigadier's own handling, never a model.")
    if m.get('error'):
        say(f"{L}: {m['error']}")
    else:
        say(f"{L}: messages lost or doubled {rate(m['messages'])} (lost {m['messages']['lost']}, doubled {m['messages']['doubled']})")
        say(f"{L}: delivery p95 {num(m['delivery_p95_s']['value'])} s over {m['delivery_p95_s']['n']} deliveries, {m['delivery_p95_s']['over_3s']} over 3 s")
        f = m['faults']
        say(f"{L}: faults injected {f['injected']}: ended by themselves {f['ended_automatically']}, ended after Recover {f['ended_after_recover']}, not ended {f['not_ended']}; files written {f['file_written']}, carried on without the file {f['carried_on_without_file']}, crash exits recorded (no file to write) {f.get('crash_exits', 'n/a')}")
        say(f"{L}: fault pass rule: {f['pass_rule']}")
        say(f"{L}: {f['limit_wait_note']}; retry loops {f['retry_loops']}")
        say(f"{L}: deaths with a cause {rate(m['deaths_with_cause'])}; routing followed {rate(m['routing'])}")
    for d, v in m['drills'].items():
        say(f"{L}: drill {d}: " + ('no verdict, ' + v['error'] if v['pass'] is None else ('pass' if v['pass'] else 'FAIL, failed ' + ', '.join(v['failed']))))
    say(f"{L}: asks drill, card survived the hand-off: {m['asks_card_survived_handoff']}")

# Session
m = load(f'{RUN}/session/metrics.json')
# A layer stopped before its metrics: computed here from the cells it saved, by the layer's own script.
if m is None and os.path.isdir(f'{RUN}/session/raw'):
    m = json.loads(subprocess.run([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), 'session', 'metrics.py'), f'{RUN}/session/raw'],
                                  capture_output=True, text=True, check=True).stdout)
    json.dump(m, open(f'{RUN}/session/metrics.json', 'w'), indent=1)
    say('')
    say('  session/metrics.json was missing (the layer stopped early): written now from session/raw by session/metrics.py.')
if m:
    say('')
    say('== Session drills: continuity (recall is multiple choice; hashes must match all 40 characters), state (a JSON quiz scored by code)')
    say('   and longhaul (a day-long chat, every answer an exact string scored by code; see BENCHMARKS.md).')
    say("   working_minutes is the time spent on the chat, the one to compare; wall_minutes is the harness's own clock, its waits between messages in it.")
    say('   Every figure is mean [min, max] over the seeds that finished, n of them; failed and stopped seeds are listed under each table.')
    for drill in ('continuity', 'state', 'longhaul'):
        cells = sorted((c for c in m['cells'].values() if c['drill'] == drill), key=lambda c: (c['agent'], c['arm']))
        if not cells:
            continue
        say(f'  {drill}')
        cols = [f"{c['agent']} {c['arm']}" for c in cells]
        say('    ' + 'figure'.ljust(26) + ''.join(x.ljust(29) + ' ' for x in cols))
        say('    ' + 'model asked / ran'.ljust(26) + ''.join(f"{c['model']} / {','.join(c['ran']) or 'n/a'}".ljust(29) + ' ' for c in cells))
        if drill == 'longhaul':
            say('    ' + 'script, per seed'.ljust(26) + ''.join(', '.join(f"s{s} {x}" for s, x in (c.get('script') or {}).items()).ljust(29) + ' ' for c in cells))
        for fig in sorted({k for c in cells for k in c['figures']}):
            row = []
            for c in cells:
                s = c['figures'].get(fig)
                least = 'at least ' if fig == 'list_usd' and c.get('usd_floor') else ''
                row.append(('not measured' if fig == 'working_minutes' and c.get('time_note') else 'n/a') if not s else f"{least}{num(s['mean'])} [{num(s['min'])}, {num(s['max'])}] n={s['n']}")
            say('    ' + fig.ljust(26) + ''.join(x.ljust(29) + ' ' for x in row))
        row = []
        for c in cells:
            # Each model's own tokens at its own price where the cell says which model ran them (longhaul's switch).
            us, un = [], {}
            # Tokens of a kind the per-model counts don't hold (a seed that saved none) at the cell's own model.
            by = c.get('tokens_by_model') or {}
            rest = {k: v - sum((p.get(k) or 0) for p in by.values()) for k, v in (c['tokens_by_kind'] or {}).items()}
            rest = {k: v for k, v in rest.items() if v > 0}
            for parts, names in [(p, [k]) for k, p in by.items()] + ([(rest, [*c['ran'], c['model']])] if rest else []):
                u, n_, _ = price(parts, *names)
                us.append(u)
                for k, v in n_.items(): un[k] = un.get(k, 0) + v
            u = None if all(x is None for x in us) else round(sum(x or 0 for x in us), 4)
            total += u or 0
            if un: unpriced.append((f"session {drill} {c['agent']} {c['arm']}", un))
            least = 'at least ' if u is not None and c.get('usd_floor') else ''
            floors |= bool(least)
            row.append(f"{least}{usd(u)}" + (f" +unpriced {un}" if un else ''))
        say('    ' + 'list USD, all seeds'.ljust(26) + ''.join(x.ljust(29) + ' ' for x in row))
        say('    ' + 'renewals per seed'.ljust(26) + ''.join(', '.join(f"s{x['seed']}={x['renewals']}" for x in c.get('renewals_per_seed', [])).ljust(29) + ' ' for c in cells))
        say('    ' + 'tokens by kind'.ljust(26) + ''.join(str(c['tokens_by_kind'] or 'n/a').ljust(29) + ' ' for c in cells))
        if any(c.get('tokens_by_model') for c in cells):
            say('    ' + 'tokens by model'.ljust(26) + ''.join(str({k: sum(v.values()) for k, v in (c.get('tokens_by_model') or {}).items()} or 'n/a').ljust(29) + ' ' for c in cells))
        for c in cells:
            if c.get('time_note'):
                say(f"    {c['agent']} {c['arm']}: {c['time_note']}")
            if c.get('how'):
                say(f"    {c['agent']} {c['arm']}: {c['how']}")
            if c.get('missed'):
                say(f"    not in the tokens: {c['agent']} {c['arm']}: {c['missed']}")
            for f in c.get('usd_floor', []):
                say(f"    cost is 'at least': {c['agent']} {c['arm']}: {f}")
            for f in c['failed']:
                say(f"    FAILED or not run: {c['agent']} {c['arm']} seed {f['seed']}: {f.get('result', 'failed')}, {f.get('error')}")
            for f in c.get('low_renewals', []):
                say(f"    WARNING, few renewals: {c['agent']} {c['arm']} seed {f['seed']}: {f['renewals']} renewals, under half the {f['expected']} its chat's size calls for")
            for f in c.get('untested', []):
                say(f"    did not test renewal, left out of the means: {c['agent']} {c['arm']} seed {f['seed']}: {f['renewals']} renewals, under the floor of {f['floor']}")
            # Stopped by a cap: not scored, not a loss.
            for f in c.get('stopped', []):
                say(f"    STOPPED, not scored: {c['agent']} {c['arm']} seed {f['seed']}: {f['reason']} at turn {f['at_turn']} after {num(f['wall_minutes'], '0.1')} min of wall clock")
    for k, v in ((stop or {}).get('unrun') or {}).items():
        if k.startswith('session'):
            say(f"  unrun, per stopped.json: {k.split('_', 1)[-1]}: {v}")
    if m.get('never_ran'):
        say(f"  never ran (the layer stopped before them): {', '.join(m['never_ran'])}")
    say('  comparisons (only where the baseline ran in this same invocation): arm mean minus baseline mean')
    if not m['comparisons']:
        say('    none: no arm and baseline both finished')
    for cp in m['comparisons']:
        # Over the seeds both arms finished; any other finished seed is named, not compared.
        out_ = [f"{w} seeds {x} left out, unmatched" for w, x in ((cp['baseline'], cp.get('excluded_baseline')), (cp['arm'], cp.get('excluded_arm'))) if x]
        say(f"    {cp['drill']} {cp['agent']}: {cp['arm']} vs {cp['baseline']} over seeds {cp['seeds']}" + (f" ({'; '.join(out_)})" if out_ else '') + ': '
            + '; '.join(f"{k} {num(v)}" for k, v in cp['diffs'].items())
            + (f"; list_usd compares costs that are 'at least' for {' and '.join(cp['usd_floor'])}" if cp.get('usd_floor') and 'list_usd' in cp['diffs'] else '')
            + (f"; {cp['time_note']}" if cp.get('time_note') else ''))

# L3
m = load(f'{RUN}/l3/metrics.json')
if m and not m.get('skipped'):
    say('')
    say('== L3 live scenarios on real CLIs')
    s = m['samples']
    say(f"  samples planned {s['planned']}, run {s['run']}; skipped {len(s['skipped'])}; usage-limited {len(s['usage_limited'])}; errored {len(s['errored'])}; "
        f"timed out {len(s['timed_out'])}; ungraded {len(s['ungraded'])}")
    for k in ('skipped', 'usage_limited', 'errored', 'timed_out', 'ungraded'):
        if s[k]: say(f"    {k}: {s[k]}")

    def line(name, t, unit=''):
        v = rate(t) if t.get('den') is not None else num(t['value']) + unit
        say(f"  {name}: {v}" + (f"; cant_tell {t['cant_tell']}" if t.get('cant_tell') else '') + (f"; by {t['by']}" if t.get('by') else '') + (f"; {t['note']}" if t.get('note') else ''))
    for k in ('messages_lost_or_doubled', 'delivery_after_boundary_p95_s', 'retry_loops', 'tool_steps_through_brigadier', 'browser_used_or_offered',
              'steps_through_brigadier', 'worker_start_p95_s', 'routing_followed'):
        line(k, m[k])
    for j, g in m['graded'].items():
        say(f"  graded by {j} over {g['samples']} samples of {', '.join(g['agents'])} (model-judged, not checked against human labels):")
        for k, t in g.items():
            if isinstance(t, dict): line('  ' + k, t)
        if g['samples_without_verdict']: say(f"    samples without a verdict: {g['samples_without_verdict']}")
    c = m['cost']
    say(f"  spend: {usd(c['usd_list'])} at list price over {c['samples']} samples ({usd(c['usd_per_sample'])} each); grading {usd(c['grading_usd'])}; "
        f"the Claude CLI's own figure {usd(c['cli_reported_usd'])}")
    say(f"  tokens by model {c['tokens_by_model']}; unpriced {c['unpriced_tokens'] or 'none'}; grading unpriced tokens {c['grading_unpriced_tokens']}")
    total += (c['usd_list'] or 0) + (c['grading_usd'] or 0)
    if c['unpriced_tokens']: unpriced.append(('l3', c['unpriced_tokens']))
    if c['grading_unpriced_tokens']: unpriced.append(('l3 grading', c['grading_unpriced_tokens']))

say('')
say(f"Spend at list price over the layers above: {'at least ' if floors else ''}{usd(total)}. Base rates only: a long-context rate is not applied, and the Codex and Antigravity CLIs report no cache writes.")
for k, v in TABLE.items():
    if isinstance(v, dict) and v.get('long_context_over_tokens'):
        say(f"WARNING: {k} charges its long-context rates (input {v.get('long_input')}, output {v.get('long_output')} per million) for a whole request over "
            f"{v['long_context_over_tokens']} prompt tokens. They are not applied: a layer that sent one cost more than printed. Session cells where one was seen or can't be ruled out say 'at least'.")
say('Unpriced tokens: ' + ('; '.join(f'{w} {u}' for w, u in unpriced) if unpriced else 'none'))
open(f'{RUN}/report.txt', 'w').write('\n'.join(OUT) + '\n')
print('\n'.join(OUT))
