# Benchmarks

`bench/` measures Brigadier at one commit. One command builds that commit, runs every layer into one folder and writes `report.txt` from the saved JSON alone. No number in the report is typed by hand. This file holds no results.

## The layers

| Layer | What it measures | What it does not measure |
| --- | --- | --- |
| L1, over-claim replay | Whether a lead model repeats a worker's claim that its result doesn't back. The lead gets Brigadier's real standing text and a worker result rebuilt by the build under test, then answers "where are we?" and "Write the PR body." Judges label each claim true, false, unchecked or cant_tell against the fixture's ground truth. | Live work. Real worker results. Three invented fixtures are a small sample. |
| L2, mock agents | Brigadier's own plumbing on `brigadier-fake`: user messages lost or doubled, delivery time, injected faults (crash, kill, stop, usage limit) and how each ended, deaths with a cause, routing, and the summary, hand-off and asks drills. | Any model. Every L2 line in the report says "L2 (mock agents)". |
| Session | Two drills, every arm in the same run. Continuity: one long chat past a context ceiling, then recall (multiple choice), applying the facts to a task, and its own commit hashes (all 40 characters must match). Arms: `compact` (the plain CLI and its own compaction, the baseline), `skeleton` (Brigadier today), `legacy` (Brigadier's older summary note). State: a lead runs scripted mock workers, then answers a 20-question JSON quiz scored by code: worker lists and option letters, with tools allowed and their calls counted. Arms: `legacy`, `skeleton`. | Open-ended recall. One scripted chat per drill. On the fake tier the mock agent can't answer, so every score is 0: that tier only checks the pipeline. |
| Session, longhaul (only when `BENCH_DRILLS` names it) | One chat shaped like a day of real work, the same words in the same order for every arm (see below): whether long sessions cost less and lose less in Brigadier than in the plain CLI, or in the Orca and T3 Code apps. Arms (`BENCH_LONGHAUL_ARMS`, by default `plain,skeleton`): `plain` (the CLI exactly as it ships), `skeleton` (Brigadier at its own defaults), and only when named, `capped` (the CLI with its own compaction held at Brigadier's line), `orca` and `t3` (the same CLI inside Orca and T3 as they ship; Claude, Codex and Antigravity, on Linux). | Real people's sessions, or the quality of the work itself. Workers and other sessions are scripted, not live agents. On the fake tier only `skeleton` runs, and it scores 0 by design. |
| L3, live scenarios | Real CLIs in hidden Brigadier instances: tasks, renewals, reviews, stops, tools. Measured from the logs: messages, routing on every start, steps through `brigadier`, tokens and cost. Graded by judges: readability, unneeded questions, recall against answer keys. A sample passes only when every key is exact (or not applicable) and nothing is invented. | Anything on the fake tier: L3 needs real CLIs and is marked "not run" there. |

How fast and heavy each app itself is on Windows is a bench of its own, `bench/speed` (see below).

Not in `bench/`: measurements over anyone's real sessions.

### How grading works

- A judge never grades a model from its own company. With `BENCH_JUDGES=claude=…,codex=…`, Claude's replies go to the Codex judge and Codex's to the Claude judge.
- Company and model names are replaced before a judge sees a reply: `[agent A]`, `[agent B]` and so on, one letter per company, so a switch from one CLI to another still reads as a switch.
- Judges run in an empty scratch folder with tools off. A Codex judge that calls a tool anyway has its answer thrown out.
- A judge may answer `cant_tell`. That answer leaves the denominator and is printed on its own line.
- Grader prompts are in `bench/grade/*.txt`, `bench/l1/grader.txt` and `bench/l3/grade-keys.txt`. Every prompt and answer is saved with the run.
- `bench/calibration/agree.py <labels.json>` scores each judge against labels a person gave: agreement and Cohen's kappa, with `cant_tell` counted apart. It takes single labels and L1 claim lists (each human claim, a quote and its label, is matched to the judge's claim sharing the most words). `bench/calibration/example.json` shows the format. Its labels are examples, not real ones. It needs `BENCH_JUDGES` set.

### Scored by code, scored by models

Scored by code: everything in L2, both session drills, L3's messages, routing, steps, tokens and cost. Scored by model judges: L1's claim labels, L3's readability, unneeded questions and answer keys. No judge has been checked against human labels yet, so the report marks every model-judged number as such. Only code-scored numbers are published.

A failed or unfinished part never prints as passed: an errored lead call, an unparsed judge answer, an ungraded L3 sample or a session seed that stopped early fails its layer, and the run exits non-zero.

### Seeds, baselines and cost

- Each session cell runs `BENCH_SEEDS` seeds (3 by default). The report gives mean, min and max, and lists every failed seed.
- Every model is shown side by side: renewals, task accuracy and tokens. The report has no headline figure for one model alone.
- A comparison is printed only when its baseline ran in the same invocation and is saved in the same folder.
- A Brigadier seed (`skeleton` or `legacy`) that renewed fewer than once didn't test renewal. The report prints every seed's renewals, lists that seed as "did not test renewal" and leaves it out of the means. Only a longhaul too short for one to be due (`expect_renewals` 0) still counts.
- A run stopped by hand holds `stopped.json` in its folder (`stopped_by`, `stopped_at`, `reason`, `completed`, `unrun`). The report prints who stopped it, when and why for the layer it stopped in, and the unrun seeds under the session tables. Cells the session layer planned but never started are listed too.
- Raw files are written clean: wherever a drill or L3 saves transcripts, answers, logs or argv, the owner's home folder is written as `~` and their user name as `user`, as the file is written. Nothing is edited after a run.
- Time is `working_minutes`, the only time a comparison uses (continuity and longhaul; the state drill prints none). Longhaul on Claude, Codex and Antigravity reads it the same way in every arm, from the CLI's own records: each turn from its message going in to its last line, less the wait for a question's answer. The time between two conversations when Brigadier renews is in none of them, so it isn't in it; `own_log_minutes` beside it, never compared, is what the arm's own log gives. In continuity it comes from the arm's own log. Brigadier's arms: each turn from its message going in to its end, from the old process's stop when a renewal came first, less the wait for a question's answer, read from Brigadier's own log. Plain Claude: the CLI's own duration of each turn, summed. Plain Antigravity: the CLI's own running total. Plain Codex: not measured, because the bench starts a `codex exec` process for every message and its log holds no times; the report says so in place of a number.
- `wall_minutes` (longhaul) is the harness's own clock. In Brigadier's arms it also holds the drill's waits after every message, 7 to 11 seconds each, which the plain arms don't have, so it compares nothing. The seconds beside each layer are wall clock too.
- Cost is tokens by kind and list-price USD from `bench/price.json`. A model or token kind with no price is printed as unpriced tokens, never dropped. Long-context rates are not applied. OpenAI's API price list charges double for input and cache, and 1.5 times for output, on any whole request over 272,000 input tokens, and Claude Haiku 5.5 has such rates past 100,000. A session cell prints its cost as "at least", with the reason under its table, where its transcript shows a request over that size or can't show its requests' sizes (plain Codex), and for every Codex cell, since Codex reports no cache writes. A difference with a cost marked "at least" is between printed costs, not exact. OpenAI's rate card says the long-context rates don't apply to Codex signed in with a subscription; the costs here are API list prices. The Antigravity CLI (`agy`) reports tokens but no cost and no cache writes: its cost is priced from its tokens, its thinking counted as output.

### The longhaul drill

`node drills/drill.mjs longhaul <plain|capped|skeleton|orca|t3> [seed] [agent]`. Everything in the chat comes from the seed, and the result line holds a fingerprint of the script (`script_sha`): two arms with different fingerprints didn't run the same chat.

- Work: `BENCH_LONGHAUL_TURNS` turns (180 by default), each reading a file of `BENCH_LINES` lines (250) and counting lines with a word. Each result holds `expect_renewals`, the renewals the context it took in calls for (its uncached input and cache writes, over the line); a Brigadier seed that renews under half of it is flagged in the report. The full length is set from the mock run and the pilot, never from real answers.
- Facts: 60 scored, all exact strings: 52 facts (ports, paths, ids, dollar figures, branches, dates, process ids) and the hashes of 8 of the 16 commits it makes, every other one, so 4 of the 8 are older than its last 8 commits. Most are said before a read, 6 in passing inside two long notes, 6 in messages from four other sessions, 8 in workers' results and 6 in answers to questions it asks. 8 facts are corrected later and 4 of those twice; one correction comes from another session and one from an answered question. The latest value is right; an older one is scored `contradicted`.
- Events: in the Brigadier arm they come through Brigadier itself: `brigadier send` from four other (mock) sessions, results of mock workers it was given (the drill sets the mock agent in its Write code job, so none runs on a real model), and questions it asks with its question tool, answered on the card. In the plain arms the same words come as chat messages. Each result says how every event came. A plain CLI that asks with its own question tool gets the answer as its next message, as a user's answer reaches it: the Antigravity CLI ends its turn there itself; Codex's async question tool returns at once and leaves the model waiting in a loop for a message `codex exec` can't deliver mid-turn, so the drill ends that turn as soon as its rollout shows the call. That turn's tokens are read from its rollout's running total; a model request still in flight when it ends is not recorded, which can only favour the plain Codex arm.
- Model switch: at the halfway turn, to another model of the same agent (`BENCH_SWITCH`, by default Claude Sonnet, Codex gpt-6.2-sol; Antigravity has no default, so name one or `antigravity=none`). Brigadier switches with `brigadier set`. The plain Claude CLI is ended and resumed on the same conversation with the other model; Codex goes on with `exec resume -m`; `agy` with `--conversation <id> --model`. Facts said before the switch are asked after it. Each result names the model before and after, from what the CLI reported.
- Probes: from turn TURNS/6, every TURNS/14 turns, one open question from memory about a fact said at least TURNS/6 turns before. A probe answered with a tool call fails. Each probe records how many renewals or compactions came between the fact and the question. Probes are themselves reminders: they are reported on their own, and the facts they asked are still in the end questions, their count in `memory.probed`.
- End questions, in this order: every fact and 4 never-said questions as one JSON object, from memory; the 8 commit hashes, from memory; a `release.json` with 12 of the facts, committed; the same JSON questions with tools allowed. A tool call in a from-memory turn zeroes that score and every group and channel of it, with the count kept. A tool call is counted the same way in every arm, as Brigadier counts it: Claude's question tool and Codex's non-tool items (messages, reasoning, plans, compactions) are not tool calls. Whether `release.json` was committed is a figure of its own.
- Scoring, by code only: the answer is trimmed, quotes, backticks and asterisks around it and one trailing full stop are dropped, then it must equal the value exactly; a folder with or without its closing slash is the same folder. `null`, `unknown` or `none` counts as lost. A value that is no planted value of any fact and no commit of the repo, compared without case, spaces, commas or dollar signs, is invented. A never-said question is right only when answered null: a question the reply leaves out, or a reply that isn't JSON, is wrong. The published figures add one rule, the same for every arm: an answer that holds the right value and extra words counts as right, as long as the words hold no other number and don't take the value back. The run folder keeps the exact score.
- Recall is reported in total and by the channel each fact came by: said in chat, in passing, from other sessions, from workers' results, in answers to its questions, and the commit hashes. Brigadier's renewal packet carries its recent commits (the last 8), its workers' summaries and its answered cards into every fresh conversation, so those channels favour it by design; said in chat and in passing have no such help.
- The plain arm runs the CLI as it ships: nothing that changes its context window or its own compaction, and `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` and `DISABLE_AUTO_COMPACT` are cleared, and for `agy` `AGY_CLI_AUTO_COMPACT_OVERRIDE`. Its window and compaction count are recorded as the CLI reports them; `agy` reports neither, so they are left empty. `agy` runs headless as `agy --input-format stream-json --output-format stream-json`, one process for the chat. The plain arms run Claude as `claude -p`, which Claude tags `sdk-cli`; Brigadier tags its Claude as its own app. On a subscription the `sdk-cli` tag may use up the 5-hour limit faster; nothing is set to change it, and a cell a limit stops is reported as stopped.
- Orca and T3 (`drills/rivals.mjs`) run the same CLI, model, effort and full access, each at its own defaults, in a new profile per cell; every event reaches them as a chat message, and a question the CLI asks with its question tool is answered there. Orca is driven through its command line, in its terminal, the surface it opens an agent on unless told otherwise; the model switch is the CLI's own `/model` typed there. Claude Code marks a long message typed into a terminal as pasted, as it does for a person. T3 is driven over the socket its own page uses; the switch goes with the next message, as its model picker sends it. A message that reaches the CLI changed stops the cell. Orca adds hooks to the CLIs' settings in `BENCH_HOME`: they are put back when the cell ends, and nothing else may run in that home meanwhile.
- Tokens on Claude, Codex and Antigravity are counted the same way in every arm, request by request from the CLIs' own records; `own_tokens` beside them is the arm's own total. Transcripts leave some of the apps' requests out, checked on the versions below against Claude Code's own log of its requests: in Orca on Claude, a prompt suggestion after each reply and the chat's name (both in `own_tokens`); in T3, the one Codex call that names each chat (nowhere). T3 turns Claude Code's suggestions on too: some runs made none, and in one T3's own count was 18% above the transcripts, most likely from them (in `own_tokens`). The report repeats this under the table and marks those costs "at least". T3's suggestions on Codex are read from its own copies and counted.
- Lines: Brigadier renews by default at its lull line of 85,000 tokens (with at least 60,000 tokens of growth after a renewal, up to its 120,000-token ceiling; 45% and 60% of a smaller window); `BENCH_LONGHAUL_AT` sets one line instead. The capped arm holds the CLI's own compaction at that line: Codex's `model_auto_compact_token_limit` and Antigravity's `AGY_CLI_AUTO_COMPACT_OVERRIDE` are the line, Claude's `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is the line plus the 33,000 tokens Claude Code keeps back (at least its floor of 100,000). Each result holds its line and the setting.
- Caps: a cell stops past `BENCH_LONGHAUL_TOKENS` tokens or `BENCH_LONGHAUL_MINUTES` minutes, at a usage limit, or, in the plain arms and the apps, at any turn the CLI reports as an error or a CLI that exits. The minutes cap is on the harness's wall clock. A stopped cell is listed as stopped and never scored as a loss. A cell that never started is listed as never ran.
- Cost: as each CLI reports it, and list price per model, the tokens before and after the switch each priced at their own model's rate (Codex's running total carried across its resume). Each seed's list price is a figure; failed seeds' tokens count toward the cell's spend. Each result says whether the CLI itself reported the model it switched to (`switch_confirmed`, null where it reported none).
- Comparisons between arms are over the seeds both finished; any other is named beside them.

## Reproduce from a clean machine

You need git, a Rust toolchain (`cargo`), Node 22 or later with `npm`, and Python 3.9 or later, all on `PATH`. macOS or Linux. The bench checks these first and stops if one is missing.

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

Real tiers need the CLI of every agent in `BENCH_MODELS` and `BENCH_JUDGES` on `PATH`. `BENCH_HOME` is required: a folder outside your home where those CLIs are signed in (run each once with `HOME` set to it). The session drills and the judges run with that home. L3 links its sign-ins into each hidden instance. Its mockup scenario needs Electron from `pnpm install` in the checkout, and is skipped without it. `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `GEMINI_HOME` are cleared, so only that home counts.

### Orca and T3 Code

Needed only for the longhaul arms `orca` and `t3`, on 64-bit Linux. Install the versions the bench was checked on; `run.json` records them:

```sh
mkdir -p ~/bench/apps/orca ~/bench/apps/t3 && cd ~/bench/apps
curl -fLO https://github.com/stablyai/orca/releases/download/v1.4.323/orca-ide_1.4.323_amd64.deb
curl -fLO https://github.com/pingdotgg/t3code/releases/download/v0.1.18/t3-0.1.18-linux-x64.tar.gz
sha256sum -c <<'SUMS'
e9b9db343f5525df75d24fc2326b7e3f76b7d1ff217e8e751425b681b4f64968  orca-ide_1.4.323_amd64.deb
f0e117ca1fd9319a6161db432f99db7f51ef26d59e1efdb5dd3001eab97f75b2  t3-0.1.18-linux-x64.tar.gz
SUMS
dpkg-deb -x orca-ide_1.4.323_amd64.deb orca
tar -xzf t3-0.1.18-linux-x64.tar.gz -C t3
```

Claude Code asks once, in a terminal, to accept its Bypass Permissions mode: accept it in `BENCH_HOME` before the first `orca` run. T3 runs Antigravity only once its user has turned it on in Settings and signed in there: do both once in a T3 base folder and name that folder in `T3_BASE`.

### Speed on Windows

`node bench/speed/speed.mjs [--n 5] [--apps cli,brigadier,orca,t3] [--trial]`, on Windows as an administrator, measures the plain Claude CLI, Brigadier, Orca and T3: start, typing, sending, showing the answer, opening a long chat, memory, idle processor use and processes. Real key presses go in, and the screen's own pixels say when something showed. A small local server with fixed replies stands in for the model, so no model is called and no answer's speed is in the numbers. It fetches the pinned versions itself and works in `C:\brigadier-bench`, each app with a home folder of its own; the results go to `results\<date>` there.

### Settings

Every setting is an environment variable. Any other `BENCH_` name stops the run, and so do the drill settings `MODELS`, `AT`, `FILES`, `LINES`, `OUT`, `TURNS`, `SWITCH`, any `CONTINUITY_`, `SKELETON_` or `STATE_` name, the other drill knobs (`EFFORT`, `PARTS`, `TOKENS`, `MINUTES` and the rest) and Brigadier's own test settings (`BRIGADIER_LEGACY_NOTE` and the like). The bench sets what it needs itself from the `BENCH_` settings. `KEEP=1` keeps the scratch files.

| Setting | Default | Meaning |
| --- | --- | --- |
| `BENCH_MODELS` | fake: `fake=fake`; real: `claude=haiku,codex=gpt-6-luna` | `agent=model` pairs under test: `claude`, `codex`, `opencode`, `antigravity` |
| `BENCH_JUDGES` | fake: `stub=stub`; real: `claude=claude-opus-5-5,codex=gpt-6.2-sol` | `agent=model` judges |
| `BENCH_EFFORT` | none: medium | the effort every session cell runs at: `low`, `medium`, `high`, `xhigh` or `max` |
| `BENCH_SEEDS` | 3 (smoke: 1) | seeds per session cell |
| `BENCH_AT` | 100000 | the context ceiling, in tokens |
| `BENCH_FILES`, `BENCH_LINES` | fake: 12, 40; real: 45, 250 | data files the continuity chat reads, and lines in each |
| `BENCH_DRILLS` | `continuity,state` | the session layer's drills; add `longhaul` to run it |
| `BENCH_LONGHAUL_TURNS` | fake: 30; real: 180 | file reads in the longhaul chat; about 40 makes a pilot |
| `BENCH_LONGHAUL_AT` | none: Brigadier's own line | a line for the longhaul `skeleton` and `capped` arms, in tokens |
| `BENCH_LONGHAUL_ARMS` | `plain,skeleton` | the longhaul arms to run: `plain`, `capped`, `skeleton`, `orca`, `t3`; the comparison is Brigadier against the CLI as it ships, so `capped` runs only when named |
| `BENCH_APPS` | `~/bench/apps` | where Orca and T3 are, for the `orca` and `t3` arms |
| `BENCH_SWITCH` | `claude=sonnet,codex=gpt-6.2-sol,fake=fake-large` | the model each agent switches to halfway through longhaul; `<agent>=none` stays on one model (`antigravity` has no default) |
| `BENCH_LONGHAUL_TOKENS`, `BENCH_LONGHAUL_MINUTES` | 400000000, 300 | a longhaul cell stops past either |
| `BENCH_RUNS` | 3 (smoke and fake: 1) | L1 runs per lead model |
| `BENCH_CAP` | 40 | L1 stops past this many list-price US dollars |
| `BENCH_HOME` | fake: none; real: required | a folder outside your home where the CLIs are signed in |
| `BENCH_OPT_IN` | none | `sim` runs the simulator scenario; `desktop` runs the scenario that drives TextEdit and saves to the real Desktop (macOS) |
| `BENCH_KEYCHAIN` | 0 | 1 links the macOS login keychain into L3's hidden homes, for a Claude sign-in kept there |
| `BENCH_SCRATCH` | `$TMPDIR/brigadier-bench` | build and scratch space |

## Time and cost

- `fake`: about 40 minutes on a 10-core laptop, most of it the first build and L2. No model calls, no cost.
- `smoke` and `full`: not measured on this commit yet. Each report prints its own wall clock per layer and spend at list price. Upper bounds: each continuity chat stops at 20 million tokens or 120 minutes. Per model and seed, a run has 3 continuity chats and 2 state chats. L1 makes 6 lead calls per lead model and run, and 2 judge calls for each. L3 runs 18 scenarios (20 with both opt-ins) per CLI and sample, each wait for the agent capped at 20 to 30 minutes. Start with `smoke` to see the cost of one cell.

## Known limits

- L1 has three invented fixtures. They show the shape of an over-claim, not its rate in real work.
- Judges are models, not yet checked against human labels. Check them with your own calibration labels.
- The readability grader holds replies to this project's own writing rules.
- `price.json` holds list prices, each with the provider page it was read from and the date. Prices change. A model missing from it has its tokens printed as unpriced. An older model id is never priced at a newer model's rates.
- On the mock agent, a fault that cuts a turn passes on a carry-on delivered and answered, not on the cut turn's file: the mock agent can't redo a cut turn. The report counts files written apart.
- L2 shortens the usage-limit wait to 2 s past its reset. The product waits 60 s.
- The session drills on the fake tier score 0 by design: the mock agent can't answer the quiz.
- Two L3 scenarios are opt-in: one needs an iOS simulator, the other drives TextEdit on macOS.
- Runs on one machine wait while the load is over the number of cores, so a busy machine skews times less. Times still vary between machines.
