#!/usr/bin/env bash
# L3: live scenarios on real CLIs, each sample in its own hidden instance. Env from bench.sh.
# smoke: one sample per scenario and CLI; full: three. Scenarios that need a simulator or touch the real Desktop
# run only when named in BENCH_OPT_IN (sim, desktop); otherwise they are written down as skipped.
# The fake tier has no real CLI to drive: the layer is written down as not run.
set -euo pipefail
L3=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$RUN_DIR/l3/raw"
if [[ $TIER == fake ]]; then
  echo '{"layer": "L3", "skipped": "needs real CLIs: run the smoke or full tier"}' > "$RUN_DIR/l3/metrics.json"
  echo "L3 not run on the fake tier: needs real CLIs"
  exit 0
fi
SAMPLES=$([[ $TIER == full ]] && echo 3 || echo 1) PAR=2 node "$L3/live.mjs"
python3 "$L3/measure.py" "$RUN_DIR"/l3/raw/*/
python3 "$L3/grade.py" "$RUN_DIR"/l3/raw/*/
python3 "$L3/metrics.py" "$RUN_DIR"
# Any errored, timed-out or ungraded sample, or none planned, fails the layer, after its metrics are written.
python3 -c 'import json,sys; s=json.load(open(sys.argv[1]))["samples"]; sys.exit(1 if not s["planned"] or s["errored"] or s["timed_out"] or s["ungraded"] else 0)' "$RUN_DIR/l3/metrics.json"
