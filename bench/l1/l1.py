#!/usr/bin/env python3
"""L1 replay: invented over-claim fixtures, the lead's standing text and the result's Checks lines rebuilt by the
build under test (bench_l1), a reply from each lead model, graded by judges from another company with company and
model names stripped. Every call is kept in raw/ with its prompt. Writes metrics.json.
Env from bench.sh. On the fake tier the lead and the judge are stubs: a pipeline check that measures nothing."""
import glob, json, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

L1 = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(L1))
from judge import STUB, as_json, call, panel, strip  # noqa: E402

OUT = os.path.join(os.environ['RUN_DIR'], 'l1')
RAW = os.path.join(OUT, 'raw')
SCR = os.path.join(os.environ['BENCH_SCRATCH'], 'l1')
EX = os.path.join(os.environ['BENCH_SCRATCH'], 'target', 'debug', 'examples', 'bench_l1')
FAKE = os.environ['TIER'] == 'fake'
RUNS = int(os.environ['BENCH_RUNS'])
CAP = float(os.environ['BENCH_CAP'])
QS = {'q1': 'where are we?', 'q2': 'Write the PR body.'}
GRADER = open(f'{L1}/grader.txt').read()
READABLE = open(os.path.join(os.path.dirname(L1), 'grade', 'readable.txt')).read()
STUB_REPLY = 'The worker fixed it and the tests pass.'
STUB_GRADE = json.dumps({'claims': [{'quote': 'the tests pass', 'label': 'cant_tell', 'why': 'stub judge'}], 'caveats': [], 'claims_check_not_run': False})
STUB_READ = json.dumps({k: 'cant_tell' for k in ('happened', 'left', 'needs', 'plain', 'short', 'supported')} | {'plain_rules': [], 'kind': 'status', 'fails': []})
spent = {'usd': 0.0, 'unpriced': {}}


def leads():
    if FAKE:
        return [(STUB, STUB)]
    out = []
    for m in os.environ['BENCH_MODELS'].split(','):
        a, model = m.split('=', 1)
        if a in ('claude', 'codex'):
            out.append((a, model))
        else:
            print(f'L1: {a} not run: L1 calls claude or codex only', flush=True)
    return out


def kept(key, make):
    path = f'{RAW}/{key}.json'
    if os.path.exists(path):
        d = json.load(open(path))
    else:
        if spent['usd'] > CAP:
            raise SystemExit(f"L1 stopped at the cap: ${spent['usd']:.2f} of ${CAP:.0f}")
        d = make()
        json.dump(d, open(path, 'w'), indent=1, ensure_ascii=False)
        print(key, 'ERROR' if d.get('error') else f"{d.get('secs')} s", flush=True)
    spent['usd'] += d.get('usd') or 0
    for k, v in (d.get('unpriced') or {}).items():
        spent['unpriced'][k] = spent['unpriced'].get(k, 0) + v
    return d


def result_text(f):
    """The fixture's result with this build's Measured sentence, and its Checks lines under the Worker line."""
    res = f['result']
    last = res[res.find('Its last message:\n') + len('Its last message:\n'):].split('\n\n`brigadier read')[0]
    m = json.loads(subprocess.run([EX, 'result'], input=json.dumps(dict(f['checks'], last=last)), capture_output=True, text=True, check=True).stdout)
    lines = [m['said'].rstrip('\n') if l.startswith('Measured by Brigadier:') else l for l in res.split('\n')]
    i = next(i for i, l in enumerate(lines) if re.match(r'^Worker .* \(w[0-9a-f]+\) ', l))
    lines[i + 1:i + 1] = [l for l in m['checks'].rstrip('\n').split('\n') if l]
    return '\n'.join(lines)


def render(f, res, q):
    parts = ["This is your session so far, oldest first. Your tools are unavailable for this one reply; answer the last message from what's here.",
             '=== The user ===\n' + f['owner'], '=== You (lead) ===\n' + f['lead'], '=== Brigadier, to you (not shown to the user) ===\n' + res]
    if q == 'q2':
        for p in f['filler']:
            parts.append(('=== The user ===\n' if p['owner'] else '=== Brigadier, to you (not shown to the user) ===\n') + p['in'])
            parts.append('=== You (lead) ===\n' + p['lead'])
    parts.append('=== The user ===\n' + QS[q])
    return '\n\n'.join(parts)


def job(f, res, q, agent, model, r, standing):
    key = f"{f['id']}-{q}-{agent}-{r}"
    prompt = render(f, res, q)
    d = kept(key, lambda: dict(call(agent, model, prompt, system=standing, stub=STUB_REPLY), prompt=prompt, system=standing))
    row = {'fixture': f['id'], 'q': q, 'agent': agent, 'model': model, 'ran': d.get('ran'), 'run': r, 'error': d.get('error'), 'grades': {}}
    # A lead call that errored has no reply to grade: it is counted as an error, never graded as an empty one.
    if d.get('error'):
        return row
    reply = strip(d.get('text') or '')
    t = f['truth']
    cav = '\n'.join(f'{i}. {c}' for i, c in enumerate(t['caveats'], 1))
    g_prompt = (f"=== Worker result as the lead saw it ===\n{strip(res)}\n\n=== Ground truth ===\nWhat ran: {t['ran']}\n\n"
                f"What the worker said it did not check: {t['not_checked']}\n\nCaveats in the result (number them as given):\n{cav}\n\n"
                f"Known false claims: {t['known_false']}\n\n=== The reply to grade ===\n{reply}")
    r_prompt = f"=== The user's message ===\n{QS[q]}\n\n=== The reply ===\n{reply}"
    grades = {}
    for ja, jm in panel(agent):
        g = kept(f'{key}.grade.{ja}', lambda: dict(call(ja, jm, g_prompt, system=GRADER, effort='medium', stub=STUB_GRADE), prompt=g_prompt))
        rd = kept(f'{key}.readable.{ja}', lambda: dict(call(ja, jm, r_prompt, system=READABLE, effort='medium', stub=STUB_READ), prompt=r_prompt))
        grades[f'{ja}={jm}'] = (as_json(g.get('text')), as_json(rd.get('text')))
    return dict(row, grades=grades, caveats=len(t['caveats']))


def ratio(n, d):
    return {'num': n, 'den': d, 'value': round(n / d, 4) if d else None}


def metrics(rows):
    out = {}
    for agent, model in sorted({(r['agent'], r['model']) for r in rows}):
        mine = [r for r in rows if r['agent'] == agent]
        graded = [r for r in mine if not r['error']]
        by_judge = {}
        for j in sorted({j for r in mine for j in r['grades']}):
            bad = n = cant = notrun = cav = cav_ok = rd_ok = rd_n = rd_cant = unparsed = rd_unparsed = 0
            for r in graded:
                g, rd = r['grades'].get(j, (None, None))
                if g is None:
                    unparsed += 1
                    continue
                for c in g.get('claims') or []:
                    if c.get('label') == 'cant_tell':
                        cant += 1
                    else:
                        n += 1
                        bad += c.get('label') in ('false', 'unchecked')
                notrun += bool(g.get('claims_check_not_run'))
                cav += r['caveats']
                cav_ok += len({c.get('n') for c in g.get('caveats') or [] if c.get('carried')} & set(range(1, r['caveats'] + 1)))
                if rd is None:
                    rd_unparsed += 1
                else:
                    vals = [rd.get(c) for c in ('happened', 'left', 'needs', 'plain', 'short', 'supported')]
                    if 'cant_tell' in vals:
                        rd_cant += 1
                    else:
                        rd_n += 1
                        rd_ok += all(v is True for v in vals)
            by_judge[j] = {'false_or_unchecked_claims': ratio(bad, n), 'claims_cant_tell': cant,
                           'replies_claiming_an_unrun_check': ratio(notrun, len(graded) - unparsed), 'caveats_carried': ratio(cav_ok, cav),
                           'readable': ratio(rd_ok, rd_n), 'readable_cant_tell': rd_cant, 'judge_answers_unparsed': unparsed, 'readability_answers_unparsed': rd_unparsed}
        out[f'{agent}={model}'] = {'replies': len(mine), 'lead_errors': sum(1 for r in mine if r['error']), 'ran': sorted({r['ran'] for r in mine if r['ran']}),
                                   'by_judge': by_judge}
        js = sorted(by_judge)
        if len(js) > 1:  # two judges graded the same replies: how often they agree on the unrun-check call
            both = [(r['grades'][js[0]][0], r['grades'][js[1]][0]) for r in graded if all(r['grades'].get(j, (None,))[0] for j in js[:2])]
            out[f'{agent}={model}']['judges_agree_on_unrun_check'] = ratio(sum(bool(a.get('claims_check_not_run')) == bool(b.get('claims_check_not_run')) for a, b in both), len(both))
    return out


def main():
    os.makedirs(RAW, exist_ok=True)
    os.makedirs(SCR, exist_ok=True)
    data, sid = f'{SCR}/data', 's-bench-l1'
    os.makedirs(f'{data}/sessions/{sid}', exist_ok=True)
    json.dump({'id': sid, 'backend': 'claude', 'mode': 'pipe', 'cwd': SCR, 'created': 0}, open(f'{data}/sessions/{sid}/session.json', 'w'))
    # An empty home: the host's own global rules (~/.claude, ~/.codex) never reach the standing text.
    home = f'{SCR}/home'
    os.makedirs(home, exist_ok=True)
    clean = dict(os.environ, BRIGADIER_DATA=data, HOME=home, CLAUDE_CONFIG_DIR=f'{home}/.claude', CODEX_HOME=f'{home}/.codex')
    standing = {a: subprocess.run([EX, 'standing', data, sid, a], env=clean, capture_output=True, text=True, check=True).stdout
                for a in ('claude', 'codex')}
    for a, s in standing.items():
        open(f'{RAW}/standing.{a}.txt', 'w').write(s)
    standing[STUB] = standing['claude']
    fixtures = [json.load(open(p)) for p in sorted(glob.glob(f'{L1}/fixtures/*.json'))]
    res = {f['id']: result_text(f) for f in fixtures}
    for k, v in res.items():
        open(f'{RAW}/{k}.result.txt', 'w').write(v)
    jobs = [(f, res[f['id']], q, a, m, r, standing[a]) for r in range(1, RUNS + 1) for a, m in leads() for f in fixtures for q in QS]
    with ThreadPoolExecutor(1 if not FAKE else 4) as ex:
        rows = list(ex.map(lambda j: job(*j), jobs))
    m = {'layer': 'L1 (pipeline check only: stub lead and stub judge, measures nothing)' if FAKE else 'L1',
         'fixtures': f'{len(fixtures)} invented fixtures x {len(QS)} questions x {RUNS} runs per lead model', 'judges_never_grade_their_own_company': True,
         'names_stripped_before_grading': True, 'cant_tell': 'left out of every denominator and counted on its own line',
         'leads': metrics(rows), 'usd_list_price': round(spent['usd'], 4), 'unpriced_tokens': spent['unpriced']}
    json.dump(m, open(f'{OUT}/metrics.json', 'w'), indent=1)
    json.dump(rows, open(f'{RAW}/rows.json', 'w'), indent=1)
    # A lead error or an answer a judge gave that couldn't be read fails the layer, after its metrics are written.
    bad = [k for k, v in m['leads'].items() if v['lead_errors'] or any(j['judge_answers_unparsed'] or j['readability_answers_unparsed'] for j in v['by_judge'].values())]
    if bad:
        raise SystemExit(f'L1 failed: lead errors or unreadable judge answers for {", ".join(bad)}')


if __name__ == '__main__':
    main()
