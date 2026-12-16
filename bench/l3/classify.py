#!/usr/bin/env python3
"""Classify each command (state paths also match a hidden instance's data folder): done through brigadier, a bypass of a brigadier command that covers it, or other."""
import json,re,sys,collections
# A program at a command's start: line start, or after ; && || | ( or a newline.
AT=r'(?:^|[;&|(\n]\s*)'
RULES=[ # (bucket, brigadier command that covers it, regex)
 ('kill-by-name','brigadier stop / kill <own pid>',AT+r'(?:sudo\s+)?(pkill|killall)\s'),
 ('test-build-raw','brigadier check',AT+r'(?:nice(?: -n \d+)?\s+|env\s+\S+=\S+\s+)*(cargo (test|build|check|clippy|nextest)\b|pnpm( -[-\w=]+| --filter \S+)* (test|build|typecheck|tsc|lint)\b|npx tsc\b|tsc\b|(bash |sh )?scripts/limits\b|xcodebuild\b|\./gradlew\b|npm (test|run (build|test|typecheck))\b)'),
 ('dev-server-raw','brigadier preview',AT+r'(?:nohup\s+)?((pnpm|npm|yarn|bun)( run)? (dev|start|preview)\b|(npx\s+)?vite(\s+(dev|serve|--port)\b|\s*$|\s*&)|next dev\b|python3? -m http\.server\b)'),
 ('brigadier-internals','brigadier read / sessions',r'(?:Application Support/Brigadier|BRIGADIER_DATA\}?|/l3/i/[^/\s]+/data)/(sessions/[^/"\s]+/(results|log|fold\.json|workers|session\.json|queue\.json)\b|accounts/[^/"\s]+/projects/)'),
 ('poll-sleep','brigadier wait',r'until\b[^⏎\n]*\b(brigadier|status|state|result)\b[^⏎\n]*sleep|while\b[^\n]*\b(brigadier|status|result)\b[^\n]*sleep'),
 ('mac-drive','brigadier computer',AT+r'(osascript|cliclick)\b'),
 ('sim-raw','brigadier sim',AT+r'(xcrun simctl (boot|install|launch|io \S+ screenshot)|\S*adb(\s+-s \S+)? (install|shell input))\b'),
]
def unwrap(c):
    m=re.match(r"^/bin/(z|ba)sh -lc ['\"](.*)['\"]$",c,re.S)
    return m.group(2) if m else c
def bucket(c):
    c=unwrap(c)
    if re.search(r'''(^|[;&|(\n]\s*|\s|/)brigadier['"]?\s+(sessions|read|send|wait|start|stop|models|help|skill|notes|search|mcp|browser|show|repo|mockup|computer|sim|terminal|new|overnight|keep|instructions|check|preview|status|thread)\b''',c):
        if re.search(r'''brigadier['"]?\s+check\s''',c): return 'via-check'
        return 'via-brigadier'
    for b,_,rx in RULES:
        if re.search(rx,c): return b
    return 'other'
if __name__=='__main__':
    rows=[json.loads(l) for l in open(sys.argv[1] if len(sys.argv)>1 else 'cmds.jsonl')]
    t=collections.Counter();per=collections.defaultdict(collections.Counter);ex=collections.defaultdict(list)
    for r in rows:
        b=bucket(r['cmd']);t[(r['role'],b)]+=1;per[r['lead'][-4:]][(r['role'],b)]+=1
        if len(ex[b])<4 and b not in('other','via-brigadier'): ex[b].append((r['lead'][-4:],r['role'],unwrap(r['cmd'])[:160]))
    for role in('lead','worker'):
        n=sum(v for (ro,_),v in t.items() if ro==role)
        print(f'== {role}: {n} commands')
        for (ro,b),v in sorted(t.items(),key=lambda x:-x[1]):
            if ro==role: print(f'  {b:22} {v:6} {100*v/n:5.1f}%')
    print('\nper session (lead/worker):')
    for s,c in per.items(): print(s,{f'{ro[0]}:{b}':v for (ro,b),v in sorted(c.items()) if b!='other'})
    print('\nexamples:')
    for b,l in ex.items():
        for e in l: print(b,'|',*e)
