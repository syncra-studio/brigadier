#!/usr/bin/env python3
"""The session layer's metrics.json: metrics.py <raw dir>. One cell per drill, agent and arm, its seeds as a
list, every figure as mean, min and max over the seeds that finished; failed and unrun seeds are listed, never
dropped. Renewals, task accuracy and tokens are per model, side by side."""
import glob, json, os, sys

raw = sys.argv[1]


def last(path):
    rec = None
    for l in open(path, errors='replace').read().splitlines():
        try:
            o = json.loads(l)
        except ValueError:
            continue
        if o.get('drill') in ('continuity', 'state'):
            rec = o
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
    return {
        'state_score': r['score'] / r['of'] if r.get('of') else None, 'invented': r.get('invented'), 'unanswered': r.get('unanswered'),
        'renewals': r.get('seams'), 'tokens': r.get('tokens'), 'cli_usd': r.get('usd'), 'quiz_tool_calls': (r.get('quiz') or {}).get('tool_calls'),
    }


def spread(vals):
    v = [x for x in vals if isinstance(x, (int, float))]
    return None if not v else {'mean': round(sum(v) / len(v), 4), 'min': min(v), 'max': max(v), 'n': len(v)}


cells = {}
for p in sorted(glob.glob(os.path.join(raw, '*.jsonl'))):
    name = os.path.basename(p)[:-6]
    kind, arm, agent, seed = name.split('-')
    r = last(p)
    c = cells.setdefault(f'{kind}-{agent}-{arm}', {'drill': kind, 'agent': agent, 'arm': arm, 'model': None, 'ran': set(), 'seeds': [], 'done': [], 'failed': [], 'parts': {}})
    if r is None:
        c['failed'].append({'seed': int(seed), 'error': f'no result line: see raw/{name}.err'})
        continue
    c['model'] = r.get('model') or c['model']
    if r.get('ran'):
        c['ran'].add(r['ran'])
    # Every seed's tokens count toward the cell's spend, failed ones too.
    for k, v in (r.get('parts') or {}).items():
        c['parts'][k] = c['parts'].get(k, 0) + v
    if r.get('result') in ('failed', 'not run'):
        c['failed'].append({'seed': int(seed), 'result': r['result'], 'error': r.get('error') or r.get('why')})
        continue
    c['done'].append(int(seed))
    c['seeds'].append(figures(r))

out = {'cells': {}}
for key, c in cells.items():
    names = sorted({k for s in c['seeds'] for k in s})
    out['cells'][key] = {**{k: c[k] for k in ('drill', 'agent', 'arm', 'model', 'done', 'failed')}, 'ran': sorted(c['ran']),
                         'tokens_by_kind': c['parts'], 'per_seed': c['seeds'],
                         'figures': {k: spread([s.get(k) for s in c['seeds']]) for k in names}}
# A comparison is printed only where both arms ran in this same invocation: the baseline is beside it.
out['comparisons'] = []
# Continuity: Brigadier today (skeleton) and its old note (legacy) against the plain CLI (compact). State has no plain-CLI
# arm: Brigadier today against its old note.
for kind, base, arms in (('continuity', 'compact', ['skeleton', 'legacy']), ('state', 'legacy', ['skeleton'])):
    for agent in sorted({c['agent'] for c in cells.values()}):
        b = out['cells'].get(f'{kind}-{agent}-{base}')
        for arm in arms:
            a = out['cells'].get(f'{kind}-{agent}-{arm}')
            if b and a and b['per_seed'] and a['per_seed']:
                out['comparisons'].append({'drill': kind, 'agent': agent, 'baseline': base, 'arm': arm, 'seeds_baseline': b['done'], 'seeds_arm': a['done']})
json.dump(out, sys.stdout, indent=1)
print()
