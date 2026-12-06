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

- **A second agent checks.** On by default in Settings › Routing: a worker's risky changes, such as
  build or dependency files, removed tests or large changes, go to a reviewer on another company's
  model, told to break them. The worker gets the findings and one turn to fix them: one review,
  never a loop. Small changes skip it, and each result says why.
- **Work goes on without the app.** Each session runs in a process of its own. Quitting or
  restarting the app, or a crash of it or its background service, leaves your agents working.
- **Keep going with the lid closed.** Turn it on and agents keep working while the laptop is shut,
  on Mac, Windows or Linux; a Mac asks for your administrator password once. On a Mac or Windows
  laptop, low battery sleeps it again.
- **The right model for each job.** In Settings › Routing you list which agent, model and effort
  each kind of work gets. When one runs out of quota the next takes over, even on another agent, and
  you see how much of each model's work was kept.
- **One plugin setup for every agent.** Add a skill or MCP server once; its keys are kept in your
  system's secret store.
- **Overnight.** Agree on a list and start the night, at Full access. In the morning a card says
  what was done, decided and left out, with a reviewer's proof where there is one.

## Features

- **Workers.** A session hands parts of its task to workers on any of your agents. You can read and
  message each one; its agent merges its branch with git.
- **Sessions talk.** Agents can message other sessions, whatever agent they run on, and search past
  sessions.
- **Permission levels.** Ask, Auto or Full access, per session, mapped to each agent's own modes. A
  project you mark untrusted runs at Ask.
- **Queue or steer.** A message sent while an agent works waits in a list you can edit and reorder,
  or goes into the turn now.
- **Fork and rewind.** Branch a chat from an earlier answer, even on another agent, or edit an
  earlier message and undo the agent's file changes since, where Brigadier has them recorded.
- **Switch agents.** Move a chat to another agent mid-way; it starts from a hand-off of the chat's
  own records.
- **Long chats carry on.** When a chat's context fills up, Brigadier compacts it between turns and,
  now and then, carries on in a fresh conversation from a hand-off, never cutting a running turn.
- **Pull requests.** Read diffs and comment on them, open a pull request (which can commit and push
  for you), and review and merge GitHub pull requests, listed in one inbox.
- **Mockups.** Before a big UI change, have variants drawn as live pages, pin notes on them, and
  pick one to build.
- **Notes.** Markdown notes per project that you can mention in a chat.
- **Terminal.** Terminal tabs in every session, which agents can read.
- **History search.** ⌘K (Ctrl+K) searches everything said in any session, archived ones too.
- **Dictation.** Talk instead of typing; the voice model runs on your computer.
- **Accounts and usage.** Claude Code and Codex can each have several accounts; see what each one
  has left, and a chat at its limit moves to your next account with room.
- **Built-in browser.** Agents read and use web pages in it, signed in with profiles you import from
  your other browsers.
- **Simulators.** Agents boot, tap and read iOS simulators (on an Apple silicon Mac with macOS 14
  and Xcode) and Android emulators while you watch, and you can take over at any time.
- **Computer use.** Off until you turn it on, on Mac and Windows. Agents can then use your other
  apps in the background while your mouse and keyboard stay yours; Stop is in the menu bar (the
  tray on Windows). At Ask you're asked once per app per chat, and bringing an app to the front is
  always asked.
- **iPhone app.** [Brigadier for iPhone](https://apps.apple.com/app/id6840001253) starts, follows and
  steers sessions, reviews diffs and merges pull requests. Pair it with a QR code; it connects on your
  Wi-Fi, or from anywhere through the free relay or Tailscale, end-to-end encrypted.
- **Updates.** Updates download in the background and install when you click Restart to update;
  sessions keep running.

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
| [OpenCode](https://opencode.ai/docs) | The providers you give it a key for; local models through OpenCode |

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
