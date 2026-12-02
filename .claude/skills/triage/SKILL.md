---
name: triage
description: The one flow every incoming Brigadier (syncra-studio/brigadier) issue and pull request goes through before anything is posted, approved, merged or closed. Use whenever going through Brigadier issues or PRs, reviewing a contributor's PR, answering a proposal, or when the user says triage.
---

# Brigadier triage

Rule from the maintainer: nothing goes on GitHub (comment, review, label change that closes, merge,
close) unless I have reproduced or verified it myself in this session and the maintainer said yes.
A worker's review, the CI triage bot and the contributor's own evidence are inputs, never the verdict.
Keep Brigadier small: push back on what doesn't belong, even when it works.

## 1. Intake

`gh issue list` and `gh pr list` on syncra-studio/brigadier. The GitHub triage bot (`.github/workflows/triage.yml`)
only adds type, area and platform labels; treat them as hints and fix wrong ones. Skip items already labelled
`accepted`, `not-planned` or `duplicate` unless they changed since. Group each PR with its issue.

## 2. Does it belong? (proposals, features, every PR)

Before reading code, answer in one line each:
- Which user problem, and is it real for Brigadier's users, not only for this contributor?
- Does it fit the product and ARCHITECTURE.md, or add a setting, mode or dependency we must keep forever?
- Is there a smaller change that solves the same problem?
- Does it overlap or conflict with another open PR or plan?
Verdict: accept, reshape (say how, smaller) or decline. Raise every reshape and decline to the
maintainer with the reason; never quietly accept a large change.

## 3. Verify

Issues:
- Reproduce on the latest `main` (build, fixture, test or the real app). Record the command and output.
- Search open and closed issues for duplicates; a duplicate means the same problem, not the same area.
- Find the code that handles it (`path:line`).
- Can't reproduce: say what was tried and ask the reporter one precise question.

Pull requests:
- Check it out in its own worktree. Note conflicts with `main` and how hard the rebase is.
- Run what CI runs: `cargo fmt --all --check`, `cargo clippy --workspace -- -D warnings`,
  `pnpm typecheck`, `scripts/limits`, and the tests for touched crates; cross-target clippy for
  Linux/Windows changes where it builds.
- Reproduce the bug it fixes before the change, and show it fixed after.
- Get an adversarial review from another model (`brigadier start --reviewing session "<PR>"`), then
  reproduce every finding myself. A finding I could not reproduce is dropped or asked as a question,
  never stated as fact.
- Check data safety (nothing the user owns deleted or exposed), trust boundaries and every platform it touches.

## 4. Report to the maintainer

Per item: verdict (merge / changes needed / reshape / decline / duplicate / needs repro), the
evidence as commands and their real output, what stays unverified (platforms, live sign-ins),
my pushback if any, and the exact comment I'd post (shown as a draft). Plain words: what it is,
what it changes for users, why. Ask; post nothing yet.

## 5. Act, after a yes

Post exactly the approved text, set labels (`accepted`, `not-planned`, `duplicate`, `needs-repro`),
merge only with green CI, and file any follow-up as an issue or fix it on our branch.
