#!/usr/bin/env bash
# Session layer: drills/drill.mjs's continuity and state drills, every arm, every model, every seed, in this one
# invocation at this one commit, so each comparison has its baseline saved beside it.
#   continuity: compact (the plain CLI and its own compaction: the baseline), skeleton (Brigadier today),
#   legacy (Brigadier's old summary note)
#   state: skeleton (Brigadier today), legacy (the old summary note); workers are scripted mock agents, the lead is the
#   model under test
# The model and the ceiling each run uses are the ones run.json names: MODELS=<agent>=<model> and AT, read by the
# drill, which refuses any other spelling. Env from bench.sh. Writes raw/<cell>.jsonl, the transcripts and raw
# answers under raw/<cell>/, and metrics.json.
set -uo pipefail
OUT=$RUN_DIR/session RAW=$RUN_DIR/session/raw SCR=$BENCH_SCRATCH/session
rm -rf "$SCR" && mkdir -p "$RAW" "$SCR"
# Mock-agent runs are light: run them side by side. Real CLIs run one at a time, so rate limits don't skew them.
JOBS=1
[[ $TIER == fake ]] && JOBS=$(python3 -c 'import os; print(max(1, (os.cpu_count() or 2) // 2))')

cell() { # <kind> <arm> <agent> <model> <seed>
  local name=$1-$2-$3-$5 bin=$SCR/$1-$2-$3-$5/bin
  mkdir -p "$bin"
  # Binaries of its own, as hard links where it can: a drill counts leftover processes by its BIN.
  for f in brigadier brigadier-host brigadier-fake brigadier-procs brigadierd; do ln "$BIN/$f" "$bin/$f" 2>/dev/null || cp "$BIN/$f" "$bin/$f"; done
  if [[ $1-$2 == continuity-compact && $3 == fake ]]; then
    echo "{\"drill\": \"continuity\", \"arm\": \"compact\", \"seed\": $5, \"backend\": \"fake\", \"result\": \"not run\", \"why\": \"the plain CLI's own compaction needs a real CLI\"}" > "$RAW/$name.jsonl"
    return
  fi
  local t=$SECONDS
  env ${BENCH_HOME:+HOME="$BENCH_HOME"} MODELS="$3=$4" AT="$BENCH_AT" FILES="$BENCH_FILES" LINES="$BENCH_LINES" OUT="$RAW/$name" \
    DRILL_ROOT="$SCR/$name/root" BIN="$bin" node "$TREE/drills/drill.mjs" "$1" "$2" "$5" "$3" > "$RAW/$name.jsonl" 2> "$RAW/$name.err"
  local c=$?
  echo "$name: exit $c in $((SECONDS - t)) s"
  ((c == 0)) || touch "$SCR/failed"
}

for m in ${BENCH_MODELS//,/ }; do
  agent=${m%%=*} model=${m#*=}
  for seed in $(seq 1 "$BENCH_SEEDS"); do
    for arm in compact skeleton legacy; do
      while (($(jobs -rp | wc -l) >= JOBS)); do sleep 2; done
      cell continuity $arm "$agent" "$model" "$seed" &
    done
    for arm in legacy skeleton; do
      while (($(jobs -rp | wc -l) >= JOBS)); do sleep 2; done
      cell state $arm "$agent" "$model" "$seed" &
    done
  done
done
wait
python3 "$(dirname "$0")/metrics.py" "$RAW" > "$OUT/metrics.json"
# A cell that failed fails the layer, after its metrics are written.
[[ ! -e $SCR/failed ]]
