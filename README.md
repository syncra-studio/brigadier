<p align="center">
  <a href="https://brigadier.sh"><img src=".github/assets/icon.png" width="128" height="128" alt="Brigadier icon"></a>
</p>

<h1 align="center">Brigadier</h1>

<p align="center"><strong>Command a brigade of coding agents—Claude Code, Codex, OpenCode and Google Antigravity—working in parallel under your own logins.</strong></p>

<p align="center">
  <a href="https://github.com/syncra-studio/brigadier/releases/latest"><img src="https://img.shields.io/badge/release-v1.0.0-black" alt="Release v1.0.0"></a>
  <a href="https://github.com/syncra-studio/brigadier/actions/workflows/ci.yml"><img src="https://github.com/syncra-studio/brigadier/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://brigadier.sh">Website</a> ·
  <a href="https://brigadier.sh/docs">Docs</a> ·
  <a href="https://brigadier.sh/benchmarks">Benchmarks</a> ·
  <a href="FEATURES.md">Every Feature</a> ·
  <a href="#install">Download 1.0.0</a> ·
  <a href="https://apps.apple.com/app/id6840001253">iPhone App</a> ·
  <a href="#verify-a-download">Verify</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <img src=".github/assets/screenshot.png" width="800" alt="An illustration of Brigadier on made-up data: felt mascots in officer's caps around the desktop app, where a chat has merged a worker's branch and waits on the other worker. Beside it, the Changes and Workers panels, and the iPhone app asking to run the tests.">
</p>

One coding agent in a terminal is a start. **Brigadier turns all of your coding CLIs into one coordinated team**—on Mac, Windows, Linux, and a free iPhone companion app.

Bring your existing **Claude Code**, **Codex**, **OpenCode**, and **Google Antigravity** installs (unmodified, on your own subscriptions, API keys, or local models). There is **no Brigadier account, no API markup, and zero telemetry**. Every task runs in its own isolated git worktree, splits big jobs across parallel workers, gets adversarially reviewed by a rival company's model, and keeps running in the background even if you quit, update, or crash the app.

---

## Why developers switch to Brigadier

Vendor apps lock you into one provider. Thin wrappers just put tabs around a terminal. Brigadier gives every agent the full engineering environment it actually needs to finish real work:

### 1. Every top agent, working as one team
Run **Claude Code, Codex, OpenCode, and Google Antigravity** side by side in one workspace. One chat leads the job, spawns parallel **workers** on whichever agent fits best (each in its own copy-on-write git worktree so nothing collides), and merges verified branches back with plain git. Switch a chat to another agent or account mid-way without losing context.

### 2. Rival-company adversarial review, on by default
Never rely on an agent grading its own homework. Risky worker changes (build/dependency edits, removed tests, large diffs, auth/security/billing changes) and plans are automatically sent to a model from **another company** (Anthropic, OpenAI, or Google) tasked with breaking them using real commands and exact line quotes. One review, one fix pass, never an infinite loop.

### 3. Chats that never hit a wall—or die with the app
Every chat lives in its own detached background process: quit, update, or crash Brigadier and your agents keep shipping. When context fills up, Brigadier renews **silently** between turns from a deterministic hand-off built straight from your session log—preserving your rules, corrections, card answers, recent work, and live workboard with **zero LLM summary drift** and **never cutting a running turn**. In 180-turn runs against the plain CLIs as they ship, Brigadier is **faster and cheaper** on every model—**up to 10% faster**, **27% to 69% lower cost** at list price, **66% to 77% fewer tokens**, and **168 of 168 facts recalled from memory** with 0 invented. [See every figure →](https://brigadier.sh/benchmarks)

### 4. A built-in browser that's already signed in + encrypted Brigadier Vault
Stop signing in for your agents. Import profiles **live without quitting** from Safari, Firefox, Chrome, Arc, Brave, Edge, and more (cookies, history, bookmarks, and saved passwords). Store logins and 2FA codes in encrypted **Brigadier Vault** (AES-256-GCM sealed by Keychain, DPAPI, or Secret Service with Touch ID): agents sign in **by reference without ever seeing a plaintext password**. Watch live narration, hand tabs over in one click, take over anytime, or drive the tab from your phone.

### 5. Real iOS simulators & Android emulators, driven by your agents
Agents boot real iOS simulators and Android emulators, install your build, tap, type, swipe, and read the UI tree in **about 38 ms** (about 29× faster than Android's own tool), proving every action on screen while you watch live at up to 60 fps in the real device body. Click or drag in **Point mode** to drop cropped, named UI elements straight into your prompt. Android sets up in **about 4 minutes** with one click—no Android Studio, no JDK.

### 6. Background computer use that never steals your mouse
Need an agent to test a native Mac or Windows app? Brigadier drives apps through **background lanes and accessibility trees** (about 370 tokens vs. 1.9k–4.2k for screenshots; 8 clicks + read in about 1.3 s). Your cursor stays yours, your own typing pauses the agent automatically, one chat drives at a time, and password fields stay off limits.

### 7. Interactive replies (A2UI) & quick inline mockups
Agents don't just dump walls of markdown. When structured input or data exploration beats plain text, agents embed **interactive forms, searchable/sortable tables, SVG charts, stat grids, and sliders** directly inside chat threads on desktop and iPhone. When exploring a new screen or redesign, type `/mockup` to compare **1 to 6 fast HTML, live localhost preview, or image options inline**—open them live in a Compare tab, drop numbered annotations directly on any option, and click **Build** to hand the winner to your agent.

### 8. Quota-aware routing & multi-account failover
Sign in to multiple Claude Code, Codex, and Google Antigravity accounts with live 5-hour and weekly usage in Settings › Usage and on the model button. Configure ordered model lists per job (*Write code, Debug & codebase research, Web research, Drive apps & quick actions, Review, Images*, plus your own custom jobs) with **Auto** effort (letting the lead scale effort per task) or pinned effort, live sync into running chats, and automatic failover to the first model and account with room—plus choose what happens **at a usage limit** so running chats move to another account or agent instead of stalling.

### 9. Hand it the night—or command it from your iPhone
- **Overnight:** Answer every clarifying question up front, press *Start night*, and walk away. Brigadier runs at Full access, answers its own workers, waits out usage limits, verifies every result with adversarial review, and leaves a **Good morning** card with proof of what shipped.
- **Brigadier for iPhone (free):** Not a toy remote—swipe between colour-tinted Spaces and folders, read Overnight Morning summaries, start chats, switch local checkout branches, watch workers live, stream live iOS simulators and Android emulators with touch input, follow running tasks on Lock Screen and Dynamic Island Live Activities, dictate on-device, hide question and approval cards while scrolling, drive full-screen rotatable browser tabs (with live audio) and mockups, type in its terminal, interact with A2UI widgets, comment on diff lines, and merge GitHub, GitLab, or Bitbucket pull requests from anywhere. End-to-end encrypted over Wi-Fi, Brigadier's relay (free up to 150 MB a month, or no limit with the optional Brigadier Unlimited subscription), or Tailscale.

---

## Benchmarks

**Faster and cheaper than the plain CLI.** One 180-turn run per model against each unmodified CLI as it ships, with every prompt, transcript, and score saved and reproducible ([full report](https://brigadier.sh/benchmarks) · [methodology](BENCHMARKS.md)):

| Model | Working time (Brigadier vs plain) | List-price cost | Tokens | Recall from memory | Invented |
| --- | --- | --- | --- | --- | --- |
| **Claude Code** (`claude-opus-5-5`) | **31.1 min** vs 34.8 min (**10% faster**) | **$20.20** vs $27.88 (**28% lower**) | **29.9M** vs 87.8M (**66% fewer**) | **56/56** vs 56/56 | **0** vs 0 |
| **Codex** (`gpt-6.2-sol`) | **32.5 min** vs 44.2 min* | **$6.01** vs at least $19.21 (**69% lower**) | **29.2M** vs 103.4M (**72% fewer**) | **56/56** vs 54/56 | **0** vs 2 |
| **Antigravity** (`gemini-4-neon`) | **88.2 min** vs 93.8 min (**6% faster**) | **$33.44** vs $45.66 (**27% lower**) | **25.6M** vs 113.4M (**77% fewer**) | **56/56** vs 56/56 | **0** vs 0 |

*Plain Codex restarts a fresh `codex exec` process for each message and omits cache-write counts (making its cost a floor); Claude Code and Antigravity run one continuous CLI process timed on identical working time. Every figure comes straight from the saved run files—nothing typed by hand.*

---

## Everything in the box

| Area | What you get |
| --- | --- |
| **Multi-agent brigade** | Parallel workers on Claude Code, Codex, OpenCode & Google Antigravity; fast CoW worktrees; cross-agent messaging; disk-verified checks (`PASSED` / `STALE` / `FAILED`); adversarial cross-company review |
| **Browser & Vault** | Built-in agent browser with live import (no quitting) from Safari, Firefox & Chromium browsers; encrypted Brigadier Vault with Touch ID, password-manager CSV/JSON import, TOTP & zero-leak agent sign-in; one-click handoffs, Screenshot & Element Pick (with React, Vue & Svelte component + `file:line` detection) |
| **Devices & desktop** | Shared pool of agent-driven iOS simulators (Apple silicon) & Android emulators (Mac/Win/Linux) with per-chat leases, live views at up to 60 fps, real device frames & Point mode; background computer use on Mac & Windows |
| **Rich chat & UI** | A workers strip above the message box & summary and plan cards in the side panel; interactive A2UI replies (forms, tables, charts, sliders); inline HTML, localhost preview & image mockups with Annotate pins; Mermaid diagrams; offline 25-language voice dictation; queue & steer; fork, rewind & Redo; instant `⌘K` search across archived chats |
| **Routing & extensions** | Quota-aware job routing & custom jobs; multi-account usage meters & opt-in limit failover; one **Extensions** sheet with built-in Voice, Computer Use, Simulators & Phone Connections + one shared library of Skills & MCP servers |
| **Git, PRs & workspace** | Multi-account **GitHub, GitLab & Bitbucket** PR/MR inbox (review, comment, merge, 1-click *Fix*); fresh-base worktrees (with optional *Include uncommitted changes*) & local checkout branch switching; turn-by-turn diff comments; integrated agent-readable terminals, project notes (with image chips, in the Library) & PDF viewer; zero-trace chat delete |
| **Mobile & privacy** | Free end-to-end encrypted iPhone & iPad app with live simulator streaming & Live Activities (Wi-Fi, relay free up to 150 MB a month or unlimited by subscription, Tailscale); 100% local execution; no account; no telemetry; MIT license; GPG-signed releases |

**[Read the full breakdown in FEATURES.md →](FEATURES.md)**

---

## Install

Download **1.0.0** from the [latest release](https://github.com/syncra-studio/brigadier/releases/latest):

- **Mac** (macOS 13 Ventura or later, signed and notarized):
  [Apple silicon](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-arm64.dmg) ·
  [Intel](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-x64.dmg) ·
  or `brew install --cask syncra-studio/tap/brigadier`
- **Windows** (x64):
  [Brigadier-Setup.exe](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier-Setup.exe)
  *(Not code-signed yet: if SmartScreen warns you, choose **More info** → **Run anyway**.)*
- **Linux** (x64):
  [AppImage](https://github.com/syncra-studio/brigadier/releases/latest/download/Brigadier.AppImage) ·
  [.deb](https://github.com/syncra-studio/brigadier/releases/latest/download/brigadier_amd64.deb) ·
  [.rpm](https://github.com/syncra-studio/brigadier/releases/latest/download/brigadier.x86_64.rpm)
- **iPhone & iPad** (free companion app):
  [Download on the App Store](https://apps.apple.com/app/id6840001253)

Computer use is available on Mac and Windows. To check a download's signature, see [Verify a download](#verify-a-download).

### Build from source

You need:

- a Mac with Apple silicon;
- Apple's command line tools: `xcode-select --install`;
- [rustup](https://rustup.rs), [Node.js](https://nodejs.org) and [pnpm](https://pnpm.io), at the
  versions pinned in `rust-toolchain.toml`, `.node-version` and `package.json`;
- at least one agent from [Supported agents](#supported-agents) (Brigadier's setup can install it for you);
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

| Agent | Models & accounts |
| --- | --- |
| [Claude Code](https://code.claude.com/docs) | Claude · multiple accounts with live 5-hour and weekly usage |
| [Codex](https://developers.openai.com/codex/cli) | OpenAI · multiple accounts or API keys with live usage |
| [OpenCode](https://opencode.ai/docs) | Built-in free models, OpenCode Zen or Go, any provider API key, and local models (ollama, LM Studio, vLLM) with no sign-in |
| [Google Antigravity](https://antigravity.google) | Gemini, Claude and OpenAI models over ACP (`agy`) · multiple accounts or `GEMINI_API_KEY` with per-pool usage |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how to build, check and send a change;
[ARCHITECTURE.md](ARCHITECTURE.md) says where code goes.

## Community and support

- **Bugs and ideas:** [open an issue](https://github.com/syncra-studio/brigadier/issues/new/choose),
  or use **Send feedback** in the app (point at the spot, mark up a screenshot, and review included logs before posting).
- **Security problems:** privately, as [SECURITY.md](SECURITY.md) says.
- **Conduct:** everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[MIT](LICENSE). Third-party code and icons are listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
