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

An agent in a window is a start. Brigadier gives you a brigade.

- **Every agent, one team.** A vendor's own app runs its own agent. Brigadier runs all of yours side by
  side, and one session hands parts of a job to workers on any of them, each in its own worktree,
  then merges their branches back with plain git.
- **It doesn't take an agent's word for it.** Adversarial review is on by default: a worker's risky
  changes go to a reviewer on another company's model than the author's, told to break them. In
  testing it caught 24 of 24 planted bugs. One review, one fix pass, never a loop.
- **Never stuck at a limit.** Several accounts each for Claude Code and Codex, and routing picks the model and account for
  each job by quota. A chat at its limit moves to your next account with room by itself, in seconds,
  in the same conversation; a worker falls through to the job's next model, even on another agent.
- **Sessions that never end.** A chat never hits a context wall: Brigadier compacts between turns and,
  every few rounds, carries on in a fresh conversation from a hand-off that keeps your exact words.
  Quit, update or crash the app and your agents keep working.
- **The whole app in your pocket.** Brigadier for iPhone is not a remote control: start sessions,
  follow their workers, review diffs line by line, drive the agent's browser, type in its terminal
  and merge the pull request, from anywhere, end-to-end encrypted. Free.
- **Already signed in.** Bring your profiles in from Safari and the Chromium browsers, cookies and site
  data, and agents drive the built-in browser signed in as you: your dev server, its console and network, in
  tabs of their own, while you watch or take over. Password fields stay closed at every level.
- **Real devices, agents at the wheel.** Agents boot and drive iOS simulators and Android emulators,
  reading the screen in 38 ms, while you watch live and take over with a click. Android sets up in
  about 4 minutes, with no Android Studio.
- **Computer use that leaves you alone.** Agents use your other apps in the background, through each
  app's accessibility tree: eight clicks and a read in 1.3 s, your pointer never moves, one session at
  a time, and it waits while you're using the app.
- **Design before code.** Before a big UI change the lead offers mockups: live variants to click
  through, pin notes on and pick from.
- **Give it the night.** It asks every question up front, works through the night, and leaves a Good
  morning card with proof for each thing it calls done.
- **Yours, entirely.** Free and MIT-licensed, on Mac, Windows and Linux. No account, no telemetry, the
  official CLIs unmodified under your own sign-ins, and Brigadier's servers never see your code.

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

Download 0.1.5 from the [latest release](https://github.com/syncra-studio/brigadier/releases/latest):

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
