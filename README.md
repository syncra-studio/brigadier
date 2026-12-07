<p align="center">
  <a href="https://brigadier.sh"><img src=".github/assets/icon.png" width="128" height="128" alt="Brigadier icon"></a>
</p>

<h1 align="center">Brigadier</h1>

<p align="center">A desktop app where your coding agents work as a team, under your own sign-ins.</p>

<p align="center">
  <a href="https://github.com/syncra-studio/brigadier/actions/workflows/ci.yml"><img src="https://github.com/syncra-studio/brigadier/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://brigadier.sh">Website</a> ·
  <a href="https://brigadier.sh/docs">Docs</a> ·
  <a href="FEATURES.md">Features</a> ·
  <a href="#install">Install</a> ·
  <a href="#verify-a-download">Verify a download</a> ·
  <a href="#contributing">Contributing</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <img src=".github/assets/screenshot.png" width="800" alt="An illustration of Brigadier on made-up data: felt mascots in officer's caps around the desktop app, where a session has merged a worker's branch and waits on the other worker. Beside it, the Changes and Workers panels, and the iPhone app asking to run the tests.">
</p>

Brigadier runs the coding agents you already use, Claude Code, Codex and OpenCode, each one's own
command-line tool, unmodified and signed in by you, and shows their work as a chat. There is no
Brigadier account. You start a **session** for each task. A session can start **workers**: sessions of
their own that take a part of it. In a git project each worker, and each session unless you choose
otherwise, gets a **worktree**: a separate copy of the project's files on its own git branch, so they
don't overwrite each other. It runs on Mac, Windows and Linux, and a free iPhone app follows and
drives your sessions from anywhere.

> [!NOTE]
> Brigadier is in active development and has no stable release yet.

## Why Brigadier

An agent in a window is a start. Brigadier gives you a brigade, and here is where it beats the rest.

- **Every agent, one team.** A vendor's own app runs its own agent. Brigadier runs all of yours side by
  side, and one session hands parts of a job to workers on any of them, each in its own worktree,
  then merges their branches back with plain git.
- **The best phone app of any of them.** Brigadier for iPhone is not a remote: start sessions, follow
  their workers, watch the agent's browser tab live and take it over, type in its terminal, comment
  on diff lines, pick a mockup and merge the pull request, from anywhere. Free, end-to-end encrypted.
- **Your browser's sign-ins, brought in.** Import a profile from Safari, Chrome, Arc, Brave, Edge and
  more, with its cookies and site data, and agent tabs open already signed in: no signing in again
  for your agents. (Current Chrome on Windows locks its cookies to itself, so it brings few.)
- **An agent in your browser, done better.** Like Claude in Chrome, only better: every agent you run,
  in tabs of its own behind yours, never in the browser you browse in. It opens your dev server,
  clicks, types and reads the console and the network while you watch, take over, or drive it from
  your phone, a click on a quiet page in about a quarter of a second. Screenshot a page or pick its
  parts into the chat. Password fields stay closed at every level.
- **Computer use, faster and quieter.** Background lanes, so your pointer never moves and your window
  usually keeps focus. It reads each app as text, about 370 tokens where a screenshot costs 1.9k to
  4.2k, does eight clicks and a read in 1.3 s, runs 32 steps in one command, pauses at your own
  input, and lets one session drive at a time.
- **Simulators your agents drive.** Agents boot iOS simulators and Android emulators, tap, type and
  read the screen in 38 ms, each action proven on the device, while you watch live in the real model's
  body and take over with a click. Point at the screen to put it in the chat, and set Face ID,
  location, battery and more. Android sets up in about 4 minutes, with no Android Studio.
- **Mockups before the big change.** Before a big UI change the lead offers live mockups, A, B and C,
  to click through and pick from. You choose; it builds that one, and has it reviewed.
- **Reviewed by a rival company.** Adversarial review is on by default: another company's model than
  the author's tries to break the risky changes before you get them. In testing it caught 24 of 24
  planted bugs. One review, one fix pass, never a loop.
- **Routing by quota.** Each job picks its model and account by what's left on their 5-hour and weekly
  windows, and falls through to the next the moment one runs out, even on another agent.
- **Switches at a limit by itself.** A Claude Code or Codex chat at its usage limit moves to your next
  account with room on its own, in the same conversation, in seconds; then it waits for the reset or
  moves to the next agent, your choice.
- **Sessions that never end, better than any of them.** Past a full context, a chat compacts between
  turns, never cutting one, and renews from a hand-off that points back to your exact words, not a
  summary of a summary. Quit, update or crash the app and your agents keep working.
- **A night's work, with proof.** Overnight asks everything up front, works on at Full access, and
  leaves a Good morning card with each result's proof.
- **Your CLIs, your logins.** The official coding CLIs, unmodified, on your own subscriptions, local
  models too. Free and MIT-licensed, on Mac, Windows and Linux. No account, no telemetry, and
  Brigadier's servers never see your code.

## Features

- Workers on any agent, each in its own worktree, that message each other across agents
- Adversarial review by another company's model, on by default
- Routing by quota, several Claude Code and Codex accounts, and automatic moves at a usage limit
- Never-ending chats, and sessions that outlive the app
- Brigadier for iPhone, over Wi-Fi, the free relay or Tailscale
- A built-in browser with your imported sign-ins, iOS simulators and Android emulators, and
  computer use on Mac and Windows
- Mockups, Overnight, pull requests from one inbox, and one plugin library for every agent
- Queue or steer, fork, rewind and switch agents, dictation, terminal tabs and notes

**[See every feature in FEATURES.md](FEATURES.md).**

## Install

Download 0.1.7 from the [latest release](https://github.com/syncra-studio/brigadier/releases/latest):

- **Mac**, macOS 13 or later, signed and notarized: [Apple silicon](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-arm64.dmg) or
  [Intel](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-x64.dmg). Or `brew install --cask syncra-studio/tap/brigadier`.
- **Windows**, x64: [Brigadier-Setup.exe](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-Setup.exe). It isn't code-signed yet: if
  SmartScreen stops it, choose **More info**, then **Run anyway**.
- **Linux**, x64: [AppImage](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier.AppImage), [.deb](https://github.com/syncra-studio/brigadier/releases/latest/download/brigadier_amd64.deb) or
  [.rpm](https://github.com/syncra-studio/brigadier/releases/latest/download/brigadier.x86_64.rpm).

Computer use is on Mac and Windows. To check a download, see [Verify a download](#verify-a-download).

### Build from source

You need:

- a Mac with Apple silicon;
- Apple's command line tools: `xcode-select --install`;
- [rustup](https://rustup.rs), [Node.js](https://nodejs.org) and [pnpm](https://pnpm.io), at the
  versions pinned in `rust-toolchain.toml`, `.node-version` and `package.json`;
- at least one agent from [the list below](#supported-agents); Brigadier's setup can install it;
- `gh`, GitHub's command-line tool, for pull requests and sending feedback.

```sh
git clone https://github.com/syncra-studio/brigadier.git
cd brigadier
pnpm install
pnpm start
```

`pnpm package` makes `out/Brigadier-darwin-arm64/Brigadier.app`, signed ad hoc. Computer use works
only in that build. Brigadier keeps its data in `~/Library/Application Support/Brigadier`; set
`BRIGADIER_DATA` to use another folder.

## Verify a download

Each release's `SHA256SUMS` is signed with our key, [release-key.asc](release-key.asc), fingerprint
`E993E09A5EB47BB3CF28D103E88F38642B4E2693`.

```sh
gpg --import release-key.asc
gpg --show-keys release-key.asc   # check the fingerprint matches the one above
gpg --verify SHA256SUMS.asc SHA256SUMS
```

Then check your download's checksum is in `SHA256SUMS`:

- macOS: `shasum -a 256 -c SHA256SUMS --ignore-missing`
- Linux: `sha256sum -c SHA256SUMS --ignore-missing`
- Windows (PowerShell): `Get-FileHash <file> -Algorithm SHA256`, compare against `SHA256SUMS`

## Supported agents

| Agent | Models |
| --- | --- |
| [Claude Code](https://code.claude.com/docs) | Claude |
| [Codex](https://developers.openai.com/codex/cli) | OpenAI |
| [OpenCode](https://opencode.ai/docs) | Your OpenCode subscription from its console (OpenCode Go or Zen), any provider you give it a key for, and local models with no sign-in |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how to build, check and send a change;
[ARCHITECTURE.md](ARCHITECTURE.md) says where code goes.

## Community and support

- **Bugs and ideas:** [open an issue](https://github.com/syncra-studio/brigadier/issues/new/choose),
  or use Send Feedback in the app.
- **Security problems:** privately, as [SECURITY.md](SECURITY.md) says.
- **Conduct:** everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). Third-party code and icons are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
