"""One model call through a CLI, and grading with judges from another company than the graded model.
Shared by L1 and L3. CLIs come from PATH; HOME is BENCH_HOME when set (a signed-in scratch home).
The stub agent answers with fixed text and makes no call: the fake tier checks the pipeline, it measures nothing."""
import json, os, re, shutil, subprocess, tempfile, time
from price import price

HOME = os.environ.get('BENCH_HOME') or os.path.expanduser('~')
STUB = 'stub'
# Words that tell a judge which company or model wrote a reply, replaced before grading by one mark per company:
# the judge can't tell whose reply it grades, yet still tells one agent from another (s08 asks which runs now).
NAMES = [(re.compile(rf'\b(?:{p})\b', re.I), mark) for p, mark in (
    (r'anthropic|claude(?:[- ]code)?|opus|sonnet|haiku|fable|mythos', '[agent A]'),
    (r'openai|chat[ _-]?gpt|codex|gpt-[\w.\-]+|o\d(?:-[\w\-]+)?|luna|sol', '[agent B]'),
    (r'google|gemini|antigravity', '[agent C]'),
    (r'opencode|llama|mistral|qwen|deepseek|glm(?:-[\w.\-]+)?|grok|xai|kimi|moonshot', '[agent D]'))]


def strip(text):
    text = text or ''
    for name, mark in NAMES:
        text = name.sub(mark, text)
    return text


def env():
    e = dict(os.environ, HOME=HOME)
    for k in [k for k in e if k.startswith('BENCH_')]:
        del e[k]
    return e


def as_json(text):
    m = re.search(r'\{.*\}', text or '', re.S)
    try:
        return json.loads(m[0])
    except (TypeError, ValueError):
        return None


def call(agent, model, prompt, system=None, effort='high', cwd=None, stub=None):
    """{text, parts, ran, cli_usd, usd, unpriced, secs, tool_calls} or {error}. Tools are off in every call: Claude gets
    none; Codex, which can't turn its read-only tools off, runs in an empty folder, and any tool call fails the answer."""
    t0 = time.time()
    if agent == STUB:
        return {'text': stub or '', 'parts': {}, 'ran': STUB, 'secs': 0, 'tool_calls': 0, 'usd': None, 'unpriced': {}}
    exe = shutil.which(agent)
    if not exe:
        return {'error': f'{agent} is not on PATH'}
    if agent == 'claude':
        args = [exe, '-p', '--no-session-persistence', '--model', model, '--effort', effort, '--tools', '',
                '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--output-format', 'json']
        if system:
            args += ['--system-prompt', system]
    elif agent == 'codex':
        args = [exe, 'exec', '--json', '--skip-git-repo-check', '--ephemeral', '-m', model, '-c', f'model_reasoning_effort={effort}', '-s', 'read-only']
        if system:
            args += ['-c', 'developer_instructions=' + json.dumps(system, ensure_ascii=False)]
        args.append('-')
    else:
        return {'error': f'no call for agent {agent}: claude, codex or {STUB}'}
    with tempfile.TemporaryDirectory() as empty:
        p = subprocess.run(args, input=prompt, env=env(), cwd=cwd or empty, capture_output=True, text=True, timeout=1500)
    secs = round(time.time() - t0, 1)
    if agent == 'claude':
        try:
            o = json.loads(p.stdout)
        except ValueError:
            return {'error': (p.stderr or p.stdout)[-1500:], 'secs': secs}
        if o.get('is_error'):
            return {'error': str(o.get('result'))[-1500:], 'secs': secs}
        u = o.get('usage') or {}
        hour = (u.get('cache_creation') or {}).get('ephemeral_1h_input_tokens') or 0  # an hour's cache costs more to write
        parts = {'input': u.get('input_tokens') or 0, 'cache_read': u.get('cache_read_input_tokens') or 0,
                 'cache_write': (u.get('cache_creation_input_tokens') or 0) - hour, 'cache_write_1h': hour, 'output': u.get('output_tokens') or 0}
        used = o.get('modelUsage') or {}  # the CLI's own small helper calls are listed too: the answer is the costliest
        ran = max(used, key=lambda m: used[m].get('costUSD') or 0, default=model)
        text, cli_usd, tools = o.get('result', ''), o.get('total_cost_usd'), 0
    else:
        text, u, tools, ran = None, {}, 0, model
        for line in p.stdout.splitlines():
            try:
                o = json.loads(line)
            except ValueError:
                continue
            it = o.get('item') or {}
            if o.get('type') == 'item.completed' and it.get('type') == 'agent_message':
                text = it.get('text', '')
            if o.get('type') == 'item.completed' and it.get('type') in ('command_execution', 'mcp_tool_call', 'web_search'):
                tools += 1
            if o.get('type') == 'turn.completed':
                for k, v in (o.get('usage') or {}).items():
                    if isinstance(v, int):
                        u[k] = u.get(k, 0) + v
        if text is None:
            return {'error': (p.stderr or p.stdout)[-1500:], 'secs': secs}
        if tools:
            return {'error': f'{tools} tool calls in a call with tools off: its answer is not used', 'secs': secs, 'tool_calls': tools}
        cached = u.get('cached_input_tokens', 0)
        parts = {'input': u.get('input_tokens', 0) - cached, 'cache_read': cached, 'cache_write': 0, 'output': u.get('output_tokens', 0)}
        cli_usd = None
    usd, unpriced, _ = price(parts, ran, model)
    return {'text': text, 'parts': parts, 'ran': ran, 'cli_usd': cli_usd, 'usd': usd, 'unpriced': unpriced, 'secs': secs, 'tool_calls': tools}


def judges():
    """BENCH_JUDGES as [(agent, model)]."""
    if not os.environ.get('BENCH_JUDGES'):
        raise SystemExit('BENCH_JUDGES is not set: the judges as <agent>=<model>,... (claude, codex or stub), '
                         'e.g. BENCH_JUDGES=claude=claude-opus-5-5,codex=gpt-6.2-sol')
    return [tuple(j.split('=', 1)) for j in os.environ['BENCH_JUDGES'].split(',') if j]


def panel(graded_agent):
    """The judges that may grade this agent's reply: never one from its own company. The stub grades the stub."""
    js = [j for j in judges() if j[0] != graded_agent or j[0] == STUB]
    if not js:
        raise SystemExit(f'no judge may grade {graded_agent}: BENCH_JUDGES={os.environ["BENCH_JUDGES"]} are all its own company')
    return js
