"""List-price US dollars for token counts by kind, from price.json. What has no price is returned apart,
with its token count, so a report prints it instead of dropping it."""
import json, os, re

TABLE = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'price.json')))
KINDS = ('input', 'cache_read', 'cache_write', 'cache_write_1h', 'output')


def find(*names):
    """The table's model for the first of these names given: the id the CLI reported, else the one asked for. A
    reported id the table lacks is unpriced, never priced as the model asked for."""
    n = next((n for n in names if n), None)
    if not n:
        return None
    n = TABLE['aliases'].get(n, n)
    if n in TABLE and not n.startswith('_'):
        return n
    # A dated or tagged id of a model the table has: claude-haiku-5-5-20261001 or claude-haiku-5-5[1m].
    return next((k for k in TABLE if k != 'aliases' and not k.startswith('_') and re.match(re.escape(k) + r'(?![\w.])', n)), None)


def price(parts, *names):
    """(usd or None, {kind: tokens} with no price, the priced model id). Base rates: per-request sizes aren't
    kept, so a long-context rate (long_context_over_tokens) is not applied; the report says so."""
    m = find(*names)
    usd, unpriced = 0.0, {}
    for k in KINDS:
        t = (parts or {}).get(k) or 0
        if not t:
            continue
        rate = TABLE[m].get(k) if m else None
        if rate is None:
            unpriced[k] = t
        else:
            usd += t * rate / 1e6
    priced_any = m is not None and any((parts or {}).get(k) and TABLE[m].get(k) is not None for k in KINDS)
    return (round(usd, 4) if priced_any else None), unpriced, m
