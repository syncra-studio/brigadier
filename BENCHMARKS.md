# Benchmarks

`bench/` measures Brigadier at one commit. One command builds that commit, runs every layer into one folder and writes `report.txt` from the saved JSON alone. No number in the report is typed by hand. This file holds no results.

## The layers

| Layer | What it measures | What it does not measure |
| --- | --- | --- |
| L1, over-claim replay | Whether a lead model repeats a worker's claim that its result doesn't back. The lead gets Brigadier's real standing text and a worker result rebuilt by the build under test, then answers "where are we?" and "Write the PR body." Judges label each claim true, false, unchecked or cant_tell against the fixture's ground truth. | Live work. Real worker results. Three invented fixtures are a small sample. |
| L2, mock agents | Brigadier's own plumbing on `brigadier-fake`: user messages lost or doubled, delivery time, injected faults (crash, kill, stop, usage limit) and how each ended, deaths with a cause, routing, and the summary, hand-off and asks drills. | Any model. Every L2 line in the report says "L2 (mock agents)". |
| Session | Two drills, every arm in the same run. Continuity: one long chat past a context ceiling, then recall (multiple choice), applying the facts to a task, and its own commit hashes (all 40 characters must match). Arms: `b` (Brigadier today), `compact` (the plain CLI and its own compaction), `skeleton`. State: a lead runs scripted workers, then answers a 20-question JSON quiz scored by code. Arms: `today`, `skeleton`. | Open-ended recall. One scripted chat per drill. On the fake tier the mock agent can't answer, so every score is 0: that tier only checks the pipeline. |
| L3, live scenarios | Real CLIs in hidden Brigadier instances: tasks, renewals, reviews, stops, tools. Measured from the logs: messages, routing on every start, steps through `brigadier`, tokens and cost. Graded by judges: readability, unneeded questions, recall against answer keys. | Anything on the fake tier: L3 needs real CLIs and is marked "not run" there. |

Not in `bench/`: measurements over anyone's real sessions.

### How grading works

- A judge never grades a model from its own company. With `BENCH_JUDGES=claude=…,codex=…`, Claude's replies go to the Codex judge and Codex's to the Claude judge.
- Company and model names are replaced by `[agent]` before a judge sees a reply.
- A judge may answer `cant_tell`. That answer leaves the denominator and is printed on its own line.
- Grader prompts are in `bench/grade/*.txt`, `bench/l1/grader.txt` and `bench/l3/grade-keys.txt`. Every prompt and answer is saved with the run.
- `bench/calibration/agree.py <labels.json>` scores each judge against labels a person gave: agreement and Cohen's kappa, with `cant_tell` counted apart. `bench/calibration/example.json` shows the format. Its four labels are examples. Label your own items before you trust a score.

### Seeds, baselines and cost

- Each session cell runs `BENCH_SEEDS` seeds (3 by default). The report gives mean, min and max, and lists every failed seed.
- Every model is shown side by side: renewals, task accuracy and tokens. The report has no headline figure for one model alone.
- A comparison is printed only when its baseline ran in the same invocation and is saved in the same folder.
- Cost is tokens by kind and list-price USD from `bench/price.json`. A model or token kind with no price is printed as unpriced tokens, never dropped. Long-context rates are not applied.

## Reproduce from a clean machine

You need git, a Rust toolchain (`cargo`), Node 22 or later and Python 3.10 or later, all on `PATH`. macOS or Linux.

```sh
git clone <this repository> brigadier
cd brigadier
bench/bench.sh fake
```

The run folder is `bench/runs/<date>-<commit>-<tier>/`. It holds `run.json` (commit, models, judges, ceiling, seeds, CLI versions, OS and machine), each layer's raw files, `metrics.json` and `run.log`, and `report.txt`. The command exits non-zero when any layer failed. The report still lists every layer.

The run refuses a tree with uncommitted changes. It builds and runs from a `git archive` of that commit, in `BENCH_SCRATCH`.

### Tiers

| Tier | Agents | Judges | Use |
| --- | --- | --- | --- |
| `fake` | `brigadier-fake` and a stub judge | stub | Checks that the whole pipeline runs and reports. Measures nothing. |
| `smoke` | real CLIs, 1 seed, 1 sample, 1 L1 run | real | Proves the wiring for real models. |
| `full` | real CLIs, 3 seeds, 3 samples, 3 L1 runs | real | The measurement. |

Run some layers only: `bench/bench.sh smoke l1 session`.

Real tiers need the `claude` and/or `codex` CLI on `PATH` and signed in. Set `BENCH_HOME` to a home folder where they are signed in, so the bench never runs in your own. L3 links that home's sign-ins into each hidden instance.

### Settings

Every setting is an environment variable. Any other `BENCH_` name stops the run, and so do the drill settings `MODELS`, `AT`, `FILES`, `LINES`, `OUT` and any `CONTINUITY_`, `SKELETON_` or `STATE_` name. The bench sets those itself from the `BENCH_` settings.

| Setting | Default | Meaning |
| --- | --- | --- |
| `BENCH_MODELS` | fake: `fake=fake`; real: `claude=haiku,codex=gpt-6-luna` | `agent=model` pairs under test |
| `BENCH_JUDGES` | fake: `stub=stub`; real: `claude=claude-opus-5-5,codex=gpt-6.2-sol` | `agent=model` judges |
| `BENCH_SEEDS` | 3 (smoke: 1) | seeds per session cell |
| `BENCH_AT` | 100000 | the context ceiling, in tokens |
| `BENCH_FILES`, `BENCH_LINES` | fake: 12, 40; real: 45, 250 | data files the continuity chat reads, and lines in each |
| `BENCH_RUNS` | 3 (smoke and fake: 1) | L1 runs per lead model |
| `BENCH_CAP` | 40 | L1 stops past this many list-price US dollars |
| `BENCH_HOME` | your home | a home folder where the CLIs are signed in |
| `BENCH_OPT_IN` | none | `sim` runs the simulator scenario; `desktop` runs the scenario that drives TextEdit and saves to the real Desktop (macOS) |
| `BENCH_KEYCHAIN` | 0 | 1 links the macOS login keychain into hidden homes, for a Claude sign-in kept there |
| `BENCH_SCRATCH` | `$TMPDIR/brigadier-bench` | build and scratch space |

## Time and cost

- `fake`: about 25 minutes on a 10-core laptop, most of it the first build. No model calls, no cost.
- `smoke` and `full`: not measured on this commit yet. Each report prints its own time per layer and spend at list price. Upper bounds: each continuity chat stops at 20 million tokens or 120 minutes. Per model and seed, a run has 3 continuity chats and 2 state chats. L1 makes 6 lead calls per lead model and run, and 2 judge calls for each. L3 runs 20 scenarios per CLI and sample, each wait for the agent capped at 20 to 30 minutes. Start with `smoke` to see the cost of one cell.

## Known limits

- L1 has three invented fixtures. They show the shape of an over-claim, not its rate in real work.
- Judges are models. Check them with your own calibration labels.
- The readability grader holds replies to this project's own writing rules.
- `price.json` holds list prices with the date they were checked. Prices change. A model missing from it has its tokens printed as unpriced. Its `gpt-6-luna` input and long-context rates are unconfirmed (seen only on third-party trackers), so they are left out: that model's input tokens print as unpriced, and its dollar figure covers only cached input and output.
- On the mock agent, a fault that cuts a turn passes on a carry-on delivered and answered, not on the cut turn's file: the mock agent can't redo a cut turn. The report counts files written apart.
- L2 shortens the usage-limit wait to 2 s past its reset. The product waits 60 s.
- The session drills on the fake tier score 0 by design: the mock agent can't answer the quiz.
- Two L3 scenarios are opt-in: one needs an iOS simulator, the other drives TextEdit on macOS.
- Runs on one machine wait while the load is over the number of cores, so a busy machine doesn't skew times. Times still vary between machines.
- Linux runs are untested so far.
