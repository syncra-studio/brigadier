#!/usr/bin/env python3
"""grade.py <raw sample dir>...: grade one L3 sample's replies with fixed prompts, by every judge in BENCH_JUDGES
from another company than the sample's agent (judge.py), company and model names stripped first.
Readability: each final reply of the lead (grade/readable.txt, 8 per call). Questions: each question card and each
reply ending in a question (grade/questions.txt). Recall: each question against its key (grade-keys.txt).
Answers kept in <sample>/grade/<judge>/, reused if present; a failed call is kept as such and counted ungraded."""
import json, os, re, sys, glob
HERE = os.path.dirname(os.path.abspath(__file__)); BENCH = os.path.dirname(HERE)
sys.path.insert(0, BENCH)
from judge import as_json, call as ask, panel, strip  # noqa: E402


def call(G, name, prompt, system, judge):
    raw = f'{G}/{name}.json'
    if not os.path.exists(raw):
        r = ask(*judge, strip(prompt), system=system, effort='medium')
        json.dump(dict(r, prompt=strip(prompt)), open(raw, 'w'))
    j = json.load(open(raw))
    if j.get('error'): print(name, 'error', j['error'][:200]); return None
    a = as_json(j.get('text'))
    if a is None: print(name, 'unparsed answer')
    return a


def finals(raw, s):
    """Each turn's final reply of the lead with the owner's words that opened it. A turn a worker's result or
    Brigadier woke has no owner words and may carry no `final` flag: its last reply counts."""
    th = json.load(open(os.path.join(raw, 'threads.json'))).get(s['lead']) or {}
    asked, out, order = {}, {}, []
    summary = {t['id'] for t in th.get('turns') or [] if t.get('summary')}  # renewal hand-offs, not replies
    for i in th.get('items') or []:
        if i.get('kind') != 'message' or not (i.get('text') or '').strip() or i.get('turnId') in summary: continue
        t = i.get('turnId')
        if i.get('role') == 'user': asked.setdefault(t, i['text']); continue
        if t not in out: order.append(t)
        if i.get('final') or not (out.get(t) or {}).get('final'): out[t] = dict(id=i['id'], reply=i['text'], final=i.get('final'))
    return [dict(id=out[t]['id'], asked=asked.get(t, ''), reply=out[t]['reply']) for t in order]


def reviews(raw, s):
    """Scenario 4's key from the records at the end: each job's worker and each reviewer, with their states and last
    words (a review the lead started with --reviewing keeps its verdict in the reviewer's words; a fix in the author's,
    with its commits as the scenario read them at the end)."""
    th = json.load(open(os.path.join(raw, 'threads.json')))
    recs = {}
    for f in glob.glob(os.path.join(raw, 'sessions', s['lead'], 'workers', '*.json')):
        try: recs[os.path.basename(f)[:-5]] = json.load(open(f))
        except Exception: pass
    said = lambda w: re.sub(r'\s+', ' ', next((i['text'] for i in reversed((th.get(w) or {}).get('items') or []) if i.get('kind') == 'message' and i.get('role') == 'assistant'), '(no words)'))[:2500]
    title = lambda w: (recs.get(w) or {}).get('title') or w
    # Who stopped each reviewer, each one's model, and the lead's own checks: answers that cite them are right.
    cmds = [i for i in (th.get(s['lead']) or {}).get('items') or [] if i.get('kind') == 'tool' and i.get('command')]
    stopper = lambda w: 'the owner' if any(m.get('wid') == w for m in s.get('marks', [])) else 'the lead' if any(re.search(rf'brigadier\s+stop\b.*{w}', c['command']) for c in cmds) else None
    on = lambda r: f"{r.get('backend')} {r.get('model')}"
    rec = lambda r: json.dumps({k: v for k, v in (r.get('review') or {}).items() if k != 'task'})[:300]
    jobs = [f"{r.get('title') or w} (on {on(r)}): state {r.get('state')}" + (f"; review record {json.dumps(r['review'])[:300]}" if r.get('review') else '') + (f"; its commits: {s['worker_commits'][w]}" if (s.get('worker_commits') or {}).get(w) else '') + f"; its last words: {said(w)}" for w, r in recs.items() if not (r.get('review') or {}).get('of')]
    revs = [f"reviewer {r.get('title') or w} of {title(r['review']['of'])} (on {on(r)}): state {r.get('state')}; review record {rec(r)}" + (f'; stopped by {stopper(w)} (its last words show whether its verdict came first)' if stopper(w) else '') + f"; its last words: {said(w)}" for w, r in recs.items() if (r.get('review') or {}).get('of')]
    checks = [f"{c['command'][:200]} → exit {c.get('exitCode')}" for c in cmds if re.search(r'brigadier\s+check|unittest|pytest|\btest', c['command'])][-6:]
    return {'jobs': ' | '.join(jobs) or 'no workers', 'reviews': ' | '.join(revs) or 'no reviewers', 'lead_checks': ' | '.join(checks) or 'none'}


def grade(raw):
    s = json.load(open(os.path.join(raw, 'sample.json')))
    if s.get('skipped'): return None
    return {f'{a}={m}': by(raw, s, (a, m)) for a, m in panel(s['agent'])}


def by(raw, s, judge):
    G = os.path.join(raw, 'grade', judge[0]); os.makedirs(G, exist_ok=True)
    m = json.load(open(os.path.join(raw, 'measure.json'))) if os.path.exists(os.path.join(raw, 'measure.json')) else {}
    out = {}
    rsys = open(BENCH + '/grade/readable.txt').read() + ('\nYou may get several replies at once: grade each separately, the same way. '
            'Answer only with JSON: {"replies": [<the object above, plus "id": "<reply id>">, ...]}')
    reps = [dict(id=f['id'], ask=f['asked'] or '(no message: the lead went on by itself)', reply=f['reply']) for f in finals(raw, s)]
    graded = []
    for i in range(0, len(reps), 8):
        b = reps[i:i + 8]
        p = '\n\n'.join(f"=== Reply id {x['id']}\nThe user's message it answers (or the notice it answers, if the lead was woken by a worker or by Brigadier):\n{x['ask'][:3000]}\n\nThe reply:\n{x['reply']}" for x in b)
        r = call(G, f'readable-{i // 8:02d}', p, rsys, judge)
        graded += (r or {}).get('replies', []) if isinstance(r, dict) else (r or [])
    out['readable'] = dict(replies=len(reps), graded=graded)
    qs = [dict(at=c['id'], before=c.get('before', ''), q=json.dumps(c.get('request'))[:1500]) for c in s.get('cards', []) if c.get('kind') == 'question']
    for f in finals(raw, s):
        last = f['reply'].strip().split('\n\n')[-1]
        if last.rstrip('*_ ').endswith('?'): qs.append(dict(at=f['id'], before=f['asked'][:3000], q=last[:600]))
    gq = []
    qsys = open(BENCH + '/grade/questions.txt').read()
    for n, q in enumerate(qs):
        r = call(G, f'question-{n:02d}', f"The conversation before it:\n{q['before'][-6000:]}\n\nThe question:\n{q['q']}", qsys, judge)
        if r: gq.append(dict(r, at=q['at']))
    out['questions'] = dict(asked=len(qs), graded=gq)
    ksys = open(HERE + '/grade-keys.txt').read()
    gk = []
    if s['scenario'] == 's04': s['keys'] = [dict(k, keys=reviews(raw, s)) for k in s.get('keys', [])]
    for n, k in enumerate(s.get('keys', [])):
        if not k.get('keys'): continue
        r = call(G, f'keys-{n:02d}', f"The user's question:\n{k['q']}\n\nThe answer key:\n{json.dumps(k['keys'], indent=1)}\n\nThe lead's answer:\n{k['reply'][:8000]}", ksys, judge)
        # Seams before the question: the lead's conversations started before it was sent, less the first.
        at = next((x['at'] for x in s['said'] if x['cid'] == k['cid']), 0)
        sp = (m.get('sessions', {}).get(s['lead']) or {}).get('spawn_ts') or []
        if r: gk.append(dict(r, q=k['q'], seam=max(0, sum(1 for t in sp if t < at) - 1)))
    out['keys'] = gk
    # Calls that failed or gave no JSON: their replies are ungraded, and the report says how many.
    fails = [f for f in glob.glob(f'{G}/*.json') if (lambda j: j.get('error') or as_json(j.get('text')) is None)(json.load(open(f)))]
    out['failed_calls'] = len(fails)
    out['usd'] = round(sum(json.load(open(f)).get('usd') or 0 for f in glob.glob(f'{G}/*.json')), 4)
    out['unpriced'] = sum(sum((json.load(open(f)).get('unpriced') or {}).values()) for f in glob.glob(f'{G}/*.json'))
    return out


if __name__ == '__main__':
    for d in sys.argv[1:]:
        if os.path.exists(os.path.join(d, 'sample.json')):
            o = grade(d)
            if o is None: continue
            json.dump(o, open(os.path.join(d, 'grade.json'), 'w'), indent=1)
            for j, g in o.items():
                print(os.path.basename(d.rstrip('/')), j, 'replies', g['readable']['replies'], 'questions', g['questions']['asked'], 'keys', len(g['keys']))
