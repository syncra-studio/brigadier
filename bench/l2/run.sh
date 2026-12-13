#!/usr/bin/env bash
# L2: drills/drill.mjs's l2, summary, handoff and asks drills on mock agents (brigadier-fake): no model is called.
# They test the daemon's plumbing, not any model. Env from bench.sh: TREE BIN RUN_DIR BENCH_SCRATCH.
# Writes $RUN_DIR/l2/raw/<drill>.jsonl and .err, and metrics.json.
set -uo pipefail
OUT=$RUN_DIR/l2 RAW=$RUN_DIR/l2/raw SCR=$BENCH_SCRATCH/l2
rm -rf "$SCR" && mkdir -p "$RAW" "$SCR/bin"
# A copy of the binaries of its own: a drill counts leftover processes by its BIN, which nothing else may share.
for f in "$BIN"/brigadier*; do [[ -f $f && -x $f ]] && cp "$f" "$SCR/bin/"; done
failed=0
for d in l2 summary handoff asks; do
  t=$SECONDS
  DRILL_ROOT=$SCR/drill BIN=$SCR/bin node "$TREE/drills/drill.mjs" "$d" > "$RAW/$d.jsonl" 2> "$RAW/$d.err"
  c=$?
  echo "L2 (mock agents) $d: exit $c in $((SECONDS - t)) s"
  ((c == 0)) || failed=1
done
python3 "$(dirname "$0")/metrics.py" "$RAW" > "$OUT/metrics.json"
# A drill that failed fails the layer, after its metrics are written.
exit $failed
