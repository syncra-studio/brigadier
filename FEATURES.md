# Brigadier's features

Everything Brigadier does, on Mac, Windows and Linux, with a free iPhone app on top. Each section links
to its page in the [docs](https://brigadier.sh/docs); [every feature, per system](https://brigadier.sh/docs/features)
says where each one runs, and [benchmarks](https://brigadier.sh/benchmarks) shows the same 180-message chat in Brigadier, the plain CLIs and two rival apps.

- [The brigade](#the-brigade)
- [Proof, not claims](#proof-not-claims)
- [Brigadier for iPhone](#brigadier-for-iphone)
- [Sessions that never end](#sessions-that-never-end)
- [Routing and usage limits](#routing-and-usage-limits)
- [A browser your agents drive & Brigadier Vault](#a-browser-your-agents-drive--brigadier-vault)
- [Computer use](#computer-use)
- [Simulators](#simulators)
- [Mockups](#mockups)
- [Overnight](#overnight)
- [Scheduled](#scheduled)
- [Pull requests and git](#pull-requests-and-git)
- [Plugins](#plugins)
- [Terminal, notes and files](#terminal-notes-and-files)
- [Spaces, windows and many repos](#spaces-windows-and-many-repos)
- [The chat](#the-chat)
- [Your agents, your sign-ins](#your-agents-your-sign-ins)

## The brigade

One session, a whole brigade. Big jobs split into **workers** on any of your coding agents, each in its
own git worktree off the session's branch, so they never get in each other's way. The lead writes code
itself, and hands out parts that can run side by side, jobs you gave another model and whatever you ask
it to, then brings the work back to your branch with plain git. [Workers](https://brigadier.sh/docs/workers) · [Sessions](https://brigadier.sh/docs/sessions)

- Only the lead starts workers and reviews. Lead, workers and reviewers all use their own subagents, for
  code too. Nothing caps how many run at once.
- Open any worker, read it live, and message it. A worker's question goes to the lead, which answers it
  or asks you.
- Workers and subagents live together in one **Agents** tab with a filterable left rail (`All`,
  `Workers`, `Subagents`) and live view, never in your sidebar. Active workers, subagents, background
  tasks, watches and reviews sit together in the workers strip above the composer; the chat's summary
  is a card pinned beside it, shown or hidden with the **Summary** button. Archive a session and its
  finished workers go with it.
- Sessions message each other across agents, and search and read past sessions.
- Each worker's result carries Brigadier's verified record first—how it ended, disk-verified check status
  (`PASSED`, `STALE`, `FAILED`, `UNVERIFIED`), branch, commits, diff stat, merge state and review—followed
  by the worker's own summary.
- New worktrees use copy-on-write build sharing where supported (APFS on Mac, `FICLONE` on Linux, ReFS on
  Windows), and on macOS a new worker can reuse a finished, clean, merged sibling's worktree.
- A worker at its usage limit goes on at the reset, or once a usage reading shows its window renewed,
  never on a guess. The lead's message to it waits in line, and its row shows each run as it went.

## Proof, not claims

Reviewed by a rival company. Agents can sound sure and be wrong, so Brigadier checks.
**Adversarial review is on by default**: a
worker's risky changes go to a reviewer on **another company's model than the author's**, told to break
them with a command and its output, or an input and the wrong result.
[Adversarial review](https://brigadier.sh/docs/routing#adversarial-review) ·
[Review](https://brigadier.sh/docs/review)

- Risky means build or dependency files, removed tests, large changes, many tries, or a change a quick
  look finds sensitive: sign-in, secrets, permissions, money, user data.
- Claude Code's plans are reviewed before they're built, whenever a reviewer from another company has
  room.
- One review per job: reviewers must quote the exact lines they cite (findings whose quote isn't in the
  file are dropped), and the author answers each one Fixed, Rejected or Accepted in one fix pass, never a
  loop. Small changes go through without one, and each result says why, with the review's time and cost.
- Review a turn's exact diff with Last turn, comment on lines, and send the comments back. Every
  command shows as a row with its real output.

## Brigadier for iPhone

The best phone app of any of them. [Brigadier for iPhone](https://apps.apple.com/app/id6840001253) is
not a remote: it's everything you need from your desk, in your pocket, and it's free. Watch the agent's
browser tab live and take it over, type in its terminal, comment on diff lines and merge the pull
request, end-to-end encrypted. [Mobile](https://brigadier.sh/docs/mobile) ·
[Connections and relay](https://brigadier.sh/docs/connections)

- Swipe between colour-tinted **Spaces** with your projects and chats. Start a chat in a new worktree, your checkout (switching its branch directly from the Local
  checkout pill) or an existing one; pick models, effort, Fast mode and accounts from the native iOS
  model sheet; type with the same / and @ menus as on the computer, paste clipboard images, or dictate on-device
  with Apple Speech, and follow workers live.
- Watch and drive live iOS Simulators and Android emulators directly on your phone (up to 60 fps H.264 with
  touch and keyboard input), and follow every running chat of a computer in one Live Activity on the
  **Lock Screen** and in the **Dynamic Island**.
- Queue, steer, fork and rewind; answer questions, approvals (with a **Hide** bar above the composer
  that keeps in-progress answers intact while scrolling) and forms an agent draws; pin chats to
  the top **Pinned** section, by projects or by chats; move a chat to another agent.
- Review the last turn's diff file by file and comment on lines. Review, approve, comment on and merge
  **GitHub, GitLab and Bitbucket** pull/merge requests from the inbox, or open one from a session.
- Tap the **Tabs** header button to switch between full-screen rotatable live browser tabs (with
  live browser audio, collapsible controls, native zoom/fit and Trackpad/Touch modes), Terminal, Background, Plan, Pull
  requests, Sources, Find in chat and Send feedback; use, comment on and build live designs; read files
  and PDFs in place.
- Rich encrypted push notifications with project name and question, approval or reply previews when a
  session needs you, is done or stopped with an error, sealed so Apple and the relay never read them.
  A Live Activity's chat titles and short status lines on the Lock Screen go through the relay to Apple: Apple gives no way to seal them.
- Run the night from your phone: start Overnight, answer its questions and say you're back. Pause, resume
  or end a worker, or all of them at once. Change a session's permission level; Full access asks first.
- Set up from the phone: install, update and sign in to agents on the computer, with the one-time code
  shown on the phone, and add, switch, rename or remove accounts. Add a project or clone a repository by
  browsing the computer's folders. Create a pull request, with its branch, title and message shown first.
- Read and edit a project's notes. Change project settings and most of Settings (General, Notifications,
  Permissions, Git, Computer use, Browser, Vault). See the computer's usage and switch Keep awake.
- Pair with a QR code or a 16-character code. On your Wi-Fi it connects directly; away from home, through
  the free relay or your own Tailscale, end-to-end encrypted. The relay holds no session keys. It carries 150 MB a month per computer free, then
  pauses until the next month; Wi-Fi and Tailscale go on. Brigadier Unlimited, a monthly subscription coming to the
  iPhone app, lifts that limit for up to 3 computers paired with that iPhone.
- The phone's own key authenticates it and signs every risky command, such as a shell command or Full
  access. Face ID can lock the app, and revoking the phone takes it all away. Pair several computers and switch between them.
- Away from home the phone also connects straight to your computer where the network allows, the relay
  only introducing the two. The part of Brigadier that answers the phone runs confined by the system
  (the macOS sandbox, Linux Landlock, a Windows AppContainer), and the relay logs nothing about who
  connects.
- Messages typed while the computer is out of reach wait and go in order once it's back. On iPad too.

## Sessions that never end

A chat never hits a context wall, and does it better than any of them. When context fills up (120k tokens
or 60% of a smaller window, 85k at a clean lull with at least 60k growth after a renewal, or 60k after roughly an hour idle), Brigadier renews
on your next message in a fresh conversation built from a **deterministic hand-off** rendered
straight from Brigadier's session log—never cutting a running turn, with no LLM summary turn. One thin line
in the chat shows where, and pointing at it says that nothing is lost. **Your rules, corrections, card answers, recent conversation text with tool
receipts, and a live workboard snapshot stay verbatim across every hand-off.** In one 180-message chat per model against the plain CLIs as they ship, Brigadier **cost 21% to 52% less** at list price (Claude Code 21%, Codex 52%, Antigravity 22%) and used 65% to 76% fewer tokens (Claude Code 65%, Codex 74%, Antigravity 76%). It worked 5% to 50% longer (Claude Code 6%, Codex 50%, Antigravity 5%). Both answered all 168 memory questions right, with none made up.
[Never-ending sessions](https://brigadier.sh/docs/never-ending) · [Benchmarks](https://brigadier.sh/benchmarks)

- Every session runs in its own process, outside the app. Quitting, updating or a crash leaves your
  agents working; open the app again and every session is where it got to, and idle Linux hosts migrate
  cleanly on updates.
- The lead and every worker renew the same way, and manual switches, usage-limit moves, forks and
  lost-resume recoveries all use the same deterministic hand-off.
- A chat stopped at a usage limit with a reset time carries on by itself a minute after the reset,
  once Brigadier knows where it stopped. Workers and nights carry on through their own paths.
- Keep the computer awake while agents work, on by default.

## Routing and usage limits

The right model for every job. **Settings › Routing** lists Write code, Investigate & solve, Quick actions, Plan &
orchestrate, Review, Images and your own jobs, each with its models in order. Set the order yourself, each model on
**Auto** or a pinned effort, or press **Let Brigadier pick** on a job to rank the models your plans cover by public
benchmarks that fit it; **Use my order** brings yours back. A company's models are picked through its own agent when
you have it, and Quick actions compares each agent's fast model by its computer use score. New and already-running leads pick up every change live. Accounts are
picked by what's left on their 5-hour and weekly windows: a worker takes the first model with an account that has room
and falls through to the next, even on another agent, the moment one runs out. [Routing](https://brigadier.sh/docs/routing) ·
[Agents and accounts](https://brigadier.sh/docs/agents)

- **Better models, told once.** A job Brigadier picks for moves only to a model rated clearly higher, or when its own
  can't be used any more, and the page says so with **Switch back**. An order of yours never changes by itself: a clearly
  better model is offered once, to use or turn down. Work already running keeps its model.
- **Choose what happens at a usage limit.** Under **Settings › Providers › At a usage limit**, chats wait for the reset by default and carry on by themselves, or move to
  your other accounts, or other accounts then the next agent in Routing.
- Several accounts each for Claude Code, Codex and Google Antigravity, with account source badges
  (**Default CLI**, **Managed**, **Linked folder**) and every 5-hour and weekly window at a glance.
- A wrong result retries smart: one effort up, then the job's next model, at most two steps before
  you decide. A whole job out of quota holds the worker and asks you, never silently.
- **Rules hold for everything Brigadier runs.** In **Settings › Routing › Rules**, bar a model, cap the effort for
  every agent or one, or write a rule in your own words for every lead. They reach running work too. Up to 30,
  your own words up to 300 characters each.
- Images go only to models that make images, in your order. Switch a running chat to another agent or
  account and it takes over from a hand-off once the current step is done, without opening a second work block.

## A browser your agents drive & Brigadier Vault

An agent in your browser, done better: like Claude in Chrome, only better. Every session has a
built-in browser, and every agent you run uses it. Agents open your dev server, click, type, and read
the console and the network requests, in tabs of their own behind yours that never touch the browser
you browse in, while you watch, stop them, take over, or drive their tabs from your phone. [Browser and Vault](https://brigadier.sh/docs/browser)

- **Live browser import without quitting.** Safely import cookies, Google sign-ins included, history,
  bookmarks and saved passwords from Chrome, Arc, Comet, Brave, Edge, Vivaldi, Opera and other Chromium
  browsers, and from Firefox, Zen and LibreWolf, while they stay open. Safari and Orion bring their cookies,
  history and bookmarks, and Safari's ZIP export adds its passwords. DuckDuckGo keeps its history and passwords
  locked to itself. Each profile stays its own profile, and the import says what stayed behind and why.
  (Current Chrome on Windows locks its cookies to itself, so an import from it brings few or none.)
- **Open tabs and pins come along too.** Pinned tabs, favourites and speed dials become pinned sites on the New
  tab page, after your own. Open tabs become bookmarks in a folder of their own, sorted by window, tab group
  and workspace, from Chromium browsers, Arc, Firefox, Zen, LibreWolf and Safari.
- **Sites look and act as they did.** Pinned sites, bookmarks and history come with their own icons, and sites keep
  the camera, microphone and location answers you gave for good, from Chromium browsers, Arc, Firefox, Zen,
  LibreWolf and Safari.
- **Search your way.** Your default search engine and its shortcuts come over too, or pick one per profile in
  **Settings › Browser**. Type a shortcut and a space first, such as `@bing`, to search there instead.
- **Addresses and payment cards.** They come over into the Vault and fill checkout forms from the address bar's key.
  Cards kept only on Google's or Microsoft's servers stay there. An agent asks before every card it fills, at every
  level, and never sees its number.
- From Chromium browsers the import also brings the tokens single-page apps keep outside cookies (Local
  Storage and IndexedDB), so sign-ins that renew from them hold.
- **Brigadier Vault (encrypted local credential vault).** AES-256-GCM local vault (`vault.enc`) sealed by
  macOS Keychain, Windows DPAPI or Linux Secret Service, with Touch ID, in-page autofill, one-time codes
  filled into the page, and CSV/JSON import from Apple Passwords, 1Password, Bitwarden, Proton Pass, NordPass, Dashlane, LastPass
  and generic CSV.
- **Saves as you sign in.** Once your own sign-in works, Brigadier offers to save the password, or update the
  one it has.
- **Passkeys.** Create one or sign in with one: kept in the Vault, on your phone or tablet, or on a USB
  security key. On Windows, Windows Hello can hold it too. Only you can use a passkey, never an agent.
- **Sites remember your answer.** A site you let use your camera, microphone or location, or told not to, isn't asked
  about again, in that profile. Change or remove an answer from the address field's lock or in **Settings › Browser**.
- **Profiles switch in place.** Pick another profile and the tab reopens there at the same address, even
  while an agent drives it.
- **Zero-leak agent sign-in.** Agents fill saved Vault credentials by reference without ever seeing
  plaintext passwords, controlled by **Sign in automatically**, **Ask every time**, or **Pause for me**.
  Payment cards, CAPTCHAs and OAuth popups stay safely gated at every level, and an agent types into a password field
  itself only at Auto and Full access.
- **Seamless user ↔ agent handoffs.** **Give to Brigadier** from a tab's menu, **Take over** whenever
  you like and **Done, hand it back** (with an optional note), a browser activity rail above the composer, and
  silent in-place handoff lines in the thread. Taking over stops the agent at once, and handing back always
  wakes it. A tab that waits for you marks its chat and notifies you, and you can answer an agent's browser
  approvals on the page you're watching.
- **Agents find what you had open.** Ask for "that article I read yesterday" and an agent looks it up in your history,
  bookmarks or the tabs of your other sessions, or opens a page in the profile you name. It gets at most 20
  titles and addresses a time, with sign-in codes hidden. In Ask access you're asked first; another profile asks in
  Auto too.
- Agents read a page as text with every control named and its state said, so they rarely need a screenshot. Of a long
  page they get what is on screen, with how much lies above and below, and can read on, read one part, or find a line
  anywhere on it by its words, role or label.
- **A whole form in one call.** An agent sends up to 20 steps at once: fields, lists that take several options,
  sliders, colors and files. The run stops where you must answer, when you take over, at a new page or at an error.
- Agents drag and drop, double-click, right-click, click with Shift or ⌘ held, scroll inside a panel or sideways,
  answer a page's prompt box, and click a spot on a canvas or map from a fresh screenshot.
- **Uploads ask first.** Unless the agent has Full access, its card names each file and the site before the site gets it.
- Agents know what they downloaded: the file, its size and whether it finished. They can look into one request of
  their tab, its headers and its answer, with cookies, tokens, passwords and codes hidden, and save a page as a PDF.
- Fast: each action waits for the page's own activity to settle, not a fixed time. A click that loads
  nothing takes about a quarter of a second; one that loads a page or starts requests waits for them.
- **Screenshot** puts the visible area or the whole page into the chat, or copies it. **Pick** outlines
  what you hover—resolving React, Vue, and Svelte component names and `file:line` locations on any live
  browser tab—so you can click an element or drag a box and add a note. The chat
  floats over the page with your picks in it, ready to send. Password fields are painted out of
  every picture.
- Swipe sideways on the trackpad to go Back and Forward, over frames inside the page too. A PDF opens in its tab.
- The keys, links and menus of any browser: ⌘R, ⌘P, zoom and DevTools act on the page in front, ⌘-click opens a link
  behind, find floats over the page, and right-click brings web search and a picture's own items.
- A tab shows when it plays a sound and can be muted, reloaded, duplicated or reopened from its menu. One put to sleep
  to save memory keeps its Back and Forward.
- A link that opens another app, such as a meeting or an email, always asks you first.
- Live agent cursor animates across scripted clicks, focus, fill, key presses and scrolls without slowing
  agents down.
- **Ask about the page.** ⌘E (Ctrl+E) opens the chat over the page you're on. Select words there and pick **Ask Brigadier**
  from the right-click menu to put them in your message. The agent knows which page and tab you mean, and still does when you
  go to the Chat tab. On Home, both take you to its composer instead.
- **Peek.** Shift+Click any link to look at it in a floating page over the app. Close it, or open it as a tab.
- **Two letters and Enter.** The address box completes the sites you know as you type, finds pins, bookmarks, history and
  open tabs by any words in their name or address, and can put what you typed in the chat instead.
- A new tab lists your pinned sites and what's running on this computer.
- **Downloads.** A button in the toolbar shows what is downloading and what came down. Cancel one, open it, show it in Finder
  or take it off the list.
- **Bookmarks and history.** ⌘D (Ctrl+D) or the star saves the page, and names or removes its bookmark. ⌘Y (Ctrl+H) searches
  the pages you saved and visited; ⌘-click (Ctrl+click) opens one behind.
- Agents can browse in your default browser instead: **Agents browse in**, in **Settings › Browser**.
- On a Mac, make Brigadier your default browser in **Settings › Browser**: a link you click in any app opens in a tab.
- Optional idle agent-tab cleanup, DevTools, and device sizes from iPhone SE to desktop.
- Agents start your dev server on a free port and show you the page with `brigadier show`.

## Computer use

Faster and quieter than the rest. Agents use the other apps on your Mac or Windows PC, from any of your
agents, **in the background**. They read each app through its accessibility tree, taking a screenshot
only when a window reads empty or is visual: your pointer never moves, the window you're in usually
keeps focus, and your own input pauses it, so while you're using an app the agent waits for you.
Eight clicks and a read of the result take about 1.3 s, and a read costs about 370 tokens where a screenshot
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
steps in one command. You watch live at up to 60 fps and take over with a click: the agent waits,
then carries on. [Simulators](https://brigadier.sh/docs/simulators)

- A reader on the device returns the screen in about 38 ms, about 29× faster than Android's own tool. Actions
  settle on the device's own frames, so a tap takes about a second, and each one ends Done only when its
  effect is read back: the text in the field, the content moved, the words expected on screen.
- **Point mode** (⇧⌘P), on a live device in the Simulators tab, picture in picture or a detached window:
  hover outlines an element; click or drag and a numbered, cropped screenshot goes into your message with
  the element's label, role and frame.
- Each device in the Simulators tab, picture in picture over the chat, or a window of its own, in its real model's
  body, from your own Xcode or the emulator's skin, with buttons that press. One bar over the
  device, the same in all three: pick a device, Home, Rotate, Screenshot, Record, Pick element, Controls and Logs. A
  window can stay on top. Agents can place a view themselves, and booted devices appear in the Simulators tab by themselves.
- A screenshot or recording shows at once, to copy, send to the chat or save. The chat keeps it.
- Buttons and gestures (lock, volume, shake, app switcher, pinch, twist, a swipe up to go home), and
  device conditions read back from the device: Face ID or a fingerprint, location and routes, text size,
  battery, signal, airplane mode, calls and SMS, each where the platform has it.
- Developer tools: drop an .app or .apk on a view to install and start it, and grant, revoke or reset an
  app's permissions.
- Every simulator and emulator on your machine lives in one shared pool with per-session views and clear
  in-use handoffs; create or delete devices in **Plugins › Simulators**.
- Android sets up with one Install button in about 4 minutes: no Android Studio, no JDK.
- Works with every agent you run in Brigadier. iOS needs an Apple silicon Mac with Xcode; Android runs
  on Mac, Windows and Linux.

## Mockups

See it before it's built. Ask for mockups, or type `/mockup`, and the agent draws designs and shows them in the chat,
from your app's own components where it has them. Open them and they are real pages: click, type and scroll in them.
[Mockups](https://brigadier.sh/docs/mockups)

- Each design is a small picture in the chat; click one to open them live, side by side.
- **Side by side** is an endless canvas in a tab of its own: move, zoom, fit, and step from one design to the next, with
  the chat over it. **Play** fills the tab with one design.
- **Comment** on any spot of a design. Each comment is a numbered pin and goes to the agent with your next message;
  what it changes comes as a new round, and the earlier ones are kept.
- **Build** on the design you like has the agent build it in your app. Then open what it built, beside its design.
- A design can load fonts and pictures from the web. Opening a link in one asks you first.
- On iPhone too: use a design, swipe between them, comment and build.

## Overnight

Give it the night. The session asks every question up front; answer them and walk away, and the night
starts by itself. It works on at Full access, answers its own workers and waits out usage limits. In the
morning a plain reply says what works, with pictures, what's left and why, and what it decided for you,
which you can change. [Overnight](https://brigadier.sh/docs/overnight)

- A part counts as done only once a fresh agent has used it the way you would. What it finds broken
  goes back for one fix and is tried again.
- Review the whole night's changes in one click.
- Keeps working with the lid closed on Mac, Windows or Linux, when you turn that on.
- It won't run a night in a folder you haven't trusted.

## Scheduled

Save a chat with a time, with **Schedule** in the message box or on the **Scheduled** page: once, every
hour or every few hours, every day, on weekdays, on the days you pick or once a month. Each run starts a new chat or goes on in the same one,
on any agent, while Brigadier is open or in the menu bar, with the window closed too. It never takes you
away from what you're doing.

- Start from six ready-made schedules, such as a morning summary or a weekly report. Work in a new copy of a
  branch each time, or in no checkout at all.
- **Scheduled** opens as a page and lists your schedules. Each opens as a page you edit in place, saved as you type, with
  its chats: how each ended, what it said and how long it took. A schedule with several chats unfolds to show the newest.
  A chat that needs you says so in the list and in the sidebar.
- Try a new one once before its first time. Give a run a time limit, and choose if it waits for your answer or decides
  by itself after a while.
- The chat you set a schedule up in is on the **Scheduled** page, first in the list under Setting up, and never in a
  space. Continue or delete it there; the sidebar's Scheduled button shows when it waits for you. Once you save the
  schedule, it's the first run.
- Times follow your computer's clock, right across clock changes.
- A run that's still working when the next is due skips that one and says so.
- Missed while Brigadier was closed or the computer slept, it runs once when it's back, and says why
  it's late.
- Run one now, pause it, archive it and restore it later, or delete it; its chats stay.

## Pull requests and git

Open a pull or merge request from the Changes card: the branch is pushed for you, and a checkbox commits
your local changes first. Review, comment on inline threads, compare and merge **GitHub, GitLab**
(including self-hosted servers and nested subgroups) and **Bitbucket Cloud** pull/merge requests from one
inbox with cross-host `@` search, and press **Fix** to hand comments, failed checks or conflicts to an
agent. [Pull requests](https://brigadier.sh/docs/pull-requests) ·
[Projects and git](https://brigadier.sh/docs/git)

- Multiple accounts per host through `gh` (GitHub), `glab` (GitLab), and scoped Atlassian API tokens
  stored in Brigadier's own Keychain item or `bkt` (Bitbucket Cloud), with one chosen per project. Each
  project also keeps where new chats work (a new worktree, your checkout or an existing one) and its
  default model.
- Attach a pull or merge request to a session. Branches you've published are fetched in the background.
- New worktrees start fresh by fast-forwarding a clean behind local base (or branching from
  `origin/<base>` when the checkout is dirty or busy, with an optional **Include uncommitted changes**
  switch), get the env files you pick, and run your setup script before the first turn in trusted
  projects. Switch your local checkout's branch as you start a chat, on desktop or iPhone, and
  archived session branches tuck cleanly into `refs/brigadier/freed/` out of the default branch picker.
- Commit and pull request messages are written by the session's own agent on its cheapest model, in the
  repository's style, with no AI co-author lines unless you turn them on.
- Each session has ten ports of its own (`BRIGADIER_PORT` to +9), so parallel dev servers never meet.
- Nothing commits on its own: every git step is yours to click or ask for.

## Plugins

Add it once, every agent has it. **Settings › Plugins**, also a favorites tile and in ⌘K, is one page with one
search and one filter: **Yours** (your plugins, **Skills** and **Servers**, and what comes with Brigadier: **Mockups**,
**Voice**, **Computer Use**, **Simulators** and **Phone Connections**) and **Browse** (new ones to add).
[Plugins](https://brigadier.sh/docs/plugins)

- A plugin is one row with one switch for its skills, servers and hooks, for every agent and account, in all
  projects or only the ones you tick. Click any row to see what is inside, where it works and who made it.
- Paste a link, a server's address, a folder or a command, and Brigadier works out what it is.
- What comes with Brigadier installs on demand into Brigadier's own `mods/` folder and removes cleanly with
  zero leftover files or CLI config edits. If an agent tries Computer Use or Simulators while it's off,
  the chat row offers **Install** or **Turn on** right in place.
- Every agent shares one library of skills and MCP servers; workers start lean and pull in a skill or MCP
  tool only when the job needs it. Switching on a grouped row asks first for project-defined servers, and
  a failing server never hides healthy skills in its row.
- Most servers that need a sign-in sign in once, in Brigadier, and every session uses it; servers like
  Slack also support single-click per-agent sign-in. Keys stay in your system's secret store.
- Agents never see a remote server's token: a local proxy adds it to each request, so one sign-in fixes
  every running session.
- Use the connectors you added in your agents' own accounts, once you turn on **Connectors from your agent accounts** in
  **Settings › Behavior**.
- Brings in the skills and MCP servers your agents already have. Search the MCP Registry and
  skills.sh in the app.

## Terminal, notes and files

- **Terminal.** Terminals as tabs in every chat (⌘J), which agents can list, read and open, so a dev
  server's output is something they can check. [Terminal](https://brigadier.sh/docs/terminal)
- **Notes.** Markdown notes per project (or projectless notes), each its own page, with per-row menus (Rename, Pin,
  Copy as Markdown, Download, Delete), inline pasted image chips (`|chip`) and resizable block images.
  @-mention a note and the agent reads it, or open a chat beside a note and watch it edit the note live.
  A note made in a session shows at once.
  [Notes](https://brigadier.sh/docs/notes)
- **Files.** A file tree and viewer. Tables, web pages, PDFs, pictures, sound and video open in place; other files show a
  preview where the system has one, with **Open with**.

## Spaces, windows and many repos

- **Spaces.** A space holds your projects, each with its chats, and loose chats too. You see
  one space at a time: swipe the sidebar, pick one from the name at its top, or press Ctrl+1 to 9 (Alt on Windows and Linux).
  Drag spaces into your order.
- **Space settings.** They open beside the sidebar from the space's name: its look, its projects and each project's
  settings, and the GitHub account and browser profile its projects use.
- **Favorites.** Pin chats, pages and sites as tiles at the top of the sidebar. Drag them into your order.
- **Live folders.** They sit at the top of a space, above its chats and projects, and fill themselves with the pull
  requests you follow or the schedules that need you. A **Pull requests** folder shows by itself in each space while there are
  open ones, filtered to what waits on you, what you wrote or all; turn it off in **Settings › General**.
- **A theme per space.** Each space has its own icon (an emoji, one of Brigadier's icons or your own
  image) and any colour you pick, and the colour tints the whole window as strongly as you set. Work and
  side projects look different at a glance.
- **Splits.** Drag a session or a tab to an edge of the page to see up to four side by side, in rows and columns.
  Each session keeps its own tabs, and the sessions of one split sit together in the sidebar.
- **Many windows.** New window (Shift+Cmd+N) opens another window on the space you are in, and any chat
  opens in a window of its own. Every window shows a change at once.
- **Many repos as one project.** Add a folder that holds several git repos, as it is. The agent gets a map
  of them and takes its own copy of only the repos a task needs, each on a branch and worktree for that
  chat alone, so one chat can change several services together. The diff and file tree show each repo
  under its name, and rewind and fork carry every repo the chat touched.
  [Git](https://brigadier.sh/docs/git)
- **An Inbox you can clear.** Set a space's View to Inbox to see what needs you first. Snooze a chat for an hour, until tonight, tomorrow or Monday, and it comes
  back sooner if it needs you. With the keyboard in the sidebar, U marks a chat unread,
  and E archives it and opens the next.
- **Storage.** Settings › Storage shows what each chat takes on disk, and Free up space takes only what
  can be made again, never unmerged work or a chat. Archive, restore, delete and rewind finish or roll
  back cleanly after a crash.

## The chat

[The message box](https://brigadier.sh/docs/composer) · [Fork, rewind and switch](https://brigadier.sh/docs/fork-rewind) ·
[Shortcuts](https://brigadier.sh/docs/shortcuts)

- **Interactive replies.** Agents draw their own charts, tables, small tools and forms right in the chat, on
  desktop and iPhone. Fill in a form and send it, or skip it: your answer stays in the chat. A drawing can't
  go online. Toggle any time in **Settings › General**.
- **Setup cards.** When a job needs something, such as computer use, a GitHub sign-in or a paired phone, the agent puts a
  card in the chat and you set it up there. Keys and tokens you type go to safe storage, never to the agent.
- **A tool's own page.** A connected tool that has a page of its own shows it live in the chat.
- **Short, tidy answers.** Long tables, code, formulas and diagrams show a short part first, with **Full view**. An answer
  can end with up to three suggested replies. Select words in it to ask about them.
- **Queue or steer.** While the agent works, Enter does what it does in that agent's own CLI: the message
  goes into the running turn, or waits its turn. ⌘Enter (Ctrl+Enter) always steers it in. Edit, reorder or delete
  what's queued.
- **Fork and rewind.** Fork from any answer into a new worktree with the files as they were then, where
  Brigadier recorded them, or onto another agent. Edit an earlier message to rewind, and keep your
  files or undo the agent's changes Brigadier recorded, with Redo to put them back. A rewind also stops
  the workers its dropped turns started and cleans up browser and computer-use state.
- **Switch agents.** Move a chat to another agent or account mid-way: the working agent finishes its step
  and says what's left, then the new one carries on from a deterministic hand-off. Live working lines animate
  the Brigadier mark in full spectrum. A new model or effort of the same agent takes over at its next step where the agent allows it (Claude Code,
  Codex and OpenCode), else with your next message.
- **Dictate.** Press the mic and talk. The optional **Voice** extension runs an offline Parakeet speech
  model on your computer, in 25 languages. [Voice](https://brigadier.sh/docs/voice)
- **@mentions and attachments.** Files, folders, sessions, workers, tabs (by title or address), notes and
  plugins; images, files and long pastes.
- **The / menu and !** Commands, skills, MCP prompts and tools, your likely picks first, then a section for each; start a message with ! to run it in the
  shell.
- **Diagrams.** Mermaid blocks draw as diagrams, on the computer and the phone.
- **Search, pin, archive & status marks.** ⌘K (Ctrl+K) opens on the last places you were, and
  searches session titles and messages, pages, settings, projects, spaces, notes and open tabs, best match
  first; archived sessions stay out. ⇧⌘P (Ctrl+Shift+P) lists every command. A row's mark in the sidebar and on the Chat tab says what it is at: a spinner while the
  chat or its workers work, a question mark for a question, a raised hand for an approval, a red exclamation
  mark when it failed, a grey clock at a usage limit, a blue dot for a new reply and a grey dot for background
  processes. **Settings › Archived** lists only sessions you started (workers and reviews go with their session).
- **Background sessions.** Start a task in the background with ⌘⌥Enter (Ctrl+Alt+Enter) and stay where
  you are.
- **Quit safely.** Quitting while agents work asks first: keep them running, or stop them. **Resume all** carries on the
  chats that stopped.
- **Notifications.** A question, an approval, done, an error or a usage limit, with a
  badge for the sessions that need you. [Notifications](https://brigadier.sh/docs/notifications)
- **Feedback.** **Send feedback** (desktop and iPhone), from ⌘K or **Settings › General › Help**, is one
  bar: write what happened, mark up the window's screenshot, see what goes with it, and post a GitHub
  issue under your own account or add to a likely duplicate.

## Your agents, your sign-ins

Brigadier runs the official coding CLIs, unmodified, under your own sign-ins: **Claude Code**, **Codex**,
**OpenCode** and **Google Antigravity** (`agy` over ACP). OpenCode runs built-in free models, your
OpenCode subscription (OpenCode Go or Zen), any provider you give it a key for, or local models through
ollama, LM Studio or vLLM with no sign-in.
[Agents](https://brigadier.sh/docs/agents) · [Permissions](https://brigadier.sh/docs/permissions) ·
[Privacy](https://brigadier.sh/docs/privacy)

- Setup installs a missing agent with its vendor's own installer and signs it in with its own sign-in,
  so no credential is copied.
- Write your rules once under **Settings › Behavior** and every agent reads them, beside each agent's own
  rules file. The same page turns Brigadier's reply style, project rules, hooks and plugins, and agents' own
  memory on or off. Commit and PR styles are under **Settings › Git**.
- Ask, Auto or Full access per session, mapped to each CLI's own modes; a project marked untrusted
  runs at Ask.
- Runs locally. No Brigadier account, no telemetry, and Brigadier's servers never see your code.
- Free and MIT. Brigadier checks for updates every hour; one pill holds them with your agents' own,
  downloads support **Cancel** and transfer speed readouts, and updates land on Restart to update with
  sessions still running. Every release ships GPG-signed checksums.
