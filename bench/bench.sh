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
KNOWN=" BENCH_SEEDS BENCH_MODELS BENCH_AT BENCH_FILES BENCH_LINES BENCH_JUDGES BENCH_RUNS BENCH_CAP BENCH_HOME BENCH_KEYCHAIN BENCH_OPT_IN BENCH_SCRATCH "
bad=()
for k in $(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p'); do
  case $k in
  BENCH_*) [[ $KNOWN == *" $k "* ]] || bad+=("$k") ;;
  MODELS | AT | FILES | LINES | OUT | CONTINUITY_* | SKELETON_* | STATE_*) bad+=("$k (set by the bench; use the BENCH_ setting)") ;;
  esac
done
[[ ${#bad[@]} -eq 0 ]] || { echo "unknown setting: ${bad[*]}. Known:$KNOWN" >&2; exit 2; }

# Defaults per tier. The fake tier makes no model calls.
if [[ $TIER == fake ]]; then
  : "${BENCH_MODELS:=fake=fake}" "${BENCH_FILES:=12}" "${BENCH_LINES:=40}" "${BENCH_JUDGES:=stub=stub}" "${BENCH_RUNS:=1}"
else
  : "${BENCH_MODELS:=claude=haiku,codex=gpt-6-luna}" "${BENCH_FILES:=45}" "${BENCH_LINES:=250}"
  : "${BENCH_JUDGES:=claude=claude-opus-5-5,codex=gpt-6.2-sol}"
  [[ $TIER == smoke ]] && : "${BENCH_RUNS:=1}" "${BENCH_SEEDS:=1}"
  : "${BENCH_RUNS:=3}"
fi
: "${BENCH_SEEDS:=3}" "${BENCH_AT:=100000}" "${BENCH_CAP:=40}" "${BENCH_OPT_IN:=}" "${BENCH_KEYCHAIN:=0}"
: "${BENCH_SCRATCH:=${TMPDIR:-/tmp}/brigadier-bench}"
[[ $BENCH_SEEDS =~ ^[1-9][0-9]*$ ]] || { echo "BENCH_SEEDS=$BENCH_SEEDS: a whole number from 1" >&2; exit 2; }
[[ $BENCH_RUNS =~ ^[1-9][0-9]*$ ]] || { echo "BENCH_RUNS=$BENCH_RUNS: a whole number from 1" >&2; exit 2; }
[[ $BENCH_AT =~ ^[0-9]+$ ]] || { echo "BENCH_AT=$BENCH_AT: a token count" >&2; exit 2; }
for m in ${BENCH_MODELS//,/ }; do
  [[ $m =~ ^(claude|codex|opencode|fake)=.+$ ]] || { echo "BENCH_MODELS entry \"$m\": <claude|codex|opencode|fake>=<model>" >&2; exit 2; }
done
for o in ${BENCH_OPT_IN//,/ }; do [[ $o == sim || $o == desktop ]] || { echo "BENCH_OPT_IN entry \"$o\": sim or desktop" >&2; exit 2; }; done

for t in git cargo node python3; do command -v $t >/dev/null || { echo "$t is not on PATH: see BENCHMARKS.md" >&2; exit 2; }; done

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
