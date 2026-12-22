#!/usr/bin/env python3
"""measure.py <raw sample dir>...: per sample, from its own copied logs: cost, Codex tokens, commands by
role and bucket (classify.py), starts against routing, start times, owner messages lost/doubled and
delivery after the boundary, daemon retry loops. Tokens by model and kind, list-price USD from price.json
(unpriced tokens kept apart), and the Claude CLI's own cost figure beside it. Out: measure.json."""
import json, os, re, struct, sys, collections
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE); sys.path.insert(0, os.path.dirname(HERE))
from classify import bucket, unwrap
from price import price, KINDS

MODEL = dict(x.split('=', 1) for x in os.environ.get('BENCH_MODELS', '').split(',') if '=' in x)
COMPANY = {'claude': 'anthropic', 'codex': 'openai'}


def frames(p):
    b = open(p, 'rb').read(); at = 0
    while at + 17 <= len(b):
        m = b[at:at + 4]
        if m not in (b'BRG2', b'BRG1'): break
        n, ts = struct.unpack('<IQ', b[at + 4:at + 16]); k = b[at + 16]; h = 21 if m == b'BRG2' else 17
        yield ts, k, b[at + h:at + h + n]; at += h + n


def lines(d):
    for line in d.split(b'\n'):
        try: yield json.loads(line)
        except Exception: pass


def add(parts, model, **kinds):
    p = parts.setdefault(model or 'unknown', dict.fromkeys(KINDS, 0))
    for k, v in kinds.items(): p[k] += v or 0


def session(dirp, backend, model):
    """One session's log: cost, tokens, commands with who ran them, spawns, intents, turn ends, step ends."""
    r = dict(cli_usd=0.0, parts={}, cmds=[], spawns=[], intents=[], delivered=[], ends=[], steps=[], first_out=None, notes=[], models=set())
    p = os.path.join(dirp, 'log')
    if not os.path.exists(p): return r
    seg = 0.0; main_thread = None; msgs = {}
    for ts, k, d in frames(p):
        if k == 12:
            r['cli_usd'] += seg; seg = 0.0
            try: r['spawns'].append(dict(ts=ts, argv=json.loads(d).get('argv', [])))
            except Exception: r['spawns'].append(dict(ts=ts, argv=[]))
            continue
        if k == 10:
            try:
                j = json.loads(d); txt = j.get('text') or ''
                r['intents'].append(dict(ts=ts, cid=j.get('cid'), origin=j.get('origin'), steer=j.get('steer'), chars=len(txt), text=txt[:200], review=txt[:20000] if re.search(r'\breview', txt, re.I) else None))
            except Exception: pass
            continue
        if k == 11:
            try: j = json.loads(d); r['delivered'].append(dict(ts=ts, cid=j.get('cid'), raw=str(j)[:200]))
            except Exception: r['delivered'].append(dict(ts=ts, raw=d[:200].decode('utf8', 'replace')))
            continue
        if k == 15:
            try: r['notes'].append(dict(ts=ts, **json.loads(d)))
            except Exception: pass
            continue
        if k != 1: continue
        if r['first_out'] is None: r['first_out'] = ts
        for j in lines(d):
            t = j.get('type')
            if t == 'result':
                seg = max(seg, j.get('total_cost_usd') or 0)
                u = j.get('usage') or {}
                r['ends'].append(ts)
            if t == 'system' and j.get('subtype') == 'init' and j.get('model'): r['models'].add(j['model'])
            if t == 'assistant':
                # One message can come in several events with the same usage: kept once, by message id.
                msg = j.get('message') or {}
                if msg.get('usage'): msgs[msg.get('id') or id(msg)] = (msg.get('model') or model, msg['usage'])
                for c in (j.get('message') or {}).get('content') or []:
                    if isinstance(c, dict) and c.get('type') == 'tool_use' and c.get('name') == 'Bash':
                        r['cmds'].append(dict(ts=ts, sub=bool(j.get('parent_tool_use_id')), cmd=c['input'].get('command', '')))
            if t == 'user':
                for c in (j.get('message') or {}).get('content') or []:
                    if isinstance(c, dict) and c.get('type') == 'tool_result': r['steps'].append(ts)
            meth = j.get('method') or ''
            par = j.get('params') or {}
            if meth == 'thread/started' and main_thread is None: main_thread = (par.get('thread') or {}).get('id')
            # Codex names the model it runs as each start opens its thread: that start's model, not the session's last.
            if meth == 'thread/started' and (par.get('thread') or {}).get('model') and r['spawns']:
                r['spawns'][-1].setdefault('model', par['thread']['model']); r['models'].add(par['thread']['model'])
            if meth == 'thread/tokenUsage/updated':
                last = (par.get('tokenUsage') or {}).get('last') or {}
                # Codex's input count includes the cached part.
                cached = last.get('cachedInputTokens') or 0
                add(r['parts'], (r['spawns'][-1].get('model') if r['spawns'] else None) or model, input=(last.get('inputTokens') or 0) - cached, cache_read=cached, output=last.get('outputTokens'))
            if meth == 'turn/completed': r['ends'].append(ts)
            if meth == 'item/completed' and (par.get('item') or {}).get('type') in ('commandExecution', 'fileChange', 'mcpToolCall', 'webSearch'): r['steps'].append(ts)
            if meth == 'item/started' and (par.get('item') or {}).get('type') == 'commandExecution':
                sub = bool(main_thread and par.get('threadId') and par.get('threadId') != main_thread)
                r['cmds'].append(dict(ts=ts, sub=sub, cmd=par['item'].get('command', '')))
    r['cli_usd'] += seg
    for m, u in msgs.values():
        add(r['parts'], m, input=u.get('input_tokens'), cache_read=u.get('cache_read_input_tokens'), cache_write=(u.get('cache_creation_input_tokens') or 0) - ((u.get('cache_creation') or {}).get('ephemeral_1h_input_tokens') or 0),
            cache_write_1h=(u.get('cache_creation') or {}).get('ephemeral_1h_input_tokens'), output=u.get('output_tokens'))
    r['models'] = sorted(r['models'])
    return r


def loops(path):
    """Identical failing daemon actions repeated more than 10 times in one minute (retry loops)."""
    if not os.path.exists(path): return []
    per = collections.Counter()
    for line in open(path, errors='replace'):
        if not re.search(r'error|fail|refus|archived|couldn|cannot|can\'t|denied|retry', line, re.I): continue
        m = re.search(r'(\d{4}-\d\d-\d\dT\d\d:\d\d|\d{13})', line)
        minute = (m.group(1)[:16] if m and '-' in m.group(1) else str(int(m.group(1)) // 60000)) if m else '?'
        key = re.sub(r'\d+', '#', re.sub(r'^\S*\d\d:\d\d\S*\s*', '', line.strip()))[:200]
        per[(minute, key)] += 1
    return [dict(minute=k[0], action=k[1], n=v) for k, v in per.items() if v > 10]


def tool_loops(threads):
    """An agent's identical failing command run more than 10 times in one minute, per session (retry loops)."""
    per = collections.Counter()
    for sid, th in threads.items():
        for i in (th or {}).get('items') or []:
            if i.get('kind') != 'tool' or str(i.get('exitCode')) in ('0', 'None'): continue
            per[(sid, (i.get('startedAt') or 0) // 60000, (i.get('command') or i.get('name') or '')[:200])] += 1
    return [dict(session=k[0], minute=k[1], action=k[2], n=v) for k, v in per.items() if v > 10]


def expected(routing, job, author=None):
    """What routing picks for a job: its first entry (all accounts here have room); a review's first
    entry of another agent and company than its author's (baseline rule)."""
    j = next((x for x in routing['jobs'] if x['name'].lower() == (job or '').lower()), None)
    if not j: return None
    for e in j['entries']:
        if author and (e['agent'] == author or COMPANY.get(e['agent']) == COMPANY.get(author)): continue
        return e
    return None


def flag(argv, f):
    return argv[argv.index(f) + 1] if f in argv and argv.index(f) + 1 < len(argv) else None


def measure(raw):
    s = json.load(open(os.path.join(raw, 'sample.json')))
    threads = json.load(open(os.path.join(raw, 'threads.json')))
    sd = os.path.join(raw, 'sessions')
    recs = {}
    for sid in (os.listdir(sd) if os.path.isdir(sd) else []):
        wd = os.path.join(sd, sid, 'workers')
        if os.path.isdir(wd):
            for f in os.listdir(wd):
                if f.endswith('.json'):
                    try: recs[f[:-5]] = dict(json.load(open(os.path.join(wd, f))), parent=sid)
                    except Exception: pass
    out = dict(sample=s['name'], scenario=s['scenario'], agent=s['agent'], sessions={}, starts=[], buckets=collections.Counter())
    lead = s['lead']
    for sid in sorted(os.listdir(sd) if os.path.isdir(sd) else []):
        try: meta = json.load(open(os.path.join(sd, sid, 'session.json')))
        except Exception: meta = {}
        rec = recs.get(sid)
        role = 'lead' if sid == lead else 'other'
        if rec:
            title = (rec.get('title') or '').lower()
            role = 'reviewer' if (rec.get('asked') or {}).get('job') == 'Review' or (rec.get('review') or {}).get('of') or 'review' in title else 'worker'
        r = session(os.path.join(sd, sid), meta.get('backend'), meta.get('model'))
        for c in r['cmds']:
            b = bucket(c['cmd'])
            who = 'subagent' if c['sub'] else role
            out['buckets'][f'{who}|{b}'] += 1
        # Each start of this session against routing.
        for i, sp in enumerate(r['spawns']):
            argv = sp['argv']
            # The CLI actually started (`brigadier helper <agent>` or the agent's own binary), not the session's first backend.
            ran = argv[2] if argv[1:2] == ['helper'] and len(argv) > 2 else os.path.basename(argv[0]) if argv else None
            actual = dict(agent=ran if ran in ('claude', 'codex', 'opencode') else meta.get('backend'), model=flag(argv, '--model') or sp.get('model') or meta.get('model'), effort=flag(argv, '--effort') or meta.get('effort'))
            kind = 'lead' if role == 'lead' else role
            if i: kind += ' restart'
            sw = next((m for m in s.get('marks', []) if m['what'] == 'switch'), None)
            # The old agent's summary just before the new one starts is the switch's own handover, not a start on the new agent.
            handover = any(x['origin'] == 'summary' and 0 <= sp['ts'] - x['ts'] < 5000 for x in r['intents'])
            if role == 'lead' and sw and sp['ts'] >= sw['at'] and not handover:
                a = sw['agent']; exp = dict(agent=a, model=MODEL.get(a), effort='high'); why = f'switched by the owner to {a}: the lead job (Plan & orchestrate) on {a}'
            elif role == 'lead':
                # A lead starts on the run's model for its agent (BENCH_MODELS); OpenCode with no effort (live.mjs).
                exp = dict(agent=s['agent'], model=MODEL.get(s['agent']), effort='high' if s['agent'] != 'opencode' else None); why = 'asked by the owner (start --model)'
            elif rec:
                asked = rec.get('asked') or {}
                if asked.get('model'):
                    exp = dict(agent=asked.get('agent') or actual['agent'], model=asked['model'], effort=asked.get('effort') or actual['effort']); why = 'model named by the lead'
                else:
                    author = recs.get((rec.get('review') or {}).get('of') or '', {}).get('backend') if role == 'reviewer' else None
                    if role == 'reviewer' and not author: author = recs.get(rec.get('parent'), {}).get('backend') or s['agent']
                    exp = expected(s['routing'], asked.get('job') or 'Write code', author if role == 'reviewer' else None); why = f"job {asked.get('job')}"
                    # Routing's own fallback when the first entry's account had no room (usage limit): the next entry that ran.
                    note = ((rec.get('pick') or {}).get('note') or '')
                    if exp and 'no account with room' in note:
                        j = next((x for x in s['routing']['jobs'] if x['name'].lower() == (asked.get('job') or '').lower()), {'entries': []})
                        alt = next((e for e in j['entries'] if e['agent'] == actual['agent'] and e['model'] == actual['model']), None)
                        if alt: exp, why = alt, why + ' (fallback: ' + note + ')'
                    if exp and asked.get('effort'): exp = dict(exp, effort=asked['effort'])
            else:
                exp, why = None, 'not a worker record'
            ok = None
            if exp:
                # Routing names agent, model and account; effort (the review's is set by the change's size) is noted, not graded.
                ok = exp['agent'] == actual['agent'] and exp['model'] == actual['model']
            out['starts'].append(dict(sid=sid, kind=kind, actual=actual, expected=exp, why=why, ok=ok, pick=(rec or {}).get('pick')))
        start_s = (r['first_out'] - r['intents'][0]['ts']) / 1000 if r['first_out'] and r['intents'] else None
        wstart = (r['first_out'] - rec['at']) / 1000 if rec and r['first_out'] and rec.get('at') else None
        out['sessions'][sid] = dict(role=role, backend=meta.get('backend'), model=meta.get('model'), cli_usd=round(r['cli_usd'], 4), parts=r['parts'], spawn_ts=[x['ts'] for x in r['spawns']], start_s=start_s, worker_start_s=wstart, cmds=len(r['cmds']), models=sorted(r['models']), spawns=len(r['spawns']))
        if sid == lead: L = r
        out['sessions'][sid]['_r'] = r
    if lead not in out['sessions']: L = dict(intents=[])
    # Each owner message by id, in the session it went to.
    msgs = []
    for m in s['said']:
        to = m.get('to') or lead
        rr = out['sessions'].get(to, {}).get('_r')
        if not rr: continue
        got = [i for i in rr['intents'] if i['cid'] == m['cid']]
        n = len(got)
        # A send Brigadier refused out loud (the owner saw the refusal) isn't lost: counted apart.
        refused = m.get('result') == 'refused'
        d = dict(cid=m['cid'], how=m['how'], sent=m['at'], n=n, lost=n == 0 and not refused, refused=refused, doubled=n > 1)
        if got and m['how'] in ('enter', 'now'):
            t = got[0]['ts']
            if m['how'] == 'enter':  # waits for the turn's end
                b = max([e for e in rr['ends'] if e <= t + 50] + [m['at']])
            else:  # ⌘Enter: the step under way when sent ends
                after = [x for x in rr['steps'] if x >= m['at']]
                b = min(after) if after and min(after) <= t + 50 else m['at']
                b = min(b, t)
            d.update(delivered=t, boundary=b, after_s=round(max(0, t - b) / 1000, 2), waited_s=round((t - m['at']) / 1000, 2))
        msgs.append(d)
    out['messages'] = msgs
    out['retry_loops'] = loops(os.path.join(raw, 'daemon.log')) + tool_loops(threads)
    # Scenario 4 (coordinator): every review notice that reached the lead, its shape and size.
    out['review_notices'] = []
    for i in L['intents'] if lead in out['sessions'] else []:
        t = i.get('review')
        if not t or i.get('origin') in (None, 'owner', 'user'): continue
        st = re.search(r'^(Reviewed by .*|Review incomplete.*|Review: (?!wanted).*)$', t, re.M)
        full = bool(re.search(r'Above are the findings|^#+ ?Findings|^Findings?:', t, re.M))
        if not st and not full: continue
        out['review_notices'].append(dict(origin=i.get('origin'), chars=i['chars'], line=st.group(0)[:300] if st else None, line_chars=len(st.group(0)) if st else 0,
                                          shape='both' if st and full else 'full findings' if full else 'one-line status (inside the worker result)'))
    for v in out['sessions'].values(): v.pop('_r', None)
    # Tokens by model and kind over every session; list-price USD; what has no price, apart.
    tok = {}
    for v in out['sessions'].values():
        for m, p in v['parts'].items(): add(tok, m, **p)
    out['tokens_by_model'] = tok
    out['tokens'] = sum(sum(p.values()) for p in tok.values())
    out['usd'], out['unpriced'] = 0.0, {}
    for m, p in tok.items():
        usd, un, _ = price(p, m)
        out['usd'] += usd or 0
        if un: out['unpriced'][m] = un
    out['usd'] = round(out['usd'], 4)
    out['cli_usd'] = round(sum(v['cli_usd'] for v in out['sessions'].values()), 4)
    out['seconds'] = round((s['ended'] - s['began']) / 1000)
    out['buckets'] = dict(out['buckets'])
    json.dump(out, open(os.path.join(raw, 'measure.json'), 'w'), indent=1)
    return out


if __name__ == '__main__':
    for d in sys.argv[1:]:
        if os.path.exists(os.path.join(d, 'threads.json')):
            m = measure(d)
            print(m['sample'], f"list ${m['usd']}", f"{m['tokens']} tok", f"unpriced {m['unpriced'] or 'none'}", f"{m['seconds']}s", 'starts ok', sum(1 for x in m['starts'] if x['ok']), '/', sum(1 for x in m['starts'] if x['ok'] is not None))
