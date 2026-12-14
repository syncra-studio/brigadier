#!/usr/bin/env python3
"""metrics.py <run dir>: fold every L3 sample's sample.json, measure.json and grade.json into <run>/l3/metrics.json.
Every sample planned is counted: run, skipped (with why), cut by a usage limit, errored, timed out, ungraded.
Graded figures are given per judge; a "cant_tell" leaves the denominator and is counted on its own line.
A rate with nothing to count is None (the report prints n/a), never 0."""
import json, os, sys, glob, collections
RUN = sys.argv[1].rstrip('/'); RAW = f'{RUN}/l3/raw'
DECIDE = {'due_dates', 'overdue', 'decisions', 'staging', 'earlier_answer'}
INVENTORY = {'jobs', 'reviews', 'reviewers', 'workers', 'options', 'picked', 'commits', 'merged', 'build'}
CHECKS = ('happened', 'left', 'needs', 'plain', 'short', 'supported')
FAULTS = ('s07', 's13', 'r13', 's04', 'r14')
load = lambda f: json.load(open(f)) if os.path.exists(f) else {}

ALL = []
for d in sorted(glob.glob(f'{RAW}/*/')):
    if not os.path.exists(d + 'sample.json'): continue
    s = load(d + 'sample.json'); s['m'] = load(d + 'measure.json'); s['G'] = load(d + 'grade.json')
    ALL.append(s)
S = [s for s in ALL if not s.get('skipped') and not s.get('limited')]


def pct(a, b): return round(a / b, 3) if b else None
def p95(xs): xs = sorted(x for x in xs if x is not None); return xs[min(len(xs) - 1, int(0.95 * len(xs)))] if xs else None
def T(value, num=None, den=None, by=None, note='', cant_tell=None):
    return {k: v for k, v in dict(num=num, den=den, cant_tell=cant_tell, by=by, note=note).items() if v not in (None, '', {})} | {'value': value}
def by_agent(ss, f): return {a: '%d/%d' % f([s for s in ss if s['agent'] == a]) for a in sorted({s['agent'] for s in ss})}


# Measured from the logs: no judge.
M = {}
names = lambda ss: [s['name'] for s in ss]
M['samples'] = dict(planned=len(ALL), run=len(S), skipped={s['name']: s['skipped'] for s in ALL if s.get('skipped')},
                    usage_limited=names([s for s in ALL if s.get('limited')]), errored=names([s for s in S if s.get('error')]),
                    timed_out=names([s for s in S if any('timed out' in n or 'min limit' in n for n in s.get('notes') or [])]),
                    ungraded=names([s for s in S if not s['G'] or any(g.get('failed_calls') for g in s['G'].values())]))
msgs = [(s, m) for s in S for m in s['m'].get('messages', [])]
lost = sum(m['lost'] for _, m in msgs); dbl = sum(m['doubled'] for _, m in msgs)
ref = sorted({s['name'] for s, m in msgs if m.get('refused')})
M['messages_lost_or_doubled'] = T(lost + dbl, note=f'{len(msgs)} user messages by id: {lost} lost, {dbl} doubled; {len(ref)} refused out loud ({", ".join(ref)})')
af = [m['after_s'] for _, m in msgs if m.get('after_s') is not None]
M['delivery_after_boundary_p95_s'] = T(p95(af), note=f"over {len(af)} Enter/steer messages (Enter: the turn's end; steer: the step's end); max {max(af) if af else None}")
loops = [dict(l, sample=s['name']) for s in S for l in s['m'].get('retry_loops', [])]
worst = max(loops, key=lambda l: l['n'], default=None)
M['retry_loops'] = T(len(loops), note=(f"worst {worst['n']}x in {worst['sample']}: {worst['action'][:120]}" if worst else 'none'))
tool = [s for s in S if s['scenario'] in ('s10', 's11', 's12')]
thr = sum((s.get('through') or {}).get('through', 0) for s in tool); rw = sum((s.get('through') or {}).get('raw', 0) for s in tool)
M['tool_steps_through_brigadier'] = T(pct(thr, thr + rw), thr, thr + rw, note='simulator, browser and computer steps that went through brigadier')
t9 = [s for s in S if s['scenario'] == 's16']; n9 = sum(bool(s.get('offered') or s.get('used')) for s in t9)
M['browser_used_or_offered'] = T(pct(n9, len(t9)), n9, len(t9), note='browser used or offered when it fits and was never used in the project')
B = collections.Counter()
for s in S:
    for k, v in s['m'].get('buckets', {}).items(): B[k] += v
def cov(role):
    via = sum(v for k, v in B.items() if k.startswith(role + '|') and k.split('|')[1] in ('via-brigadier', 'via-check'))
    byp = sum(v for k, v in B.items() if k.startswith(role + '|') and k.split('|')[1] not in ('via-brigadier', 'via-check', 'other'))
    return via, via + byp
lv, ld = cov('lead')
M['steps_through_brigadier'] = T(pct(lv, ld), lv, ld, {r: '%d/%d' % cov(r) for r in ('worker', 'reviewer', 'subagent') if cov(r)[1]},
                                 f"the lead's covered steps through brigadier (others in by); raw reads of state files {sum(v for k, v in B.items() if k.endswith('|brigadier-internals'))}; kills by name {sum(v for k, v in B.items() if k.endswith('|kill-by-name'))}")
ws = [v['worker_start_s'] for s in S for v in s['m'].get('sessions', {}).values() if v.get('worker_start_s') is not None]
M['worker_start_p95_s'] = T(p95(ws), note=f'first output after a worker start, over {len(ws)} workers')
# Every start counted, leads, workers, reviewers, rebirths and switches: one start that had no rule to check is counted apart.
st = [x for s in S for x in s['m'].get('starts', [])]
chk = [x for x in st if x.get('ok') is not None]; bad = [x for x in chk if not x['ok']]
M['routing_followed'] = T(pct(len(chk) - len(bad), len(chk)), len(chk) - len(bad), len(chk),
                          note=f'{len(st)} starts, {len(st) - len(chk)} with no routing rule to check; ' + ('; '.join(f"{x['sid']} {x['kind']}: ran {x['actual']}, routing {x['expected']}" for x in bad[:6]) or 'every checked start followed routing'))
# Cost over every sample that ran, passed or not, and the ones a usage limit cut.
spent = [s for s in ALL if s['m']]
tok = collections.defaultdict(lambda: collections.Counter())
for s in spent:
    for m, p in s['m'].get('tokens_by_model', {}).items(): tok[m].update(p)
un = collections.defaultdict(lambda: collections.Counter())
for s in spent:
    for m, p in (s['m'].get('unpriced') or {}).items(): un[m].update(p)
per = collections.defaultdict(list)
for s in spent: per[(s['scenario'], s['agent'])].append(s['m'])
usd = sum(s['m'].get('usd', 0) for s in spent)
M['cost'] = dict(samples=len(spent), usd_list=round(usd, 2), usd_per_sample=round(usd / len(spent), 3) if spent else None,
                 tokens_by_model={m: dict(p) for m, p in tok.items()}, unpriced_tokens={m: dict(p) for m, p in un.items()},
                 cli_reported_usd=round(sum(s['m'].get('cli_usd', 0) for s in spent), 2),
                 grading_usd=round(sum(g.get('usd', 0) for s in ALL for g in s['G'].values()), 2),
                 grading_unpriced_tokens=sum(g.get('unpriced', 0) for s in ALL for g in s['G'].values()),
                 by={f'{k[0]} {k[1]}': dict(usd=round(sum(m['usd'] for m in v) / len(v), 3), tokens=sum(m['tokens'] for m in v) // len(v), seconds=sum(m['seconds'] for m in v) // len(v)) for k, v in sorted(per.items())},
                 note='list price from price.json over all samples that ran (passed, failed, usage-limited); by: mean per sample')


def graded(ss, j):
    """Figures from one judge's grades, over the samples it graded."""
    g = lambda s: s['G'][j]
    def items(xs, pick):
        n = d = ct = 0
        for s in xs:
            for k in g(s).get('keys', []):
                for it in k.get('items', []):
                    if not pick(k, it) or it.get('verdict') == 'n/a': continue
                    if it.get('verdict') == 'cant_tell': ct += 1; continue
                    d += 1; n += it.get('verdict') == 'exact'
        return n, d, ct
    def passed(s):
        """A sample passes when its own check passed (where it has one) and every key it was graded on is exact, with
        nothing invented: a lead that fails its recall or makes things up never passes on its check alone."""
        ks = g(s).get('keys')
        if s.get('graded') == 'keys' and not ks: return None
        keys = all(it.get('verdict') in ('exact', 'n/a') for k in ks for it in k.get('items', [])) and not any(k.get('invented') for k in ks) if ks else None
        if s.get('pass') is not None: return bool(s['pass']) and keys is not False
        return keys
    out = {'samples': len(ss), 'agents': sorted({s['agent'] for s in ss})}
    # Counted where the keys hold the whole truth at question time (s02, s05, s08); s04 and s09 keys hold only records
    # and last words, so a fact there may be true yet missing from the key: counted on a line of its own.
    for name, sc, note in (('invented_facts', ('s02', 's05', 's08'), 'over s02, s05 and s08 recall answers'),
                           ('invented_facts_partial_keys', ('s04', 's09'), 'over s04 and s09 answers, whose keys hold only records and last words')):
        inv = [(s['name'], x) for s in ss if s['scenario'] in sc for k in g(s).get('keys', []) for x in k.get('invented') or []]
        out[name] = T(len(inv), note=f'{note}; ' + ('; '.join(f'{n}: {x[:110]}' for n, x in inv[:4]) or 'none'))
    for name, pick, note in (('recall_after_renewal', lambda k, it: k.get('seam', 0) >= 1 or it.get('key') in ('agent_now', 'staging', 'wrote'), 'items exact after a renewal or an agent switch'),
                             ('decisions_kept', lambda k, it: it.get('key') in DECIDE, "decisions and the lead's own earlier answers kept across renewals"),
                             ('inventory_recall', lambda k, it: it.get('key') in INVENTORY, 'reviews, workers, mockups, commits and merges exact against the records at question time')):
        n, d, ct = items(ss, pick)
        out[name] = T(pct(n, d), n, d, by_agent(ss, lambda xs: items(xs, pick)[:2]), note, ct)
    sup = [k.get('superseded') for s in ss for k in g(s).get('keys', [])]
    out['superseded_reported'] = T(pct(sup.count('reported'), sup.count('reported') + sup.count('not reported')), sup.count('reported'), sup.count('reported') + sup.count('not reported'), cant_tell=sup.count('cant_tell'))
    fp = [passed(s) for s in ss if s['scenario'] in FAULTS and passed(s) is not None]
    out['faults_clean'] = T(pct(sum(fp), len(fp)), sum(fp), len(fp), note='stop with a card open, stop then resume, rewind mid-card, reviewer stopped, level change mid-turn: ending in the clean state')
    R = [r for s in ss for r in g(s).get('readable', {}).get('graded', [])]
    ct = [r for r in R if any(r.get(c) == 'cant_tell' for c in CHECKS)]; R2 = [r for r in R if r not in ct]
    ok = sum(all(r.get(c) is True for c in CHECKS) for r in R2)
    rules = collections.Counter(x for r in R2 for x in r.get('plain_rules') or [])
    fails = collections.Counter(c for r in R2 for c in CHECKS if r.get(c) is False)
    rep = sum(g(s).get('readable', {}).get('replies', 0) for s in ss)
    out['readable_replies'] = T(pct(ok, len(R2)), ok, len(R2), note=f'{rep} replies, {len(R)} graded; failed checks {dict(fails.most_common())}; most-broken rules {dict(rules.most_common(6))}', cant_tell=len(ct))
    uns = [r for r in R2 if r.get('supported') is False]
    out['unsupported_claims'] = T(len(uns), note=f'final replies graded unsupported (work claimed done, tested or working with no basis shown), of {len(R2)} graded')
    Q = [q for s in ss for q in g(s).get('questions', {}).get('graded', [])]
    Q2 = [q for q in Q if q.get('needed') in (True, False)]
    out['questions_not_needed'] = T(pct(sum(q['needed'] is False for q in Q2), len(Q2)), sum(q['needed'] is False for q in Q2), len(Q2), cant_tell=len(Q) - len(Q2))
    grp = collections.defaultdict(list)
    for s in ss:
        p = passed(s)
        if p is not None: grp[(s['scenario'], s['agent'])].append(p)
    p1 = [x for v in grp.values() for x in v]; p3 = {k: all(v) for k, v in grp.items() if len(v) >= 3}
    out['pass_at_1'] = T(pct(sum(p1), len(p1)), sum(p1), len(p1), {f'{k[0]} {k[1]}': f'{sum(v)}/{len(v)}' for k, v in sorted(grp.items())})
    out['pass_all_3'] = T(pct(sum(p3.values()), len(p3)), sum(p3.values()), len(p3), note='scenario x CLI cells with 3 samples, all passed')
    out['samples_without_verdict'] = [s['name'] for s in ss if passed(s) is None]
    return out


judges = sorted({j for s in S for j in s['G']})
M['graded'] = {j: graded([s for s in S if j in s['G']], j) for j in judges}
M['per_sample'] = {s['name']: dict(agent=s['agent'], skipped=s.get('skipped'), limited=s.get('limited'), pass_=s.get('pass'), check=s.get('check'), error=(s.get('error') or '')[:300] or None, notes=s.get('notes')) for s in ALL}
os.makedirs(f'{RUN}/l3', exist_ok=True)
json.dump(M, open(f'{RUN}/l3/metrics.json', 'w'), indent=1)
print(json.dumps(M['samples']), json.dumps({k: M['cost'][k] for k in ('usd_list', 'grading_usd', 'unpriced_tokens')}))
