#!/usr/bin/env python3
"""run.json for one bench run: runinfo.py "<layers>". The commit, every setting, the model ids asked for, the
ceiling, the seeds, each CLI's version, the OS and the machine. Reads the environment bench.sh exports."""
import json, os, platform, shutil, subprocess, sys, time

E = os.environ


def out(*args):
    if not shutil.which(args[0]):
        return None
    try:
        p = subprocess.run(args, capture_output=True, text=True, timeout=30)
        return (p.stdout or p.stderr).strip().splitlines()[0] if (p.stdout or p.stderr).strip() else None
    except (OSError, subprocess.SubprocessError):
        return None


def cpu():
    if platform.system() == 'Darwin':
        return out('sysctl', '-n', 'machdep.cpu.brand_string')
    try:
        return next(l.split(':', 1)[1].strip() for l in open('/proc/cpuinfo') if l.startswith('model name'))
    except (OSError, StopIteration):
        return platform.processor() or None


def ram_gb():
    try:
        return round(os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES') / 2**30, 1)
    except (ValueError, OSError, AttributeError):
        return None


models = dict(m.split('=', 1) for m in E['BENCH_MODELS'].split(','))
info = {
    'commit': E['SHA'], 'tier': E['TIER'], 'layers': sys.argv[1].split(), 'started': time.strftime('%Y-%m-%dT%H:%M:%S%z'),
    'models': models, 'judges': dict(j.split('=', 1) for j in E['BENCH_JUDGES'].split(',')),
    'ceiling_tokens': int(E['BENCH_AT']), 'seeds': list(range(1, int(E['BENCH_SEEDS']) + 1)), 'l1_runs': int(E['BENCH_RUNS']),
    'settings': {k: v for k, v in sorted(E.items()) if k.startswith('BENCH_') and k not in ('BENCH_HOME', 'BENCH_SCRATCH', 'BENCH_APPS')},
    'cli_versions': {'claude': out('claude', '--version'), 'codex': out('codex', '--version'), 'opencode': out('opencode', '--version'), 'agy': out('agy', '--version'),
                     'node': out('node', '--version'), 'python': platform.python_version(), 'cargo': out('cargo', '--version'),
                     'orca': out(f"{E['BENCH_APPS']}/orca/opt/Orca/resources/bin/orca-ide", '--version'), 't3': out(f"{E['BENCH_APPS']}/t3/t3-linux-x64/t3", '--version')},
    'os': {'system': platform.system(), 'release': platform.release(), 'platform': platform.platform()},
    'machine': {'arch': platform.machine(), 'cpu': cpu(), 'cores': os.cpu_count(), 'ram_gb': ram_gb()},
}
json.dump(info, sys.stdout, indent=1)
print()
