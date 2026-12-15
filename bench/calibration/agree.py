#!/usr/bin/env python3
"""agree.py <labels.json> [out dir]: how often each judge in BENCH_JUDGES gives the label a person gave, on items in the
format of example.json. Prints, per judge: items, agreement, Cohen's kappa, and the judge's cant_tell count apart
(a cant_tell is not counted as agreeing or disagreeing). An item's "human" is one label for its "field", or, for L1's
claim lists (field "claims", grader l1/grader.txt), a list of {"quote", "label"}: each claim the person labelled is
paired with the judge's claim sharing most of its words (half at least), else counted as no answer. Each judge's raw
answers go to <out dir>/<judge>.json (default $TMPDIR), reused when present. Grading another company's model with a judge needs that judge here."""
import collections, json, os, re, sys
BENCH = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BENCH)
from judge import as_json, call, judges, strip  # noqa: E402


def pick(answer, field):
    for k in field.split('.'):
        if answer is None: return None
        answer = answer[int(k)] if isinstance(answer, list) else answer.get(k)
    return answer


def words(s):
    return set(re.findall(r'\w+', (s or '').lower()))


def labels(it, answer):
    """[(person's label, judge's label or None)] for one item."""
    if it['field'] != 'claims':
        return [(it['human'], pick(answer, it['field']))]
    got = (answer or {}).get('claims') if isinstance(answer, dict) else None
    out = []
    for h in it['human']:
        w = words(h['quote'])
        n, label = max(((len(w & words(c.get('quote'))), c.get('label')) for c in got or [] if isinstance(c, dict)), default=(0, None))
        out.append((h['label'], label if w and 2 * n >= len(w) else None))
    return out


def kappa(pairs):
    """Cohen's kappa over (person, judge) label pairs; None when it is undefined."""
    n = len(pairs)
    if not n: return None
    po = sum(a == b for a, b in pairs) / n
    ca, cb = collections.Counter(a for a, _ in pairs), collections.Counter(b for _, b in pairs)
    pe = sum(ca[k] * cb[k] for k in ca) / n / n
    return None if pe == 1 else round((po - pe) / (1 - pe), 3)


def main(path, out):
    items = json.load(open(path))['items']
    for agent, model in judges():
        os.makedirs(out, exist_ok=True); keep = os.path.join(out, f'{agent}.json')
        got = json.load(open(keep)) if os.path.exists(keep) else {}
        for it in items:
            if it['id'] not in got:
                stub = {'claims': [dict(quote=h['quote'], label='cant_tell') for h in it['human']]} if it['field'] == 'claims' else {it['field'].split('.')[0]: 'cant_tell'}
                got[it['id']] = call(agent, model, strip(it['prompt']), system=open(os.path.join(BENCH, it['grader'])).read(), effort='medium', stub=json.dumps(stub))
        json.dump(got, open(keep, 'w'), indent=1)
        pairs, cant, failed = [], 0, 0
        for it in items:
            g = got[it['id']]
            for human, label in labels(it, as_json(g.get('text')) if not g.get('error') else None):
                if label is None: failed += 1
                elif label == 'cant_tell': cant += 1
                else: pairs.append((human, label))
        agree = sum(a == b for a, b in pairs)
        print(f'{agent}={model}: {len(items)} items, {len(pairs) + cant + failed} labels; agrees {agree}/{len(pairs)}' + (f' ({agree / len(pairs):.0%})' if pairs else ' (n/a)') +
              f'; kappa {kappa(pairs) if kappa(pairs) is not None else "n/a"}; cant_tell {cant}; no answer {failed}')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else os.environ.get('TMPDIR', '/tmp'))
