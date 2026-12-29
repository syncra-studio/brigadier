<p align="center">
  <a href="https://brigadier.sh"><img src=".github/assets/icon.png" width="80" height="80" alt="Brigadier icon"></a>
</p>

<h1 align="center">Brigadier</h1>

<p align="center"><strong>Every agent at full power.</strong><br>One chat splits the job between your agents, each in its own worktree.<br><a href="https://brigadier.sh/docs/routing#adversarial-review">Adversarially reviewed</a>, on your own subscriptions and your own computer.</p>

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
    <img src=".github/assets/screenshot.jpg" width="100%" alt="The Brigadier home page. Every agent at full power. Works with Claude Code, Codex, OpenCode and Google Antigravity. Under the words, the app opens on a chat about a launch page for a keyboard.">
  </a>
</p>

Brigadier is an app for your computer that puts a team of AIs to work. You talk to one chat. It plans the job, hands the parts to Claude Code, Codex, OpenCode or Google Antigravity, and brings the work back finished, ready for your OK.

It is free and open source, for Mac, Windows and Linux, with a free native app for iPhone and iPad. The agents are the official ones, unmodified, on the plans, API keys or local models you already have. There is no Brigadier account, no markup and no telemetry.

## What you can hand it

- **Build me a calculator for the van.** Brigadier builds a working tool for that one question, right in the chat. The next one might get a chart, a table or a form.
- **Remember all I said in May.** The chat never ends. Weeks later it still has your rules and corrections word for word.
- **Design a site for the café.** It draws working designs in minutes, side by side. Click around, comment on any spot, then press **Build** on the one you like.
- **Log in as me, do the clicking.** Bring your everyday browser over, sign-ins and all, and agents work on sites as you. Watch, or take over.
- **Check flights every Friday.** Set a schedule once. Brigadier checks by itself and reports back while it is open or in the menu bar.
- **Don't stop at my AI limit.** The chat waits for the reset and carries on, or moves to your next account or agent with all it knew.
- **Fix checkout, then try to break it.** One AI makes the fix. An AI from another company is told to break it, and prove it.

## Your plan goes further

In long chats, Brigadier cost **21% to 52% less** at list price than the plain CLI, the same agent without it, and used **65% to 76% fewer tokens**. It also worked **5% to 50% longer**. Every app answered all 168 memory questions right.

We gave the same 180-message chat to Brigadier, the plain CLI and two rival apps, once per model, at high effort. Each cell is Brigadier / plain CLI:

| Model | Cost at list price | Tokens | Working time, minutes | Work steps right, of 180 |
| --- | --- | --- | --- | --- |
| **Claude Code** (`claude-opus-5-6`) | **$27.91** / $35.48 | **31.4M** / 90.1M | **32.5** / 30.7 | **176** / 178 |
| **Codex** (`gpt-6.2-sol`) | **$6.13** / $12.65 | **28.5M** / 107.9M | **34.4** / 22.9 | **179** / 123 |
| **Antigravity** (`gemini-4-neon`) | **$32.30** / $41.56 | **28.2M** / 119.2M | **137.9** / 131.5 | **180** / 180 |

What to know about these figures:

- Each is one run, so a small gap can be chance.
- Both rival apps cost more and used more tokens than Brigadier on every model. Both finished sooner on Codex, and one did on Claude Code.
- OpenAI's API charges more for a request over 272,000 tokens. At that price Codex would cost $6.13 in Brigadier and $19.48 in the plain CLI. It doesn't apply to a subscription.
- Other work ran on the machine during Brigadier's chats, which may have made it slower.
- A right answer with extra words counts as right, by the same rule for every app.

We also timed the apps themselves on Windows, five times each. One rival app opened a long chat sooner than Brigadier, and the other sent the next message sooner. Both ran fewer processes with five chats open. Both were also ahead at sending a chat's first message and in idle processor use with a chat open, but there the results overlap, so it can be chance. Brigadier's timing is of a later build than its long chats, run alone about 9 hours after the others. The [full report](https://brigadier.sh/benchmarks) names them and has every figure, and the [method](BENCHMARKS.md) says how to run it again.

## What you get

**A team, not a row of tabs**

- **Real orchestration.** One chat plans the job and starts workers on whichever agent fits, each in its own copy of your code. It answers their questions and brings the work back to your branch. Nothing caps how many run at once.
- **A rival checks the work.** Adversarial review is on by default: risky changes and plans go to a model from another company, told to break them. It must quote the exact lines, or its finding is dropped. One review, one fix pass, never a loop.
- **Chats that never end.** When context fills up, the chat renews between turns from its own log. Your rules, corrections and answers stay word for word.
- **Agents that outlive the app.** Every session runs in its own process. Quit, update or crash, and your agents keep working.
- **Usage limits that don't stop the work.** Add several accounts for each agent and see their live usage. At a limit, a chat carries on with your next account or agent, or waits for the reset. Your own rules can bar a model or cap its effort.
- **Overnight.** It asks its questions up front, then works through the night. You wake up to a plain reply: what works, with pictures, and what is left.

**Agents that can use everything you use**

- **A full browser, built for agents.** Bring your daily browser over while it stays open: cookies, history, bookmarks and saved passwords, profile by profile, from Chrome, Arc, Brave, Edge and more. Google sign-ins and Firefox passwords come too. Safari brings its cookies, history and bookmarks, and its passwords from its own export file. On Windows, close that browser first; Chrome there locks its cookies, so few come over.
- **Passkeys and a vault.** Sign in with passkeys, autofill and one-time codes. Agents sign in from the encrypted vault without ever seeing a password, and only you can use a passkey.
- **Fast, quiet computer use.** Agents drive your Mac and Windows apps in the background while your pointer stays yours. Eight clicks and a read of the result take about 1.3 seconds.
- **Real simulators.** Agents boot iOS Simulators and Android emulators, then tap, type and read the screen while you watch live at up to 60 fps. Take over with a click.

**An app you'll want to live in**

- **Spaces.** Give work and side projects a space each, with its own icon and a colour that tints the whole window. Swipe between them, and sort chats into nested folders.
- **Designs before code.** Ask for mockups and see them in the chat. Open them live side by side, comment on one, then press Build.
- **Answers you can use.** Agents build charts, tables, forms and small working tools in the chat, on the spot. When a job needs a sign-in or a setting, a card sets it up there.
- **Schedules.** Have a chat run every hour, every weekday or once a month, and read what it found.
- **An Inbox you can clear.** Snooze a chat until tonight, tomorrow or Monday. It comes back sooner if it needs you.
- **Any chat in its own window.** Open as many windows as you like. Every one shows a change at once.
- **Git built in.** Review, comment on and merge pull requests from GitHub, GitLab and Bitbucket in one place. Nothing commits on its own.
- **An iPhone app that is not a remote.** Answer, approve, comment on diffs, drive the agent's browser and merge pull requests from your phone, end-to-end encrypted.
- **Extensions, added once.** Add a skill or an MCP server once, and every agent has it.
- **Open.** MIT licensed, with GPG-signed releases.

[FEATURES.md](FEATURES.md) lists everything.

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
