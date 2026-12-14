#!/usr/bin/env python3
"""The session layer's metrics.json: metrics.py <raw dir>. One cell per drill, agent and arm, its seeds as a
list, every figure as mean, min and max over the seeds that finished; failed and unrun seeds are listed, never
dropped. Renewals, task accuracy and tokens are per model, side by side. A longhaul cell a cap stopped is listed as
stopped, never scored; a planned cell with no file never ran. A Brigadier seed (skeleton, legacy) that renewed fewer than
FLOOR times didn't test renewal: it is listed, and left out of its cell's means; a longhaul one under half the renewals
its chat's size calls for is flagged. A comparison of two arms is over the seeds both finished, the rest listed."""
import glob, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from price import price  # noqa: E402

raw = sys.argv[1]
FLOOR = 1
CHANNELS = ('chat', 'passing', 'peer', 'worker', 'card')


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
            'tokens': r.get('tokens'), 'cli_usd': r.get('usd'), 'minutes': r['ms'] / 60000 if r.get('ms') else None,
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
    c = cells.setdefault(f'{kind}-{agent}-{arm}', {'drill': kind, 'agent': agent, 'arm': arm, 'model': None, 'ran': set(), 'seeds': [], 'done': [], 'failed': [], 'stopped': [], 'parts': {}, 'by_model': {}, 'untested': [], 'renewals_per_seed': [], 'low_renewals': [], 'line': None})
    if r is None:
        c['failed'].append({'seed': int(seed), 'error': f'no result line: see raw/{name}.err'})
        continue
    c['model'] = r.get('model') or c['model']
    c['line'] = r.get('line', c['line'])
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
        c['stopped'].append({'seed': int(seed), 'reason': r.get('stopped'), 'at_turn': r.get('at_turn'), 'minutes': (r.get('ms') or 0) / 60000})
        continue
    f = figures(r)
    c['renewals_per_seed'].append({'seed': int(seed), 'renewals': f.get('renewals')})
    if arm in ('skeleton', 'legacy') and (f.get('renewals') or 0) < FLOOR:
        c['untested'].append({'seed': int(seed), 'renewals': f.get('renewals'), 'floor': FLOOR})
        continue
    if kind == 'longhaul' and arm == 'skeleton' and r.get('expect_renewals') and (f.get('renewals') or 0) < r['expect_renewals'] / 2:
        c['low_renewals'].append({'seed': int(seed), 'renewals': f.get('renewals'), 'expected': r['expect_renewals']})
    c['done'].append(int(seed))
    c['seeds'].append(f)

out = {'cells': {}}
for key, c in cells.items():
    names = sorted({k for s in c['seeds'] for k in s})
    out['cells'][key] = {**{k: c[k] for k in ('drill', 'agent', 'arm', 'model', 'line', 'done', 'failed', 'stopped', 'untested', 'low_renewals', 'renewals_per_seed')}, 'ran': sorted(c['ran']),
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
# and Brigadier against that held CLI.
for kind, base, arms in (('continuity', 'compact', ['skeleton', 'legacy']), ('state', 'legacy', ['skeleton']),
                         ('longhaul', 'plain', ['capped', 'skeleton']), ('longhaul', 'capped', ['skeleton'])):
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
            for k in sorted(set(a['figures']) & set(b['figures'])):
                x, y = mean(a, k), mean(b, k)
                if x and y and x['n'] == y['n']:
                    diffs[k] = round(x['mean'] - y['mean'], 4)
            out['comparisons'].append({'drill': kind, 'agent': agent, 'baseline': base, 'arm': arm, 'seeds': both,
                                       'excluded_baseline': [s_ for s_ in b['done'] if s_ not in both], 'excluded_arm': [s_ for s_ in a['done'] if s_ not in both], 'diffs': diffs})
json.dump(out, sys.stdout, indent=1)
print()
