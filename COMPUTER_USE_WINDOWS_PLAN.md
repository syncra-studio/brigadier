# Computer use on Windows: port plan

Status: plan only, no source changed. Written 1 Dec 2026 on `1a8fd209` (0.1.1). Cua 0.54.0 facts come from reading `trycua/cua` at `cua-driver-rs-v0.54.0` on GitHub and its release metadata; no driver was downloaded or run. "To verify" marks what only a run can tell.

[D158] says computer use stays Mac-only for 0.2.0, "and a design step comes after it" (`../brigadier-plan/plan/port.md:86`). This file proposes that step; replacing D158 is the user's decision.

**User's decisions (1 Dec 2026):** ship in the next release when ready (e.g. 0.1.2), not held for 0.2.0. **Not in the installer:** as on macOS, the helper and driver are downloaded on the feature's first use, never bundled with the app (unlike the old app's sidecar); the installed app folder holds neither. No Windows block list beyond Brigadier, the helper and driver, and security/credential prompts. An action that needs the foreground is refused, never taken. Job 1 may run the pinned driver on the user's PC.

## 1. How the old app drove Windows (`legacy-final`, `helpers/computer-use`)

**Driver.** Cua's own Windows backend, `platform-windows` (UI Automation plus posted window messages), **vendored as source** and compiled into Brigadier's helper `brigadier-cu`. There was no UIA code of Brigadier's own in `cu-layer`, and no driver binary was downloaded or run.

- Pin: `upstream/UPSTREAM.md` — tag `cua-driver-rs-v0.36.0`, commit `6d6c734c127025fb39ad5d585a10382808b39dc1`, 493 files, `PRISTINE.sha256`. Updated by `scripts/sync-upstream.sh <tag>`, which re-applies `patches/`.
- `cua-driver-uia` (the uiAccess worker) was vendored but never built or shipped.
- Build and ship: a second Cargo workspace; `apps/desktop/scripts/stage-sidecar.mjs` built `brigadier-cu.exe` as a sidecar beside `brigadierd` (`tauri.windows.conf.json` `externalBin`; `installer-hooks.nsh` guards its name).
- Launch: the daemon copied it to `<data>/computer/bin/<BLAKE3 16 hex>/brigadier-cu.exe`, wrote `bin/current`, marked older folders `retired` (`manager/computer_use.rs`, `mod versions`). Each agent got an MCP stdio shim (`brigadier-cu mcp`) which started a **detached** helper daemon on demand under a file lock (`supervisor.rs`), talking over a **named pipe limited to the same user's SID** (`transport.rs`), plus a token in `<home>/auth`. The daemon asked it things through `brigadier-cu host …`; a watchdog restarted a hung one (`manager/computer_host.rs`); `<home>/off` stopped everything when the setting was off.
- Environment fixed by `cu-layer/src/lib.rs`: state under the helper home (`CUA_DRIVER_STATE_DIR`, theme and browser-profile roots), `CUA_DRIVER_DISABLE_RUN_SCRIPT=1`, `PERMISSION_MODE=standard`, unrestricted mode disabled, `WINDOW_CHANGE_REPORT_MS=0`; widening variables removed.

**Setup.** None. `cu-layer/src/platform.rs` reports `accessibility: true`, `screen_capture: true` and two notes: no permissions are asked, and apps running as administrator block background input. `ComputerPlatform`: "Windows asks for nothing". The page showed the switch, model, desktop notes and Setup rows only (no Permissions section, no capture check). Windows had no menu-bar item.

**cu-layer on Windows** was thin. `registry::build` registered the driver's own tools, recording hooks (ffmpeg for video) and `guard::install`. Brigadier's replacements (page, scroll, hotkey, web typing, launch, off-screen, window list) were `cfg(target_os = "macos")` only. Windows-specific in the layer:

- `catalog.rs`: tools withheld — `bring_to_front`, `drag`, `set_window_frame`, clipboard read/write, `browser_*`, `install_ffmpeg`, `run_script`, `escalate_session`.
- `target_policy.rs`: apps named by lower-cased exe name. Refused: the installed Brigadier (any exe under `%LOCALAPPDATA%\brigadier\`, unknown paths stay protected), terminals (by identity and by console-hosting process evidence, checked with process start times because Windows reuses PIDs), the helper itself, `consent`, `credentialuibroker`, `logonui`, `lockapp`, `userpackagemanager`; `systemsettings` open and read only (plus Close of a task-opened window); `ApplicationFrameHost` windows whose app can't be told.
- `lookup.rs`: exe path through `QueryFullProcessImageNameW`; a window's owner through `window_app_pid` (UWP frame → hosted app).
- `platform.rs`: UIPI refusals explained ("runs with higher privileges… Ask the user").

**Behaviour added by the Windows patches** (all against `platform-windows` unless noted):

| Patches | What they fix |
| --- | --- |
| 0020, 0080–0082, 0097, 0115, 0121, 0124, 0131, 0136–0139, 0145, 0160, 0164, 0166, 0180–0183, 0186, 0187, 0190, 0194, 0195, 0199 | **Foreground guard.** Watches activations through WinEvents; arms `WS_EX_NOACTIVATE`/disabled-window leases around posted input (shared across overlapping actions, never while holding a lock on a hung window); yields to the user's physical input; hands the front back by minimizing the thief once (a helper has no foreground right); hides a dialog's owner while it closes; refuses synthetic pen/touch/mouse fallbacks that would move the pointer; says honestly in the reply when the app had the front. |
| 0090, 0094–0096, 0122, 0125, 0141, 0150, 0161, 0165, 0168, 0169 | **Text insertion.** `type_text` inserts at the caret (never a whole-value write); per-character `WM_CHAR` that stops on the user's own input and reports how far it got; Chromium through exactly bound CDP caret insertion with readback, refused if input can't be monitored; 30 s single-flight deadline with COM balanced; field bounds validated. |
| 0030–0033, 0070–0072, 0092, 0093, 0098, 0099, 0123, 0133, 0146, 0167, 0170, 0185, 0188 | **Clicks, keys, menus, dialogs.** UIA patterns first with bounded readback; WinUI menus and closed-menu accelerators in the background; common-dialog IDOK/IDCANCEL; caption Close; unconfirmed delivery reported as such; deadlines so late provider returns can't act twice. |
| 0021–0025, 0100–0111, 0120, 0130, 0132, 0135, 0142, 0147, 0151, 0162, 0184, 0189, 0256, 0257, 0259 | **Launch.** URLs only to the named/default browser, quoted; confirmed by a visible UIA document; UWP pid, not the launcher stub; Explorer folder arguments; fresh browser windows and blank Notepad files with cleanup; Notepad and Settings refused while the user has a window open; Task Manager refused (self-elevates); 15 s launch timeout reported honestly; bounded PowerShell probes. |
| 0144, 0149, 0163, 0175, 0176, 0191, 0192 | **Task-owned browser and job cleanup.** Chrome/Edge started in an isolated profile with a proven DevTools endpoint, pages opened off-screen and inactive; the browser starts **suspended inside a kill-on-close job** before it runs; orphans refused; exited profiles quarantined and deleted. Test: `cu-testkit/tests/job_cleanup_windows.rs`. |
| 0022, 0043, 0091, 0101, 0102, 0108, 0112–0114, 0134, 0193, 0255, 0258 | **Reading.** Page reads bound to one visible document; elevated windows refused for read, input and kill; complete/incomplete tree reported truthfully; Chromium first read waits for the page; one hung app no longer blocks UIA calls into others (per-app gate, 4 workers). |
| 0042 | UWP frames attributed to their hosted app. |
| 0110, 0140 | Plain refusal and window-list wording. |
| 0143, 0148 | `CREATE_NO_WINDOW` for PowerShell, cmd, ffmpeg probes so no console window steals focus. |
| 0196–0198 | Clippy only. |
| 0001, 0002, 0004, 0006, 0040, 0041, 0044 | Shared hooks that Windows also needs: state folder, registry wrap, window-change wait, batch/diff and query fixes. |

**Old limits it stated.** Higher-privilege apps can't be driven; Notepad launch refused while the user has one open; a timed-out Notepad/Settings launch may open later; tests: `cu-layer/tests/{launch_windows,windows_foreground_guard,windows_native_actions,windows_text_insertion}.rs` (hidden windows only, no input), and the macOS-only e2e harness.

## 2. How the macOS path works today

**Package and pin.** `scripts/package:31-47` downloads `cua-driver-rs-0.54.0-darwin-universal-binary.tar.gz` and the source tarball, both pinned by sha256. Lines 78-97 build `Brigadier Computer Use.app` (`brigadier-computer` + `Resources/cua-driver` thinned to the arch + licences). `afterPack` (194-221) signs and notarizes it, zips it to `out/Brigadier-Computer-Use-<version>-<arch>.zip` and writes `Resources/bin/computer-use.json` = `{url, sha256, cdhash, size}`. `release.yml:98-106` checks the app doesn't hold the helper and the zip matches the pin. Line 63 skips all of this off macOS.

**Download** (`crates/cli/src/computer/fetch.rs`). The json beside the daemon (carried by `crates/daemon/src/install.rs:52-80`) is the pin. `curl` fetches with size and time limits, size and sha256 are checked, `ditto` unpacks to `<data>/computer/<sha256>/`, and `codesign` + `plutil` verify cdhash, bundle id and team, again before every launch. Other versions nothing runs from are swept.

**Start** (`start.rs`). `/usr/bin/open -g -j -n -a <app> --args --data <dir> [--ask …]`, so macOS charges the grants to the helper [D913]. `end_helpers` ends every process under `<data>/computer` with `libc::kill`. `<data>/computer/asked` remembers asked grants.

**Helper** (`crates/computer/src/main.rs`). Connects to `<data>/daemon.sock`, accepts only a daemon signed by its team when it is signed itself (`mac::ours`), sends `{"op":"computer_helper"}`. It runs `cua-driver __private-worker --generation brigadier-<pid>` (agent cursor, [D956]), falling back to `mcp --direct --embedded`; env turns off telemetry and update checks. `{"rpc":…}` frames go to the driver; answers return as `{"op":"computer_reply"}`. `brigadier/*` calls are the helper's own (`ax.rs`: `menus`, `menu`, `automation`, `enable`, `front`, `hit`, `restore`). It runs `NSApplication` for macOS's Quit & Reopen.

**Daemon** (`crates/cli/src/computer.rs`; `crates/daemon/src/ops.rs:258-260,361,395`, `caller.rs:140`, `main.rs:172,265`). One helper link, 10 s start, 20 s per call, restart on disconnect. All policy is here: one holder [D907], block list [D903], Ask card [D31], pause while the user is in the app [D910].

**Verbs** (`computer/verbs/*`): `apps`, `open`, `read`, `screenshot`, `click`, `type`, `key`, `scroll`, `drag`, `menu`, batches and help. They call the driver for app and window lists, `get_window_state` (with `since`, `query`, screenshots to a file), `type_text`, `set_value`, `press_key`, `hotkey`, `invoke_menu`, clicks, scrolls and drags (`act.rs`), `check_permissions` and `set_agent_cursor_enabled`.

**Settings and setup.** `computer status|on|off|grant|test` (`computer.rs:425-463`, `status.rs`). Page `app/ui/src/settings/computer-use.tsx`: switch, two permission steps (states `off/absent/downloading/starting/failed/ready`; grants from `check_permissions`), Show cursor, web pages switch, "Test screen access" [C91]. Menu bar dot and "Using your computer · <chat>" with Stop [D957]. Phones may read status and switch it (`remote/settings.rs:337-339`).

**Every macOS assumption found**

| Where | Assumption |
| --- | --- |
| `crates/computer/src/main.rs:26,38-50,59-65,176-215,271-381` | quits off macOS; team check; `Contents/Resources/cua-driver`; `sh.brigadier.computer-use`; AppKit loop; non-mac `ours` returns `true` |
| `crates/computer/src/ax.rs`, `Cargo.toml:13-15` | AX and SkyLight calls |
| `computer.rs:34-37,90-103,308-317,370-389,435-461` | grant recheck; `libc::kill` only under `cfg(unix)` (**a no-op on Windows**); two grants; usage text |
| `fetch.rs:20-23,66-78,299-353` | `.app`, `codesign`, `ditto`, `plutil`, "this Mac" |
| `start.rs:64-134` | `/usr/bin/open`; unix-only kill |
| `status.rs:13,55-60,111,134-183` | grants in the reply; capture-alert words |
| `verbs.rs:41-70,280-290,327-380` | help says Mac, menu bar, Finder, osascript; `cmd` shortcuts; menu-bar key routing |
| `verbs/act.rs:104-188,213-260,272-340` | Finder drops; `AXWebArea`/`AXWindow`; idle time from CoreGraphics, **`f64::MAX` elsewhere, so the user never pauses it**; `cmd` keys; grant refusals |
| `verbs/apps.rs:85-140,220-370` | `bundle_id`, `plutil`; Mac quit and lock chords; block list by bundle id; `.app` as app identity |
| `verbs/open.rs:68-135,205,355,447-480` | `open -g -a`, `defaults read`, full-screen Spaces, menu bar |
| `verbs/window.rs:31-60,100-125,240-250,400-412` | `ps`; Chromium found by bundle layout; **password fields found only by `subrole == AXSecureTextField`**; `AX*` roles |
| `verbs/shot.rs:128-160` | `sips` crop |
| `verbs/typing.rs:39,127-160`, `save.rs`, `diff.rs` | Finder rename and cells; Apple Events; `AX*` tree rows |
| `verbs/asks.rs:154,340` | "macOS's list of apps", "on your Mac?" |
| `crates/frames/src/background.rs:55-60` | helper recognised by `Brigadier Computer Use.app` |
| `app/ui/src/settings/pages.ts:53-55`, `components/composer/tools.tsx:20-21` | page and `/computer` only on `darwin` |
| `app/shared/settings.ts:141-180`, `shared/session/composer.ts:38` | "this Mac", grant steps, "System Settings" |
| `app/main/tray.ts:110-114` | in-use icon only on macOS |
| `crates/cli/src/lib.rs:84` | usage lists the grants |
| `scripts/package:63,208`, `release.yml:98-122` | helper built, signed and published only for macOS |

## 3. The gap

### Does 0.54.0 ship Windows? Yes
`cua-driver-rs-0.54.0-windows-x86_64-binary.zip`, 32,527,087 bytes, sha256 `f9a651bc085ba8a34bfd7f192ee463517e503cfc883d1cb65899017b7b7fe80c` (arm64 too; we package x64 only). `port.md:86` ("Cua Driver 0.54.0, darwin only") describes our pin, not the release. **Recommendation: stay on 0.54.0**, so the Mac doesn't move. Releases reach v0.70.2 (1 Dec 2026), flagged pre-release; bump both systems together later if job 1 finds a blocker.

### Reused unchanged
Wire frames and the named pipe (`frames/src/wire/pipe.rs`: owner-only, `peer_pid`, `same_user`), `ops.rs` routing, holder lock, Ask cards, batches, `since` diffs (shared Cua core), element tokens, web-pages switch, download state machine, Settings page frame, cursor switch, phone settings. `procs::{all,exe,args,info,kill_checked,alive}` and kill-on-close jobs (`frames/src/win.rs`) already exist.

### Does not apply on Windows
Accessibility and Screen Recording grants, `--ask`, `computer grant`, the `asked` file, the grant recheck and restart, capture alert and "Test screen access", Apple Events (`save.rs`), full-screen Spaces, `defaults`, an app menu bar without a window.

### What the 0.54.0 Windows source breaks

| Finding | Effect | Job |
| --- | --- | --- |
| `check_permissions` returns `{elevated, integrity_level, integrity_level_rid, uia, post_message}` and spawns PowerShell | `grants()` reads both false: never ready, restarts every few seconds | 3 |
| Rows carry `is_password`, no `subrole` | **password values would reach agents** | 4 |
| Roles are UIA control types; frames are `{x,y,w,h}` | frames fit; every `AX*` match silently fails (web area, dialogs, menus) | 4 |
| `invoke_menu` brings the window to the foreground, then tries to restore | breaks background-only [D909] | 6 |
| `type_text` with an element token writes the whole ValuePattern value | can replace what the field held. Old patches inserted at the caret | 6 |
| `click` and `type_text` try to restore the foreground after some routes; `hotkey` refuses in background what needs it | needs measuring; the old app carried about 30 foreground-guard patches | 1, 6 |
| `list_apps`: `bundle_id` is the installed entry's id (AUMID for packaged apps), null for unmatched processes; `name` is then the exe name; `launch_path` may include arguments | block list, Ask identity and `open` must key on the process's exe path | 5 |
| A private worker exists off macOS (`main.rs` non-mac branch); overlay in `platform-windows/src/overlay.rs` | cursor likely works unchanged. To verify | 1 |

### Risks
- **Upstream quality.** None of the old patches is known to be upstream; only the rows above were compared. Job 1 measures before the rest is built. Wave-4 4.23 allows a small Cua patch only when a live check proves the helper can't fix it; vendoring the source again goes against [D2032].
- **No signature to pin.** Cua's exe signing is unverified, and our builds may be unsigned until SignPath [D169]. Pin the sha256 of the zip and of each unpacked exe, rechecked before every launch. Weaker than macOS: a same-user process can race the check, and could connect to the pipe as the helper.
- **Higher-privilege apps** can't be driven; say so and never elevate. If Brigadier itself runs elevated, refuse computer use.
- **Locked session, minimised remote desktop, secure desktop:** capture and input may fail; the words must say why. To verify.
- **Block list.** Without Windows rules an agent could reach terminals, Run, Settings, Task Manager, Registry Editor and credential prompts. The old app refused terminals; today's Mac list doesn't name them.
- **SmartScreen or antivirus** may stop an unsigned downloaded exe. To verify. [D131]: no unsigned build is launched unless the user is present and told first.
- **Repo rules.** `scripts/limits:150` refuses this `.md`, so CI fails while it is in the tree: delete or move it to the plan repo before merging to `main`. RULES.md: no tests; done means the user saw it running.

## 4. Jobs

**Design (proposed):** keep `brigadier-computer` on Windows as a plain exe beside `cua-driver.exe`, same frames, Windows-only own calls in a new `win.rs`. The daemon doesn't learn a second protocol. No MCP shim, no detached supervisor, no second workspace.

**Keeping macOS unchanged (every job):** new Windows code goes in new files behind `cfg(windows)`; existing macOS code moves only verbatim behind `cfg(target_os = "macos")`; shared strings branch on platform with the Mac text byte-identical; the Mac pin, `ax.rs` and Mac packaging steps are not edited. Common checks:

```sh
cargo fmt --all --check
cargo clippy --locked --target x86_64-pc-windows-msvc -- -D warnings
cargo clippy --locked --target aarch64-apple-darwin --workspace --exclude brigadier-remote -- -D warnings   # ci.yml:22 runs it on Linux; if it can't run on Windows, rely on CI
pnpm typecheck && pnpm build
git diff main -- crates/computer/src/ax.rs   # empty
```

CI's macOS jobs must be green, and a live Mac pass (read, click, type, screenshot, Ask card, pause) is needed before release. Live checks below use a test data folder (`BRIGADIER_DATA=<new folder>`), with the user present [D131].

**Order:** 1, then 2, then 3; then 4, 5 and 7 in parallel; 6 after 4 and 5; 8 last. Files don't overlap between jobs; where a job needs a change in another's file, it asks that owner.

### Job 1: Windows driver probe (no product code)
- Owns: nothing in the source; findings appended to this plan.
- Do: with the user's yes, download the pinned zip into a new empty folder, check size and sha256, list its files, check Authenticode. Drive harmless apps (Notepad, Calculator, Explorer, an Electron app, Edge) over `__private-worker`.
- Accept: a table giving, per driver tool in §2: reply shape; tree row format against `window::row` and `diff::reads`; foreground changed or not (`GetForegroundWindow` before and after); pointer moved or not; cursor shown; `since` works; password row flagged; elevated-app behaviour; files the driver writes; telemetry off. Verdict: 0.54.0 or a bump, and which findings need our fix.
- macOS: nothing changes.

### Job 2: Helper exe for Windows
- Owns: `crates/computer/` (`main.rs`, new `win.rs`, `Cargo.toml`).
- Do: remove the exit for Windows (Linux still exits); driver at `<helper folder>\cua-driver.exe`; accept only a daemon of the same user (`wire::same_user`) whose exe is in this data folder's `bin`; driver in a kill-on-close job with no console window; own calls `front`, `restore`, `hit`, `idle`; clear widening environment variables (scripts, unrestricted mode); refuse when elevated.
- Accept: common checks; started with `--data <test folder>` it connects to that daemon; ending it in Task Manager ends `cua-driver.exe`; a daemon from another folder is refused.
- macOS: the `mac` module and `ax.rs` untouched.

### Job 3: Download, start, stop, status
- Owns: `crates/cli/src/computer.rs`, `computer/{fetch,start,status}.rs` (plus new `*_windows.rs`), `crates/daemon/src/install.rs`, `crates/frames/src/background.rs`, `crates/cli/src/lib.rs`.
- Do: on Windows the manifest has per-file sha256 in place of `cdhash`; unzip with Windows' `tar.exe` into `<data>\computer\<sha256>\`; verify before each start; start the exe directly; stop through `procs::kill_checked` at all four unix-only sites in these files; no grants: `ready` when `check_permissions` says `uia`, `grant` and `test` refused; the helper and driver never counted as a session's background processes; Windows words ("this computer").
- Accept: with a locally served zip (`COMPUTER_USE_URL` at packaging, or a hand-written json): `computer on` goes `downloading` then `ready` and stays ready for a minute; a changed byte in the zip or an exe is refused with the mismatch words; `computer off` leaves no helper or driver in `tasklist`; ending `brigadierd` leaves none; offline shows the offline words.
- macOS: `codesign`, `ditto`, `open` code and the status reply unchanged.

### Job 4: Reading (roles, passwords, screenshots)
- Owns: `verbs/{window,diff,shot}.rs` (plus new `verbs/roles.rs`).
- Do: **hide `is_password` rows** in the tree, elements and `since` diffs; map UIA control types wherever `AX*` is matched; detect Chromium without `ps`; crop without `sips` (an image crate already in the tree, else Windows imaging); covered-window words.
- Accept: read Notepad, Calculator, Explorer and an Edge page; a typed password never appears in `read`, `read --query`, the changes after an action, or `--json`; `screenshot --region 0,0,200,100` is exactly 200×100; an unchanged picture reads as unchanged.
- macOS: the `AXSecureTextField` rule and `sips` path kept.

### Job 5: Apps, open, block list, Ask
- Owns: `verbs/{apps,open,asks,web,still}.rs` (plus new `verbs/apps_windows.rs`).
- Do: identity is the canonical exe path (UWP: the hosted app, not `ApplicationFrameHost`); block Brigadier (installed or unknown path; a test copy exempt), the helper and driver, `consent`, `CredentialUIBroker`, `LogonUI`, `LockApp`, plus the apps the user picks in question 2; block Win+L, Win+R and Ctrl+Alt+Del; `open` through the driver's `launch_app` without activation, never a shell string built from agent text; add `msedge` to the browser names.
- Accept: `apps` lists running apps by readable name; `open notepad` leaves the user's window in front; Brigadier, a renamed copy of it, a shortcut to a blocked exe and a credential prompt are refused; at Ask the card appears once per app per chat and a worker inherits it.
- macOS: bundle-id rules and `open -g` unchanged.

### Job 6: Actions, pause, foreground
- Owns: `verbs/{act,typing,save,run,holder,calls}.rs`, `verbs.rs`.
- Do: `idle()` on Windows (`GetLastInputInfo` also counts injected input: exclude our own sends or use a low-level hook in the helper, chosen from job 1's results); Ctrl shortcuts, no menu-bar routing; insert at the caret, or refuse a filled field, never replace it; never send `delivery_mode:"foreground"`; give the front window back after any action that took it and say so; skip Finder and Apple Events paths; Windows help and refusals.
- Accept: while the user types in Notepad an agent's action there waits, then after 50 s says "The user is using Notepad"; with the user in another app, click, type, key, scroll and menu leave foreground and pointer unchanged, each checked; typing into a filled field keeps its text; `computer help` names no Mac, ⌘ or Finder.
- macOS: help text byte-identical (the diff only adds a Windows branch).

### Job 7: Settings, composer, tray
- Owns: `app/ui/src/settings/{pages.ts,computer-use.tsx}`, `app/ui/src/components/composer/tools.tsx`, `app/shared/{settings.ts,session/composer.ts}`, `app/main/tray.ts` (plus a Windows in-use icon in `app/main/icons/`).
- Do: show the page and `/computer` on `win32`; no permission rows or test button; "this computer" words and one note that apps run as administrator can't be driven; in-use tray icon.
- Accept: `pnpm typecheck`; on this machine the page shows the switch, cursor and web pages rows; search finds only shown rows; the tray shows the dot, "Using your computer · <chat>", Stop and Open chat. Show the user the screen first (RULES.md).
- macOS: the page with `darwin` renders and reads as before.

### Job 8: Package and release
- Owns: `scripts/package`, `scripts/notices`, `.github/workflows/{release,ci}.yml`.
- Do: fetch the pinned Windows zip; build `Brigadier-Computer-Use-<version>-x64-win.zip` (helper, driver, other exes only if job 1 shows they're needed, licences); sign both exes through SignPath when on; write `computer-use.json` before the installer is built and keep it through the `PREPACKAGED` step; publish the zip with the checksums; add `crates/computer/Cargo.toml` Windows dependencies to the licence check.
- Accept: `scripts/package` here yields the zip and a matching json (size, `sha256sum`); the app folder holds no driver; after install, switched on from the served zip, an agent on each CLI opens an app, reads, clicks and types; the user's mouse pauses it; an app update keeps it working (4.23's done line).
- macOS: the `mac` branch's lines untouched; release contents lists unchanged.

## 5. Open questions for the user
1. Replace D158 now: Windows computer use before 0.2.0 or after? (Linux stays hidden.)
2. Which apps are always closed on Windows beyond Brigadier and security prompts: terminals (the old app: yes), Task Manager, Registry Editor, Settings (the old app: read only)?
3. Where an action only works by taking the foreground (some menus and apps): refuse (recommended), or do it and give the window back?
4. May unsigned Windows builds ship computer use on sha256 pins alone, or wait for SignPath?
5. May job 1 download and run the pinned driver on this machine, with you present?
6. Who runs the Mac pass before release?
