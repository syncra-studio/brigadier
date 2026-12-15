#!/usr/bin/env bash
# L1 replay. Env from bench.sh, which built bench_l1 from this commit. See l1.py.
set -euo pipefail
python3 "$(dirname "$0")/l1.py"
