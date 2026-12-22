<p align="center">
  <a href="https://brigadier.sh"><img src=".github/assets/icon.png" width="80" height="80" alt="Brigadier icon"></a>
</p>

<h1 align="center">Brigadier</h1>

<p align="center">The coding agents you already use, working as one brigade on your projects.</p>

<p align="center">
  <a href="#install"><strong>Download</strong></a> ·
  <a href="https://apps.apple.com/app/id6840001253">iPhone</a> ·
  <a href="https://brigadier.sh/docs">Docs</a> ·
  <a href="https://brigadier.sh/benchmarks">Benchmarks</a> ·
  <a href="FEATURES.md">Every feature</a> ·
  <a href="https://brigadier.sh">Website</a> ·
  <a href="https://github.com/sponsors/syncra-srl">Sponsor</a>
</p>

<p align="center">
  <a href="https://brigadier.sh">
    <img src=".github/assets/screenshot.png" width="100%" alt="Brigadier: Your agents are good. As a brigade, they're better. The word BRIGADIER on a night sky with the shadows of leaves, and the app rising in front of it with a chat and its workers.">
  </a>
</p>

Brigadier runs Claude Code, Codex, OpenCode and Google Antigravity as one team. One chat leads the job, hands parts to workers in their own git worktrees, and has a rival company's model check the risky changes.

It is a desktop app for Mac, Windows and Linux, with a free iPhone and iPad app. The agents are the official CLIs, unmodified, on your own subscriptions, API keys or local models. There is no Brigadier account, no API markup and no telemetry.

## What you get

- **A whole brigade on one job.** One chat leads and starts workers on whichever agent fits, each in its own git worktree. Nothing caps how many run at once.
- **Checked by a rival company's model.** Risky changes and plans go to a model from another company, which must quote the exact lines. One review, one fix pass, never a loop.
- **A chat that never hits a context wall.** When context fills up, the chat renews between turns from its own log. Your rules, corrections and answers stay word for word.
- **Agents that outlive the app.** Every session runs in its own process. Quit, update or crash, and your agents keep working.
- **Usage limits that don't stop the work.** Add several accounts for each agent and see their live usage. At a limit, a chat carries on with your next account or agent, or waits for the reset. Your own rules can bar a model or cap its effort.
- **A browser already signed in as you.** Cookies and saved passwords come over from Safari, Firefox and Chromium browsers while they stay open. Agents sign in from an encrypted vault without ever seeing the password, and it keeps your passkeys too.
- **Computer use that leaves your pointer alone.** Agents drive your Mac and Windows apps in the background.
- **Real devices.** Agents boot iOS Simulators and Android emulators, then tap, type and read the screen while you watch.
- **Overnight.** It asks its questions up front, then works through the night. You wake up to a plain reply: what works, with pictures, and what is left.
- **An iPhone app that is not a remote.** Answer, approve, comment on diffs and merge pull requests from your phone, end-to-end encrypted.
- **Spaces and one Library.** Group projects into spaces, each with its own colour, and their chats into folders. Add a skill or an MCP server once, and every agent has it.
- **Git built in.** Pull requests from GitHub, GitLab and Bitbucket in one inbox. Nothing commits on its own.
- **Open.** MIT licensed, with GPG-signed releases.

[FEATURES.md](FEATURES.md) lists everything.

## Faster and cheaper than the plain CLI

One 180-turn run per model, against each unmodified CLI as it ships. Every prompt, transcript and score is saved and can be run again: see the [full report](https://brigadier.sh/benchmarks) and the [method](BENCHMARKS.md).

| Model | Working time (Brigadier vs plain) | List-price cost | Tokens | Recall from memory | Invented |
| --- | --- | --- | --- | --- | --- |
| **Claude Code** (`claude-opus-5-5`) | **31.1 min** vs 34.8 min (**10% faster**) | **$20.20** vs $27.88 (**28% lower**) | **29.9M** vs 87.8M (**66% fewer**) | **56/56** vs 56/56 | **0** vs 0 |
| **Codex** (`gpt-6.2-sol`) | **32.5 min** vs 44.2 min* | **$6.01** vs at least $19.21 (**69% lower**) | **29.2M** vs 103.4M (**72% fewer**) | **56/56** vs 54/56 | **0** vs 2 |
| **Antigravity** (`gemini-4-neon`) | **88.2 min** vs 93.8 min (**6% faster**) | **$33.44** vs $45.66 (**27% lower**) | **25.6M** vs 113.4M (**77% fewer**) | **56/56** vs 56/56 | **0** vs 0 |

*Plain Codex restarts a fresh `codex exec` process for each message and omits cache-write counts (making its cost a floor); Claude Code and Antigravity run one continuous CLI process timed on identical working time. Every figure comes straight from the saved run files—nothing typed by hand.*

## Install

### Desktop app

| Platform | Download |
| --- | --- |
| Mac, Apple silicon | [Brigadier-arm64.dmg](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-arm64.dmg) |
| Mac, Intel | [Brigadier-x64.dmg](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-x64.dmg) |
| Mac, Homebrew | `brew install --cask syncra-studio/tap/brigadier` |
| Windows, x64 | [Brigadier-Setup.exe](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-Setup.exe) |
| Linux, x64 | [.deb](https://github.com/syncra-studio/brigadier/releases/latest/download/brigadier_amd64.deb) (Ubuntu, Debian), [.rpm](https://github.com/syncra-studio/brigadier/releases/latest/download/brigadier.x86_64.rpm) (Fedora, RHEL) or [AppImage](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier.AppImage) |

The Mac app needs macOS 13 Ventura or later, and is signed and notarized. The Windows installer is not code-signed yet: if SmartScreen warns you, choose **More info**, then **Run anyway**. On Ubuntu 24.04 and later, use the `.deb` package: Ubuntu blocks AppImages from sandboxing web pages. Computer use works on Mac and Windows.

### Phone

Get the free app for iPhone and iPad from the [App Store](https://apps.apple.com/app/id6840001253). Then pair it with your computer by QR code: [Brigadier for iPhone](https://brigadier.sh/docs/mobile) has the steps.

### Sign in to an agent

Brigadier needs one agent. Its setup can install and sign in any of these for you.

| Agent | Models & accounts |
| --- | --- |
| [Claude Code](https://code.claude.com/docs) | Claude · multiple accounts with live 5-hour and weekly usage |
| [Codex](https://developers.openai.com/codex/cli) | OpenAI · multiple accounts or API keys with live usage |
| [OpenCode](https://opencode.ai/docs) | Built-in free models, OpenCode Zen or Go, any provider API key, and local models (ollama, LM Studio, vLLM) with no sign-in |
| [Google Antigravity](https://antigravity.google) | Gemini, Claude and OpenAI models over ACP (`agy`) · multiple accounts or `GEMINI_API_KEY` with per-pool usage |

### Verify a download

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

## What does it cost?

Nothing. Brigadier is free, and it does not resell tokens: you pay the agents' own providers, as you already do.

One part is optional. The iPhone app reaches your computer over Wi-Fi or Tailscale with no limit, and over Brigadier's relay free up to 150 MB a month. Brigadier Unlimited, a subscription coming to the iPhone app, lifts the relay's limit.

If Brigadier saves you time, you can [sponsor its development](https://github.com/sponsors/syncra-srl) through GitHub Sponsors. Sponsorship goes to SYNCRA, the company that builds Brigadier.

## Documentation

- [Get started](https://brigadier.sh/docs/get-started)
- [Workers](https://brigadier.sh/docs/workers) and [rival review](https://brigadier.sh/docs/review)
- [The never-ending chat](https://brigadier.sh/docs/never-ending)
- [Overnight](https://brigadier.sh/docs/overnight)
- [Brigadier for iPhone](https://brigadier.sh/docs/mobile)
- [Privacy](https://brigadier.sh/docs/privacy)
- [Troubleshooting](https://brigadier.sh/docs/troubleshooting)

[All docs](https://brigadier.sh/docs) has the full list.

## Contributing

- Read [CONTRIBUTING.md](CONTRIBUTING.md) before you send a change. [ARCHITECTURE.md](ARCHITECTURE.md) says where code goes.
- Report bugs and ideas in [an issue](https://github.com/syncra-studio/brigadier/issues/new/choose), or with **Send feedback** in the app.
- Report security problems privately, as [SECURITY.md](SECURITY.md) says.
- Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

### Build from source

You need:

- a Mac with Apple silicon;
- Apple's command line tools: `xcode-select --install`;
- [rustup](https://rustup.rs), [Node.js](https://nodejs.org) and [pnpm](https://pnpm.io), at the
  versions pinned in `rust-toolchain.toml`, `.node-version` and `package.json`;
- at least one agent from [Sign in to an agent](#sign-in-to-an-agent) (Brigadier's setup can install it for you);
- `gh` (GitHub) and optionally `glab` (GitLab) for pull/merge requests, plus `gh` for sending feedback (Bitbucket Cloud uses scoped API tokens or `bkt`).

```sh
git clone https://github.com/syncra-studio/brigadier.git
cd brigadier
pnpm install
pnpm start
```

`pnpm package` makes `out/Brigadier-darwin-arm64/Brigadier.app`, signed ad hoc. Computer use works
only in that build. Brigadier keeps its data in `~/Library/Application Support/Brigadier`; set
`BRIGADIER_DATA` to use another folder.

## License

[MIT](LICENSE). Third-party code and icons are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
