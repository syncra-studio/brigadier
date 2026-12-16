#!/usr/bin/env python3
"""L2's metrics.json from its raw drill output: metrics.py <raw dir>. Every figure here is from mock agents
(brigadier-fake): it measures Brigadier's own message and fault handling, never a model."""
import json, os, sys

raw = sys.argv[1]
MOCK = 'L2 (mock agents)'


def lines(name):
    p = os.path.join(raw, f'{name}.jsonl')
    out = []
    for l in (open(p, errors='replace').read().splitlines() if os.path.exists(p) else []):
        try:
            out.append(json.loads(l))
        except ValueError:
            pass
    return out


def ratio(n, d):
    return {'num': n, 'den': d, 'value': round(n / d, 4) if d else None}


l2 = lines('l2')
r = next((x for x in reversed(l2) if x.get('drill') == 'l2' and 't4' in x), None)
m = {'layer': MOCK, 'agents': 'mock (brigadier-fake), no model calls'}
if r is None:
    m['error'] = 'the l2 drill wrote no summary: see raw/l2.err'
else:
    t4, t5, t6, t19, t21 = r['t4'], r['t5'], r['t6'], r['t19'], r['t21']
    m['messages'] = {**ratio(t4['lost'] + t4['doubled'], t4['sent']), 'lost': t4['lost'], 'doubled': t4['doubled'],
                     'measures': 'messages from the user, steers and worker results lost or doubled, by id in the mock agent\'s ledger'}
    m['delivery_p95_s'] = {'value': None if t5['all']['p95'] is None else round(t5['all']['p95'] / 1000, 2), 'n': t5['all']['n'], 'over_3s': t5['all']['over_3s']}
    inj = [x for x in r.get('faults', []) if not str(x.get('kind', '')).startswith('clean')]
    m['faults'] = {'injected': t6['injected'], 'ended_automatically': t6['automatic'], 'ended_after_recover': t6['user_recover'], 'not_ended': t6['not_ended'],
                   'limit_wait_ms': r.get('limit_wait_ms'), 'limit_wait_note': f"the usage-limit case waits {r.get('limit_wait_ms')} ms past its reset; the product waits 60 s",
                   'pass_rule': 'a fault passes when the session ends idle and either the file the turn writes exists or a carry-on was delivered and answered (the mock agent cannot redo a cut turn, so a carry-on never writes the file); the crash case: its exit recorded',
                   # The injected faults only: the clean runs beside them are not faults.
                   'file_written': sum(1 for x in inj if x.get('file')), 'carried_on_without_file': sum(1 for x in inj if x.get('file') is False and x.get('carried_on')),
                   'crash_exits': sum(1 for x in inj if x.get('file') is None),
                   'retry_loops': len(t6['loops']), 'runs': r.get('faults', [])}
    m['deaths_with_cause'] = ratio(t19['with_cause'], t19['deaths'])
    m['routing'] = {**ratio(t21['followed'], t21['starts']), 'measures': 'workers started with the routing\'s agent, model and effort'}
m['drills'] = {}
for d in ['l2', 'summary', 'handoff', 'asks']:
    v = next((x for x in reversed(l2 if d == 'l2' else lines(d)) if 'verdict' in x), None)
    m['drills'][d] = {'pass': None, 'error': f'no verdict: see raw/{d}.err'} if v is None else {'pass': v['pass'], 'checked': v['checked'], 'failed': v['failed']}
asks = next((x for x in reversed(lines('asks')) if 'handoff_ok' in x), None)
m['asks_card_survived_handoff'] = None if asks is None else asks['handoff_ok']
json.dump(m, sys.stdout, indent=1)
print()
