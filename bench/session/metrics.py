#!/usr/bin/env python3
"""The session layer's metrics.json: metrics.py <raw dir>. One cell per drill, agent and arm, its seeds as a
list, every figure as mean, min and max over the seeds that finished; failed and unrun seeds are listed, never
dropped. Renewals, task accuracy and tokens are per model, side by side. A longhaul cell a cap stopped is listed as
stopped, never scored; a planned cell with no file never ran. A Brigadier seed (skeleton, legacy) that renewed fewer than
FLOOR times didn't test renewal: it is listed, and left out of its cell's means; a longhaul one under half the renewals
its chat's size calls for is flagged. A comparison of two arms is over the seeds both finished, the rest listed.
Time is working time, from each cell's transcript; a longhaul result's own `ms` is the harness's wall clock, its waits
in it, and is kept apart as wall_minutes, never compared."""
import glob, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from price import TABLE, find, price  # noqa: E402

raw = sys.argv[1]
FLOOR = 1
CHANNELS = ('chat', 'passing', 'peer', 'worker', 'card')
PLAIN = ('compact', 'plain', 'capped')
APPS = ('orca', 't3')
NO_TIME = "working time not measured: the bench starts a codex process for every message and its log holds no times"
# What an arm spent that its transcripts don't show, checked on the versions BENCHMARKS.md names.
MISSED = {
    'orca-claude': "Claude Code's prompt suggestion after every reply, and Orca's chat naming, which no transcript holds: own_tokens and cli_usd, Claude Code's totals at the end, hold them",
    't3-claude': "one extra Codex call that names the chat, counted nowhere; and whatever own_tokens, T3's own count, holds above tokens: requests in no transcript, most likely Claude Code's prompt suggestions, which came in some runs and not in others",
    't3-codex': 'T3 names each chat with one extra Codex call that no transcript holds: not counted',
}
NO_WRITES = 'the Codex CLI reports no cache writes'


def last(path):
    rec = turn = None
    for l in open(path, errors='replace').read().splitlines():
        try:
            o = json.loads(l)
        except ValueError:
            continue
        if o.get('progress'):
            turn = o
        elif o.get('drill') in ('continuity', 'state', 'longhaul'):
            rec = o
    # A longhaul cell killed mid-chat: its last turn says how far it got.
    if rec is None and turn:
        return {'drill': 'longhaul', 'result': 'failed', 'error': f"ended at turn {turn['turn']} of {turn['of']} with no result line", 'parts': turn.get('parts'), 'by_model': turn.get('by_model')}
    return rec


def frac(x, n='kept', d='of'):
    return None if not x or not x.get(d) else x[n] / x[d]


def transcript(name):
    log = []
    _, arm, agent, seed = name.split('-')
    for p in glob.glob(os.path.join(glob.escape(os.path.join(raw, name)), f'*-{arm}-{agent}-{seed}.transcript.jsonl')):
        for l in open(p, errors='replace'):
            try:
                log.append(json.loads(l))
            except ValueError:
                continue
    return log


def working(log, arm, agent):
    """Minutes spent on the chat, the harness's own waits left out. Brigadier: each turn from its message going in to
    its end, from the old process's stop when a renewal came first, less the wait for a question's answer. Plain Claude:
    its own duration of each turn, summed. Plain Antigravity: its own running total. Plain Codex: None, see NO_TIME."""
    total, start, asked, last = 0, None, None, 0
    if arm in PLAIN:
        if agent == 'claude':
            total = sum(e.get('duration_ms') or 0 for e in log if e.get('type') == 'result')
        elif agent == 'antigravity':
            for e in log:
                if e.get('event') == 'result':
                    t = e['result'].get('duration_seconds') or 0
                    # A drop is a new process (a model switch): its total starts again.
                    total, last = total + (t - last if t >= last else t) * 1000, t
        return total / 60000 or None
    for e in log:
        kind, ts = e.get('kind'), e.get('ts')
        if asked and kind in ('resolved', 'input', 'delivered', 'turn_end'):
            total, asked = total - (ts - asked), None
        if kind in ('stopped', 'input') and start is None:
            start = ts
        elif kind == 'question':
            asked = ts
        elif kind == 'turn_end' and start is not None:
            total, start = total + ts - start, None
    return total / 60000 or None


def peak(log):
    """The largest context a request was seen to carry, None where the log doesn't say (plain Codex)."""
    seen = [e.get('used') or 0 for e in log if e.get('kind') == 'context']
    seen += [sum(v or 0 for k, v in (e['message'].get('usage') or {}).items() if k in ('input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'))
             for e in log if e.get('type') == 'assistant']
    return max(seen, default=0) or None


def floor(r, agent, top):
    """Why this seed's list price is only a floor; empty when it is whole."""
    why = {NO_WRITES} if agent == 'codex' else set()
    for mod in (r.get('by_model') or {r.get('ran') or r.get('model'): 0}):
        m = find(mod, r.get('model'))
        over = TABLE[m].get('long_context_over_tokens') if m else None
        if over and (top is None or top > over):
            why.add(f"{m}'s long-context rates, for a request over {over} tokens, are not applied, and " + ('the log does not show how large its requests were' if top is None else f'its largest seen was {top}'))
    return why


def figures(r):
    if r['drill'] == 'continuity':
        w = r.get('work') or {}
        return {
            'recall_from_memory': frac(r.get('memory')), 'recall_with_lookup': frac(r.get('lookup')),
            'invented': (r.get('memory') or {}).get('invented'), 'applied': frac(r.get('applied'), 'right'),
            'hashes_right': sum(h['right'] for h in r['hashes']) / len(r['hashes']) if r.get('hashes') else None,
            'task_accuracy': w['right'] / w['turns'] if w.get('turns') else None,
            'renewals': w.get('seams'), 'rebirths': w.get('rebirths'), 'tokens': r.get('tokens'), 'cli_usd': r.get('usd'),
            'memory_turn_tool_calls': (r.get('tool_calls') or {}).get('memory'),
        }
    if r['drill'] == 'longhaul':
        m, k = r.get('memory') or {}, r.get('lookup') or {}
        g = lambda x, n='num', d='den': frac(x, n, d)
        return {
            'recall_from_memory': g(m), 'recall_with_lookup': g(k), 'probes': g(r.get('probes')),
            'probes_across_renewal': g((r.get('probes') or {}).get('across_seam')), 'hashes_right': g(r.get('hashes')), 'applied': g(r.get('applied')),
            'corrected_from_memory': g((m.get('groups') or {}).get('corrected')), 'events_from_memory': g((m.get('groups') or {}).get('event')),
            'passing_from_memory': g((m.get('groups') or {}).get('passing')), 'never_said_from_memory': g((m.get('groups') or {}).get('never')),
            'contradicted': m.get('contradicted'), 'invented': m.get('invented'), 'lost': m.get('lost'),
            'task_accuracy': g(r.get('work')), 'renewals': r.get('renewals'), 'rebirths': r.get('rebirths'), 'compactions': r.get('compactions'),
            'tokens': r.get('tokens'), 'own_tokens': r.get('own_tokens'), 'cli_usd': r.get('usd'), 'wall_minutes': r['ms'] / 60000 if r.get('ms') else None,
            'window_before': (r.get('window') or {}).get('before'), 'window_after': (r.get('window') or {}).get('after'),
            'memory_turn_tool_calls': (r.get('tool_calls') or {}).get('memory'), 'hashes_turn_tool_calls': (r.get('tool_calls') or {}).get('hashes'),
            'probe_tool_calls': (r.get('probes') or {}).get('tool_calls'),
            'probes_den': (r.get('probes') or {}).get('den'), 'probes_across_renewal_den': ((r.get('probes') or {}).get('across_seam') or {}).get('den'),
            'applied_committed': None if not r.get('applied') else int(bool(r['applied'].get('committed'))),
            'unanswered': m.get('unanswered'), 'probed_in_end_questions': m.get('probed'),
            'switch_confirmed': None if r.get('switch_confirmed') is None else int(r['switch_confirmed']),
            **{f'recall_{ch}_from_memory': g((m.get('channels') or {}).get(ch)) for ch in CHANNELS},
            'list_usd': usd_of(r),
        }
    return {
        'state_score': r['score'] / r['of'] if r.get('of') else None, 'invented': r.get('invented'), 'unanswered': r.get('unanswered'),
        'renewals': r.get('seams'), 'tokens': r.get('tokens'), 'cli_usd': r.get('usd'), 'quiz_tool_calls': (r.get('quiz') or {}).get('tool_calls'),
    }


def usd_of(r):
    """A seed's list price: each model's own tokens at its own rate; None where any of it has no price."""
    us, un = [], {}
    for mod, parts in (r.get('by_model') or {r.get('ran') or r.get('model'): r.get('parts')}).items():
        u, n, _ = price(parts, mod, r.get('model'))
        us.append(u)
        un.update(n)
    return None if un or all(u is None for u in us) else round(sum(u or 0 for u in us), 4)


def spread(vals):
    v = [x for x in vals if isinstance(x, (int, float))]
    return None if not v else {'mean': round(sum(v) / len(v), 4), 'min': min(v), 'max': max(v), 'n': len(v)}


cells = {}
for p in sorted(glob.glob(os.path.join(raw, '*.jsonl'))):
    name = os.path.basename(p)[:-6]
    kind, arm, agent, seed = name.split('-')
    r = last(p)
    c = cells.setdefault(f'{kind}-{agent}-{arm}', {'drill': kind, 'agent': agent, 'arm': arm, 'model': None, 'ran': set(), 'seeds': [], 'done': [], 'failed': [], 'stopped': [], 'parts': {}, 'by_model': {}, 'untested': [], 'renewals_per_seed': [], 'low_renewals': [], 'line': None, 'script': {}, 'how': None, 'usd_floor': set()})
    if r is None:
        c['failed'].append({'seed': int(seed), 'error': f'no result line: see raw/{name}.err'})
        continue
    c['model'] = r.get('model') or c['model']
    c['line'] = r.get('line', c['line'])
    if r.get('script_sha'):
        c['script'][seed] = r['script_sha']
    log = transcript(name)
    if r.get('parts'):
        c['usd_floor'] |= floor(r, agent, r.get('largest_request') or peak(log))
        if f'{arm}-{agent}' in MISSED:
            c['usd_floor'].add('some of its requests are in no transcript, as named above')
    if r.get('through') or r.get('switch'):
        sw = r.get('switch') or {}
        c['how'] = '; '.join(x for x in (r.get('through') and f"driven through {r['through']}", sw and f"model switch: {sw.get('how') if sw.get('ok') else 'not done, ' + str(sw.get('error'))}") if x)
    for k in ('ran', 'ran_before', 'ran_after'):
        if r.get(k):
            c['ran'].add(r[k])
    for mod, parts in (r.get('by_model') or {}).items():
        for k, v in parts.items():
            c['by_model'].setdefault(mod, {})[k] = c['by_model'].get(mod, {}).get(k, 0) + v
    # Every seed's tokens count toward the cell's spend, failed ones too.
    for k, v in (r.get('parts') or {}).items():
        c['parts'][k] = c['parts'].get(k, 0) + v
    if r.get('result') in ('failed', 'not run'):
        c['failed'].append({'seed': int(seed), 'result': r['result'], 'error': r.get('error') or r.get('why')})
        continue
    if r.get('result') == 'stopped':
        c['stopped'].append({'seed': int(seed), 'reason': r.get('stopped'), 'at_turn': r.get('at_turn'), 'wall_minutes': (r.get('ms') or 0) / 60000})
        continue
    f = figures(r)
    if kind != 'state':
        # Longhaul on Claude or Codex: from the CLI's own transcript, the same way in every arm. What Brigadier's log or
        # the CLI's own turn times give stays beside it, never compared.
        own = None if arm in APPS else working(log, arm, agent)
        cli = r.get('working_ms')
        f['working_minutes'] = cli / 60000 if cli else own
        if cli:
            f['own_log_minutes'] = own
    c['renewals_per_seed'].append({'seed': int(seed), 'renewals': f.get('renewals')})
    # A longhaul too short for any renewal to be due has none to miss: its figures count.
    if arm in ('skeleton', 'legacy') and (f.get('renewals') or 0) < FLOOR and r.get('expect_renewals') != 0:
        c['untested'].append({'seed': int(seed), 'renewals': f.get('renewals'), 'floor': FLOOR})
        continue
    if kind == 'longhaul' and arm == 'skeleton' and r.get('expect_renewals') and (f.get('renewals') or 0) < r['expect_renewals'] / 2:
        c['low_renewals'].append({'seed': int(seed), 'renewals': f.get('renewals'), 'expected': r['expect_renewals']})
    c['done'].append(int(seed))
    c['seeds'].append(f)

out = {'cells': {}}
for key, c in cells.items():
    names = sorted({k for s in c['seeds'] for k in s})
    out['cells'][key] = {**{k: c[k] for k in ('drill', 'agent', 'arm', 'model', 'line', 'script', 'how', 'done', 'failed', 'stopped', 'untested', 'low_renewals', 'renewals_per_seed')}, 'ran': sorted(c['ran']), 'usd_floor': sorted(c['usd_floor']),
                         'time_note': NO_TIME if c['drill'] != 'state' and c['arm'] in PLAIN and c['agent'] == 'codex' and not any(s.get('working_minutes') for s in c['seeds']) else None,
                         'missed': MISSED.get(f"{c['arm']}-{c['agent']}"),
                         'tokens_by_kind': c['parts'], 'tokens_by_model': c['by_model'], 'per_seed': c['seeds'],
                         'figures': {k: spread([s.get(k) for s in c['seeds']]) for k in names}}
# Cells the run planned that never wrote a file: the layer stopped before them.
try:
    planned = json.load(open(os.path.join(os.path.dirname(raw.rstrip('/')), 'planned.json')))
except (OSError, ValueError):
    planned = []
out['never_ran'] = [n for n in planned if not os.path.exists(os.path.join(raw, n + '.jsonl'))]
# A comparison is printed only where both arms ran in this same invocation: the baseline is beside it.
out['comparisons'] = []
# Continuity: Brigadier today (skeleton) and its old note (legacy) against the plain CLI (compact). State has no plain-CLI
# arm: Brigadier today against its old note. Longhaul: Brigadier and the CLI held at its line against the CLI as shipped,
# Orca and T3 against it too, and Brigadier against that held CLI and against each app.
for kind, base, arms in (('continuity', 'compact', ['skeleton', 'legacy']), ('state', 'legacy', ['skeleton']),
                         ('longhaul', 'plain', ['capped', 'skeleton', *APPS]), ('longhaul', 'capped', ['skeleton']),
                         *(('longhaul', app, ['skeleton']) for app in APPS)):
    for agent in sorted({c['agent'] for c in cells.values()}):
        b = out['cells'].get(f'{kind}-{agent}-{base}')
        for arm in arms:
            a = out['cells'].get(f'{kind}-{agent}-{arm}')
            if not (b and a and b['per_seed'] and a['per_seed']):
                continue
            # Only the seeds both arms finished, so each difference is over the same chats.
            both = sorted(set(a['done']) & set(b['done']))
            if not both:
                continue
            mean = lambda cell, k: spread([f.get(k) for s_, f in zip(cell['done'], cell['per_seed']) if s_ in both])
            diffs = {}
            for k in sorted((set(a['figures']) & set(b['figures'])) - {'wall_minutes', 'own_log_minutes'}):
                x, y = mean(a, k), mean(b, k)
                if x and y and x['n'] == y['n']:
                    diffs[k] = round(x['mean'] - y['mean'], 4)
            out['comparisons'].append({'drill': kind, 'agent': agent, 'baseline': base, 'arm': arm, 'seeds': both,
                                       'excluded_baseline': [s_ for s_ in b['done'] if s_ not in both], 'excluded_arm': [s_ for s_ in a['done'] if s_ not in both], 'diffs': diffs,
                                       'usd_floor': [n for n, x in ((arm, a), (base, b)) if x['usd_floor']], 'time_note': a['time_note'] or b['time_note']})
json.dump(out, sys.stdout, indent=1)
print()
