#!/usr/bin/env bash
# bench/bench.sh <fake|smoke|full> [layers...]: one run of the bench at this checkout's commit, every layer
# into one folder, bench/runs/<date>-<commit>/, then report.txt written from its JSON alone. See BENCHMARKS.md.
set -euo pipefail
BENCH=$(cd "$(dirname "$0")" && pwd)
SRC=$(git -C "$BENCH" rev-parse --show-toplevel)
TIER=${1:?usage: bench/bench.sh <fake|smoke|full> [l1 l2 session l3]}
shift
case $TIER in fake | smoke | full) ;; *) echo "unknown tier: $TIER (fake, smoke or full)" >&2; exit 2 ;; esac
LAYERS=${*:-l1 l2 session l3}
for l in $LAYERS; do [[ -x $BENCH/$l/run.sh ]] || { echo "unknown layer: $l" >&2; exit 2; }; done

# Every setting the bench reads. Any other BENCH_ name, or a setting the drills read that would be overridden,
# stops the run: a typo never runs the wrong thing quietly.
KNOWN=" BENCH_SEEDS BENCH_MODELS BENCH_AT BENCH_FILES BENCH_LINES BENCH_JUDGES BENCH_RUNS BENCH_CAP BENCH_HOME BENCH_KEYCHAIN BENCH_OPT_IN BENCH_SCRATCH BENCH_DRILLS BENCH_LONGHAUL_TURNS BENCH_LONGHAUL_AT BENCH_SWITCH BENCH_LONGHAUL_TOKENS BENCH_LONGHAUL_MINUTES BENCH_LONGHAUL_ARMS BENCH_APPS BENCH_EFFORT "
bad=()
for k in $(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p'); do
  case $k in
  BENCH_*) [[ $KNOWN == *" $k "* ]] || bad+=("$k") ;;
  MODELS | AT | FILES | LINES | OUT | TURNS | SWITCH | APPS | CONTINUITY_* | SKELETON_* | STATE_*) bad+=("$k (set by the bench; use the BENCH_ setting)") ;;
  # Knobs the drills and scenarios read that would change or skip work without run.json saying so.
  N | EFFORT | CU_DIR | OLD_BIN | OLD_APP | BASE | AGENT_PATHS | SAMPLES | PLATFORMS | PLATFORM | MARKER | GROW | WORKERS | WORKER | \
    TOKENS | SPEED_* | SIZES | SEED | SCALE_GB | KEEP_SCALE | REUSE_ROUNDS | REBIRTH_AT | REAL | QUOTE | PARTS | PAR | MINUTES | \
    LOOK | KILLS | IOS_APP | FOLDER | FILL | ELECTRON | DRILL_ROOT | CYCLE | CASES | BUILDS | APP | AGENTS | BIN | CARGO_MANIFEST | \
    BRIGADIER_LEGACY_NOTE | BRIGADIER_REBIRTH_AT | BRIGADIER_COMPACTIONS | BRIGADIER_IDLE_RENEW_MS | BRIGADIER_NO_TODO | \
    BRIGADIER_DUMP_RENEWAL | BRIGADIER_CRASH_AT | BRIGADIER_LULL_AT | BRIGADIER_LIMIT_WAITS_MS | BRIGADIER_FAKE_ACCOUNTS)
    bad+=("$k (a drill setting the bench doesn't record)") ;;
  esac
done
[[ ${#bad[@]} -eq 0 ]] || { echo "unknown setting: ${bad[*]}. Known:$KNOWN" >&2; exit 2; }
# The CLIs' own homes come from BENCH_HOME alone: a config folder set elsewhere would sign them in as someone else.
unset CLAUDE_CONFIG_DIR CODEX_HOME GEMINI_HOME
# Nothing from the caller moves a CLI's own compaction: each arm sets only what it says.
unset CLAUDE_AUTOCOMPACT_PCT_OVERRIDE DISABLE_AUTO_COMPACT AGY_CLI_AUTO_COMPACT_OVERRIDE

# Defaults per tier. The fake tier makes no model calls.
if [[ $TIER == fake ]]; then
  : "${BENCH_MODELS:=fake=fake}" "${BENCH_FILES:=12}" "${BENCH_LINES:=40}" "${BENCH_JUDGES:=stub=stub}" "${BENCH_RUNS:=1}"
  : "${BENCH_LONGHAUL_TURNS:=30}"
else
  : "${BENCH_MODELS:=claude=haiku,codex=gpt-6-luna}" "${BENCH_FILES:=45}" "${BENCH_LINES:=250}"
  : "${BENCH_JUDGES:=claude=claude-opus-5-5,codex=gpt-6.2-sol}"
  [[ $TIER == smoke ]] && : "${BENCH_RUNS:=1}" "${BENCH_SEEDS:=1}"
  : "${BENCH_RUNS:=3}"
fi
# The session layer's drills: longhaul, a day-long chat, runs only when named here.
: "${BENCH_DRILLS:=continuity,state}" "${BENCH_LONGHAUL_TURNS:=180}" "${BENCH_LONGHAUL_AT:=}" "${BENCH_SWITCH:=claude=sonnet,codex=gpt-6.2-sol,fake=fake-large}"
: "${BENCH_LONGHAUL_TOKENS:=400000000}" "${BENCH_LONGHAUL_MINUTES:=300}" "${BENCH_LONGHAUL_ARMS:=plain,skeleton}"
: "${BENCH_EFFORT:=}" "${BENCH_SEEDS:=3}" "${BENCH_AT:=100000}" "${BENCH_CAP:=40}" "${BENCH_OPT_IN:=}" "${BENCH_KEYCHAIN:=0}"
: "${BENCH_SCRATCH:=${TMPDIR:-/tmp}/brigadier-bench}" "${BENCH_APPS:=$HOME/bench/apps}"
[[ $BENCH_SEEDS =~ ^[1-9][0-9]*$ ]] || { echo "BENCH_SEEDS=$BENCH_SEEDS: a whole number from 1" >&2; exit 2; }
[[ $BENCH_RUNS =~ ^[1-9][0-9]*$ ]] || { echo "BENCH_RUNS=$BENCH_RUNS: a whole number from 1" >&2; exit 2; }
[[ $BENCH_EFFORT =~ ^(low|medium|high|xhigh|max)?$ ]] || { echo "BENCH_EFFORT=$BENCH_EFFORT: low, medium, high, xhigh or max" >&2; exit 2; }
[[ $BENCH_AT =~ ^[0-9]+$ ]] || { echo "BENCH_AT=$BENCH_AT: a token count" >&2; exit 2; }
for m in ${BENCH_MODELS//,/ }; do
  [[ $m =~ ^(claude|codex|opencode|antigravity|fake)=.+$ ]] || { echo "BENCH_MODELS entry \"$m\": <claude|codex|opencode|antigravity|fake>=<model>" >&2; exit 2; }
done
for d in ${BENCH_DRILLS//,/ }; do [[ $d =~ ^(continuity|state|longhaul)$ ]] || { echo "BENCH_DRILLS entry \"$d\": continuity, state or longhaul" >&2; exit 2; }; done
for k in BENCH_LONGHAUL_TURNS BENCH_LONGHAUL_TOKENS BENCH_LONGHAUL_MINUTES; do [[ ${!k} =~ ^[1-9][0-9]*$ ]] || { echo "$k=${!k}: a whole number from 1" >&2; exit 2; }; done
[[ $BENCH_LONGHAUL_AT =~ ^[0-9]*$ ]] || { echo "BENCH_LONGHAUL_AT=$BENCH_LONGHAUL_AT: a token count, or empty for Brigadier's own line" >&2; exit 2; }
[[ -n ${BENCH_LONGHAUL_ARMS//,/} ]] || { echo "BENCH_LONGHAUL_ARMS is empty: plain, capped, skeleton, orca and/or t3" >&2; exit 2; }
for a in ${BENCH_LONGHAUL_ARMS//,/ }; do [[ $a =~ ^(plain|capped|skeleton|orca|t3)$ ]] || { echo "BENCH_LONGHAUL_ARMS entry \"$a\": plain, capped, skeleton, orca or t3" >&2; exit 2; }; done
if [[ $TIER != fake && ,$BENCH_DRILLS, == *,longhaul,* ]]; then
  for a in orca/opt/Orca/resources/bin/orca-ide t3/t3-linux-x64/t3; do
    [[ ,$BENCH_LONGHAUL_ARMS, != *,${a%%/*},* || -x $BENCH_APPS/$a ]] || { echo "BENCH_APPS=$BENCH_APPS has no $a: see BENCHMARKS.md" >&2; exit 2; }
  done
fi
for m in ${BENCH_SWITCH//,/ }; do [[ $m =~ ^(claude|codex|opencode|antigravity|fake)=.+$ ]] || { echo "BENCH_SWITCH entry \"$m\": <agent>=<model>" >&2; exit 2; }; done
for o in ${BENCH_OPT_IN//,/ }; do [[ $o == sim || $o == desktop ]] || { echo "BENCH_OPT_IN entry \"$o\": sim or desktop" >&2; exit 2; }; done

for t in git cargo node npm python3; do command -v $t >/dev/null || { echo "$t is not on PATH: see BENCHMARKS.md" >&2; exit 2; }; done
node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' || { echo "node $(node -v): the bench needs Node 22 or later" >&2; exit 2; }
python3 -c 'import sys; sys.exit(sys.version_info < (3, 9))' || { echo "$(python3 -V): the bench needs Python 3.9 or later" >&2; exit 2; }
# Real CLIs run signed in from a home of their own: one inside your home would be swapped by the drills for an
# empty one, signed out.
if [[ $TIER != fake ]]; then
  [[ -n ${BENCH_HOME:-} && -d ${BENCH_HOME:-} ]] || { echo "BENCH_HOME: set it to a folder outside your home where the CLIs are signed in: see BENCHMARKS.md" >&2; exit 2; }
  BENCH_HOME=$(cd "$BENCH_HOME" && pwd -P)
  OWNER=$(cd ~ && pwd -P)
  [[ $BENCH_HOME != "$OWNER" && $BENCH_HOME != "$OWNER"/* ]] || { echo "BENCH_HOME=$BENCH_HOME is inside your home: use a folder outside it" >&2; exit 2; }
fi

# A run is one commit: the tree must be clean, and everything is built and run from that commit's own files.
if [[ -n $(git -C "$SRC" status --porcelain --untracked-files=no) ]]; then
  echo "the tree has uncommitted changes: commit them, so the run measures one commit" >&2
  exit 2
fi
SHA=$(git -C "$SRC" rev-parse HEAD)
RUN_DIR=$BENCH/runs/$(date +%Y%m%d-%H%M%S)-${SHA:0:9}-$TIER
mkdir -p "$RUN_DIR" "$BENCH_SCRATCH"
TREE=$BENCH_SCRATCH/src-${SHA:0:12}
if [[ ! -f $TREE/.done ]]; then
  rm -rf "$TREE" && mkdir -p "$TREE"
  git -C "$SRC" archive "$SHA" | tar -x -C "$TREE"
  touch "$TREE/.done"
fi
echo "== build ${SHA:0:9}"
mkdir -p "$TREE/crates/cli/examples" && cp "$TREE/bench/l1/bench_l1.rs" "$TREE/crates/cli/examples/"
(cd "$TREE" && CARGO_TARGET_DIR=$BENCH_SCRATCH/target cargo build -q -p brigadier -p brigadier-host -p brigadier-fake -p brigadier-procs -p brigadierd &&
  CARGO_TARGET_DIR=$BENCH_SCRATCH/target cargo build -q -p brigadier --example bench_l1)
BIN=$BENCH_SCRATCH/target/debug

export BENCH SRC TREE BIN TIER RUN_DIR SHA BENCH_SEEDS BENCH_MODELS BENCH_AT BENCH_FILES BENCH_LINES BENCH_JUDGES BENCH_RUNS
export BENCH_CAP BENCH_HOME="${BENCH_HOME:-}" BENCH_KEYCHAIN BENCH_OPT_IN BENCH_SCRATCH
export BENCH_DRILLS BENCH_LONGHAUL_TURNS BENCH_LONGHAUL_AT BENCH_SWITCH BENCH_LONGHAUL_TOKENS BENCH_LONGHAUL_MINUTES BENCH_LONGHAUL_ARMS BENCH_APPS BENCH_EFFORT
# The bench's own scripts run from the commit too, not from this checkout.
python3 "$TREE/bench/runinfo.py" "$LAYERS" > "$RUN_DIR/run.json"

# Heat rule: wait while the 1-minute load is over the number of cores, so a busy machine doesn't skew times.
heat() { python3 -c 'import os,time
while os.getloadavg()[0] > (os.cpu_count() or 1): time.sleep(30)'; }
failed=0
for l in $LAYERS; do
  heat
  t=$SECONDS
  mkdir -p "$RUN_DIR/$l"
  echo "== $l"
  set +e
  "$TREE/bench/$l/run.sh" 2>&1 | tee "$RUN_DIR/$l/run.log"
  code=${PIPESTATUS[0]}
  set -e
  echo "{\"layer\": \"$l\", \"exit\": $code, \"seconds\": $((SECONDS - t))}" > "$RUN_DIR/$l/exit.json"
  [[ $code == 0 ]] || failed=1
done
python3 "$TREE/bench/report.py" "$RUN_DIR"
echo "report: $RUN_DIR/report.txt"
exit $failed
