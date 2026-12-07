# Brigadier's features

Everything Brigadier does, on Mac, Windows and Linux, with a free iPhone app on top. Each section links
to its page in the [docs](https://brigadier.sh/docs); [every feature, per system](https://brigadier.sh/docs/features)
says where each one runs.

- [The brigade](#the-brigade)
- [Proof, not claims](#proof-not-claims)
- [Brigadier for iPhone](#brigadier-for-iphone)
- [Sessions that never end](#sessions-that-never-end)
- [Routing and usage limits](#routing-and-usage-limits)
- [A browser your agents drive](#a-browser-your-agents-drive)
- [Computer use](#computer-use)
- [Simulators](#simulators)
- [Mockups](#mockups)
- [Overnight](#overnight)
- [Pull requests and git](#pull-requests-and-git)
- [Plugins](#plugins)
- [Terminal, notes and files](#terminal-notes-and-files)
- [The chat](#the-chat)
- [Your agents, your sign-ins](#your-agents-your-sign-ins)

## The brigade

One session, a whole brigade. Big jobs split into **workers** on any of your coding agents, each in its
own git worktree off the session's branch, so they never get in each other's way. The lead does small
jobs itself and hands out the long or parallel parts, then brings the work back to your branch with
plain git. [Workers](https://brigadier.sh/docs/workers) · [Sessions](https://brigadier.sh/docs/sessions)

- Workers can start workers of their own, four layers deep by default, and Workers starting workers
  sets 1 to 8. Nothing caps how many run at once.
- Open any worker, read it live, and message it. A worker's question goes to the lead, which answers it
  or asks you.
- Workers sit in the session's rail, never in your sidebar. Archive a session and its finished workers
  go with it.
- Sessions message each other across agents, and search and read past sessions.
- Each worker's result carries its branch, commits, diff stat and last test or build, read from git, not
  just what the worker says.
- A worker at its usage limit goes on at the reset, or once a usage reading shows its window renewed,
  never on a guess. The lead's message to it waits in line, and its row shows each run as it went.

## Proof, not claims

Reviewed by a rival company. Agents can sound sure and be wrong, so Brigadier checks.
**Adversarial review is on by default**: a
worker's risky changes go to a reviewer on **another company's model than the author's**, told to break
them with a command and its output, or an input and the wrong result. In testing it caught 24 of 24
planted bugs. [Adversarial review](https://brigadier.sh/docs/routing#adversarial-review) ·
[Review](https://brigadier.sh/docs/review)

- Risky means build or dependency files, removed tests, large changes, many tries, or a change a quick
  look finds sensitive: sign-in, secrets, permissions, money, user data.
- Claude Code's plans are reviewed before they're built, whenever a reviewer from another company has
  room.
- One review per job, at most five findings each with the line and failure it rests on, and one fix
  pass, never a loop; small changes go through without one, and each result says why, with the
  review's time and cost.
- Review a turn's exact diff with Last turn, comment on lines, and send the comments back. Every
  command shows as a row with its real output.

## Brigadier for iPhone

The best phone app of any of them. [Brigadier for iPhone](https://apps.apple.com/app/id6840001253) is
not a remote: it's everything you need from your desk, in your pocket, and it's free. Watch the agent's
browser tab live and take it over, type in its terminal, comment on diff lines and merge the pull
request, end-to-end encrypted. [Mobile](https://brigadier.sh/docs/mobile) ·
[Connections and relay](https://brigadier.sh/docs/connections)

- Start a session in a new worktree, your checkout or an existing one; type or dictate the task, and
  follow its workers live.
- Queue, steer, fork and rewind; answer questions and approvals as cards; move a chat to another agent.
- Review the last turn's diff file by file and comment on lines. Review, approve, comment on and merge
  pull requests from the inbox, or open one from a session.
- Drive the agent's own browser tab, type into its terminal, read files and PDFs, and pick a mockup.
- Notifications when a session needs you, is done or stopped with an error, sealed so Apple and the
  relay never read them.
- Pair with a QR code. On your Wi-Fi it connects directly; away from home, through the free relay or
  your own Tailscale, end-to-end encrypted. The relay holds no session keys.
- The phone's own key authenticates it and signs every risky command, such as a shell command or Full
  access. Face ID can lock the app, and revoking the phone takes it all away. Pair several computers and switch between them.
- Messages typed while the computer is out of reach wait and go in order once it's back. On iPad too.

## Sessions that never end

A chat never hits a context wall, and does it better than any of them. When it fills up, Brigadier
compacts the context between turns, never in the middle of one, and every few rounds carries the work
on in a fresh conversation built from a hand-off note: on Claude Code and Codex every fourth round, on
OpenCode, whose own compaction keeps too little, every time, and sooner wherever compacting frees too
little room. The note keeps pointers to everything, not summaries of summaries: your first message,
your newest ones, the branch and its commits, and every worker's result. **The fresh conversation
goes back to your exact words, not a summary of them.** In the thread, that's one line: Context
optimized.
[Never-ending sessions](https://brigadier.sh/docs/never-ending)

- Every session runs in its own process, outside the app. Quitting, updating or a crash leaves your
  agents working; open the app again and every session is where it got to.
- The lead and every worker renew the same way, and a chat whose agent lost its saved conversation
  renews from the hand-off instead of carrying on in an empty one.
- A chat stopped at a usage limit with a reset time carries on by itself a minute after the reset,
  once Brigadier knows where it stopped. Workers and nights carry on through their own paths.
- Keep the computer awake while agents work, on by default.

## Routing and usage limits

The right model for every job. Write code, Look into the codebase, Research the web, Plan and
orchestrate, Quick actions, Review and Images each get their own ordered list of agent, model and
effort, and you can add jobs of your own. **Brigadier picks the model and account by quota**, by what's
left on their 5-hour and weekly windows: a worker
takes the first entry with an account that has room and falls through to the next, even on another
agent, the moment one runs out. [Routing](https://brigadier.sh/docs/routing) ·
[Agents and accounts](https://brigadier.sh/docs/agents)

- **Never stuck at a limit.** A chat at its usage limit moves to your next Claude Code or Codex account
  with room by itself, in the same conversation, in seconds, told not to redo what it already did.
  Once every account is full, it waits for the reset or moves to the next agent in Routing, your choice. A move skips any
  account whose window is already full, and the thread marks it with a divider.
- Several accounts each for Claude Code and Codex, with every 5-hour and weekly window at a glance
  and the tightest one at the foot of the sidebar.
- **Your results:** per job and per model, how much work was merged and kept, read from git so it
  never goes stale.
- Rules every launch obeys: never use a model, never go above an effort.
- A wrong result retries smart: one effort up, then the job's next model, at most two steps before
  you decide. A whole job out of quota holds the worker and asks you, never silently.
- Images go only to models that make images, in your order. Switch a running chat to another agent or
  model and it carries on from a hand-off.

## A browser your agents drive

An agent in your browser, done better: like Claude in Chrome, only better. Every session has a
built-in browser, and every agent you run uses it. Agents open your dev server, click, type, and read
the console and the network requests, in tabs of their own behind yours that never touch the browser
you browse in, while you watch, stop them, take over, or drive their tabs from your phone. [Browser](https://brigadier.sh/docs/browser)

- **Already signed in.** Import your browser profiles from 10+ browsers, Safari, Chrome, Arc, Brave,
  Edge, Vivaldi, Opera and other Chromium browsers: their cookies and site data come across,
  decrypted on your computer with your system's own key store, so agent tabs open signed in and your
  agents don't ask you to sign in again. Each profile stays its own profile. Current Chrome on
  Windows locks its cookies to itself, so an import from it brings few or none.
- Agents read a page as text with every control named, so they rarely need a screenshot.
- Fast: each action waits for the page's own activity to settle, not a fixed time. A click that loads
  nothing takes about a quarter of a second; one that loads a page or starts requests waits for them.
- **Screenshot** puts the visible area or the whole page into the chat, or copies it. **Pick** outlines
  what you hover: click an element or drag a box and add a note. Each pick sends an outlined crop; an
  element adds its selector, text, size and styles, a box its size and place on the page. In an open
  chat it's a numbered tile; on Home it goes into the draft. Password fields are painted out of every
  picture.
- At Ask and Auto, paying, sending, deleting and signing in ask you first. Password fields stay closed
  at every level: at a sign-in or a captcha the agent hands the tab to you.
- Give an agent one of your tabs, or take one back. Each agent's tabs sit in a group with its name on
  its own colour.
- DevTools and device sizes from iPhone SE to desktop.
- Agents start your dev server on a free port and show you the page with `brigadier show`.

## Computer use

Faster and quieter than the rest. Agents use the other apps on your Mac or Windows PC, from any of your
agents, **in the background**. They read each app through its accessibility tree, taking a screenshot
only when a window reads empty or is visual: your pointer never moves, the window you're in usually
keeps focus, and your own input pauses it, so while you're using an app the agent waits for you.
Eight clicks and a read of the result take 1.3 s, and a read costs about 370 tokens where a screenshot
costs 1.9k to 4.2k. [Computer use](https://brigadier.sh/docs/computer-use)

- On Windows it works in the background too, which an agent vendor's own computer use there can't.
- Brigadier picks the quietest lane per window: the page, the accessibility tree, and the front only
  when a step truly needs it, which is asked once per chat and app.
- Up to 32 steps in one command, each reported as done, sent or not sent.
- Works in any browser too, though agents are told Brigadier's browser is faster for web pages and
  leaves your own browsers alone.
- One session drives the computer at a time, first come, first served, so agents never fight over your
  apps.
- Never types into a password field. Brigadier itself and macOS security prompts are off limits at
  every level.
- A live row in the chat and the menu bar (the tray on Windows) show Using your computer, with Stop.
  Off until you turn it on.

## Simulators

Real devices, your agents at the wheel. Agents boot iOS simulators and Android emulators, install the
app, tap, type, swipe, open links, read the screen as a list of elements and read the logs, up to 32
steps in one command. You watch live at around 60 fps and take over with a click: the agent waits,
then carries on. [Simulators](https://brigadier.sh/docs/simulators)

- A reader on the device returns the screen in 38 ms, 29× faster than Android's own tool. Actions
  settle on the device's own frames, so a tap takes about a second, and each one ends Done only when its
  effect is read back: the text in the field, the content moved, the words expected on screen.
- **Point mode** (⇧⌘P), on a live device in a chat's tab or Devices panel: hover outlines an
  element; click or drag and a numbered, cropped screenshot goes into your message with the
  element's label, role and frame.
- Each device in the panel, picture in picture over the chat, a tab, or a window of its own, in its real
  model's body, from your own Xcode or the emulator's skin, with buttons that press. Fit, Point accurate
  (⇧⌘1) and Pixel accurate (⇧⌘2), Home, Rotate, Screenshot, Record and Logs in every view; agents can
  place a view themselves.
- Buttons and gestures (lock, volume, shake, app switcher, pinch, twist, a swipe up to go home), and
  device conditions read back from the device: Face ID or a fingerprint, location and routes, text size,
  battery, signal, airplane mode, calls and SMS, each where the platform has it.
- Developer tools: drop an .app or .apk on a view to install and start it, and grant, revoke or reset an
  app's permissions.
- Each project keeps its own devices; removing a project deletes the emulators Brigadier made for it.
- Android sets up with one Install button in about 4 minutes: no Android Studio, no JDK.
- Works with every agent you run in Brigadier. iOS needs an Apple silicon Mac with Xcode; Android runs
  on Mac, Windows and Linux.

## Mockups

Mockups before the big change. Before a new screen or a redesign, the lead offers a mockup first,
never for a small fix. You get variants, A, B
and C, as live pages built from your project's own components, each one you can click through.
[Mockups](https://brigadier.sh/docs/mockups)

- Pin notes on a variant and only that one is drawn again; ask for More like B.
- Use the one you like and it's built into the app, then reviewed, each finding shown as Fixed or
  Rejected.
- Drive it from the phone too.

## Overnight

Give it the night. The session asks every question up front; press Start night and walk away. It works
on at Full access, answers its own workers and waits out usage limits. In the morning a Good morning
card shows what's done, each with its proof, what's left and why, and what it decided for you, which you
can change. [Overnight](https://brigadier.sh/docs/overnight)

- Nothing counts as done without a reviewer's proof: a clean review of the commit your branch is at,
  or every finding answered with a fix committed after it.
- Review the whole night's changes in one click.
- Keeps working with the lid closed on Mac, Windows or Linux, when you turn that on.
- It won't run a night in a folder you haven't trusted.

## Pull requests and git

Open a pull request from the Changes card: the branch is pushed for you, and a checkbox commits your
local changes first. Review and merge GitHub pull requests from one inbox, and press Fix to hand
comments, failed checks or conflicts to an agent. [Pull requests](https://brigadier.sh/docs/pull-requests) ·
[Projects and git](https://brigadier.sh/docs/git)

- Several GitHub accounts through `gh`, one chosen per project. Each project also keeps where new chats
  work (a new worktree, your checkout or an existing one) and its default model.
- Attach a pull request to a session. Branches you've published are fetched in the background.
- New worktrees get the env files you pick, and in a trusted project your setup script runs before the
  first turn.
- Nothing commits on its own: every git step is yours to click or ask for.

## Plugins

Add it once, every agent has it. Your skills, MCP servers and plugins live in one library; install one
once and every agent gets it in new sessions. [Plugins](https://brigadier.sh/docs/plugins)

- On Claude Code and Codex, everything goes through the brigadier relay: one way in, and agents found
  the right tool 24 of 24 times.
- Workers start lean and pull in a skill or MCP tool only when the job needs it.
- Most servers that need a sign-in sign in once, in Brigadier, and every session uses it; one that
  refuses Brigadier's sign-in signs in through the agent. Keys stay in your system's secret store.
- Brings in the skills and MCP servers your agents already have. Browse the MCP Registry and skills.sh
  in the app.

## Terminal, notes and files

- **Terminal.** Terminal tabs in every session that agents can list, read and open, so a dev server's
  output is something they can check. [Terminal](https://brigadier.sh/docs/terminal)
- **Notes.** Markdown notes per project. @-mention one and the agent reads it, or open a chat beside a
  note and watch it edit the note live.
  [Notes](https://brigadier.sh/docs/notes)
- **Files.** A file tree and viewer; a PDF an agent names opens in place.

## The chat

[The message box](https://brigadier.sh/docs/composer) · [Fork, rewind and switch](https://brigadier.sh/docs/fork-rewind) ·
[Shortcuts](https://brigadier.sh/docs/shortcuts)

- **Queue or steer.** Enter queues a message while the agent works; ⌘Enter (Ctrl+Enter) steers it into
  the running turn. Edit, reorder or delete what's queued.
- **Fork and rewind.** Fork from any answer into a new worktree with the files as they were then, where
  Brigadier recorded them, or onto another agent. Edit an earlier message to rewind, and keep your
  files or undo the agent's changes Brigadier recorded, with Redo to put them back. A rewind also stops
  the workers its dropped turns started.
- **Switch agents.** Move a chat to another agent mid-way; it carries on from a hand-off.
- **Dictate.** Press the mic and talk. The voice model runs on your computer, offline, in 25 languages.
  [Voice](https://brigadier.sh/docs/voice)
- **@mentions and attachments.** Files, folders, sessions, workers, tabs, notes and plugins; images,
  files and long pastes.
- **The / menu and !** Commands, skills, MCP prompts and tools; start a message with ! to run it in the
  shell.
- **Diagrams.** Mermaid blocks draw as diagrams, on the computer and the phone.
- **Search, pin, archive.** ⌘K (Ctrl+K) searches every session's titles and messages, archived ones
  too.
- **Background sessions.** Start a task in the background with ⌘⌥Enter (Ctrl+Alt+Enter) and stay where
  you are.
- **Notifications.** A question, an approval, a mockup to pick, done, an error or a usage limit, with a
  badge for the sessions that need you. [Notifications](https://brigadier.sh/docs/notifications)
- **Feedback.** Send Feedback in the sidebar files a GitHub issue under your own account, or comments
  on a matching one.

## Your agents, your sign-ins

Brigadier runs the official coding CLIs, unmodified, under your own sign-ins: Claude Code, Codex and
OpenCode. OpenCode runs on your OpenCode subscription from its console (OpenCode Go or Zen), on any
provider you give it a key for, or on local models through ollama, LM Studio or vLLM with no sign-in.
[Agents](https://brigadier.sh/docs/agents) · [Permissions](https://brigadier.sh/docs/permissions) ·
[Privacy](https://brigadier.sh/docs/privacy)

- Setup installs a missing agent with its vendor's own installer and signs it in with its own sign-in,
  so no credential is copied.
- Sessions keep your CLAUDE.md or AGENTS.md and project settings, and reach your skills and MCP
  servers through Brigadier's library.
- Ask, Auto or Full access per session, mapped to each CLI's own modes; a project marked untrusted
  runs at Ask.
- Runs locally. No Brigadier account, no telemetry, and Brigadier's servers never see your code.
- Free and MIT. Brigadier checks for updates every hour; one pill holds them with your agents' own, an
  update downloads in the background and lands on Restart to update, with sessions still running.
  Every release ships GPG-signed checksums.
