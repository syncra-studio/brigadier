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

#### Job 1 results (1 Dec 2026, Windows 11 Pro 10.0.26300, user present)

**Verdict: keep 0.54.0.** It starts, reads, clicks and sets values in the background, and never moved the pointer. Nothing found calls for a bump (no newer release was tried). Several findings below must be fixed on our side before computer use is safe on Windows.

**Package.** `cua-driver-rs-0.54.0-windows-x86_64-binary.zip`, 32,527,087 bytes, sha256 `f9a651bc085ba8a34bfd7f192ee463517e503cfc883d1cb65899017b7b7fe80c`, matching the release's `SHA256SUMS` and `checksums.txt`.

| File | Bytes | Authenticode |
| --- | --- | --- |
| `cua-driver.exe` | 33,452,880 | Valid |
| `cua-driver-uia.exe` | 22,121,808 | Valid |
| `cua-cursor-theme.exe` | 1,835,344 | Valid |
| `cua_driver_sdk.dll` | 27,703,632 | Valid |
| `cua_driver_node_runtime.node` | 637,776 | Valid |
| `cua_driver_abi.h` | 7,998 | not checked (text) |

Signer of all five: `CN="Cua AI, Inc."`, issued by `Microsoft ID Verified CS AOC CA 04`, timestamped, certificate end date 2026-11-20 (already past; status still Valid). This replaces §3's "Cua's exe signing is unverified". Defender was the antivirus and blocked nothing; the downloaded zip carried no Mark-of-the-Web, so SmartScreen was not exercised.

**How it ran.** `cua-driver.exe __private-worker --generation brigadier-<pid>` with the helper's `initialize` line and its five variables (`main.rs:180-184`), plus `CUA_DRIVER_DISABLE_RUN_SCRIPT=1`, `CUA_DRIVER_DISABLE_UNRESTRICTED=1`, and `HOME`, `CUA_HOME`, `CUA_DRIVER_RS_HOME`, `CUA_DRIVER_TELEMETRY_HOME`, `TEMP`, `TMP` pointed at a test folder. Ready in 22–73 ms; `initialize` reply `{ok, completion, result:{ready, pid, host_bundle_id, metadata:{driver_version:"0.54.0", …}}}`. It exits when stdin closes. Apps used: a WinForms test window, Calculator, Edge (new profile), VS Code (new profile), Explorer (test folder), Notepad.

##### Per tool

"Front" is `GetForegroundWindow` sampled before, during and after each call. "Pointer" is `GetCursorPos`: no driver call moved it (the only movements seen were the user's own). "Cursor": the driver keeps one full-screen click-through overlay window (`Cua.AgentCursorOverlay`, `ex=0x80800A0`) from start to exit; its pixels were checked once, in a capture after a click, so "overlay" below means the window existed and the picture was not checked. Action replies share one `structuredContent` shape, called **A**: `{delivery:{mode}, effect: confirmed|unverifiable|refused, hint, next_call, route, summary}`, and on refusal `{refusal:{code,message}, status}` or `code` + `escalation`.

| Tool | Reply | Front changed | Cursor | What happened; `since` afterwards |
| --- | --- | --- | --- | --- |
| `list_apps` | `{apps:[{name,pid,running,active,bundle_id,launch_path,kind,last_used,windows}]}`, ~0.85 s | No | overlay | 166 apps. A running UWP app is a separate `ApplicationFrameHost.exe` entry; its installed entry has `pid:0` |
| `list_windows` | `{windows:[{app_name,pid,window_id,title,bounds{x,y,width,height},z_index,layer,is_on_screen,minimized}], _legacy_windows, current_space_id:null}` | No | overlay | Includes XAML popup windows (`PopupHost`) |
| `get_window_state` (rows) | `{tree_markdown, elements, observations, element_count, returned_element_count, total_element_count, elements_complete, truncated, snapshot_id, window_bounds, window_title, app_name, pid, window_id}`; median 61 ms | No | overlay | Read all six apps. `query` returns only matching rows. `since` works: `since_status` `diff`, `no_change`, `too_much_changed` (full read, VS Code), `unknown_snapshot` (full read, said in the text) |
| `get_window_state` (picture) | `{screenshot_file_path (\\?\ prefix), screenshot_width, screenshot_height, screenshot_mime_type, capture_id}` | No | overlay | PNG even when the file is named `.jpg`; `max_dimension` works; covered windows captured. **`screenshot_format` is refused as an unknown argument.** Minimized window: `screenshot_error`, advising `bring_to_front`; minimized Calculator read as empty with `degraded_reason: ax_tree_empty` |
| `click` | A, ~0.45 s with the cursor, 3–4 ms with it off | No | **seen** | WinForms, XAML, Explorer: UIA Invoke/Select. Edge, VS Code: posted click, works. On an Explorer file it opens the file. `x,y` needs a picture of the window at its current size (`screenshot_context_missing`). Minimized: refused `window_minimized`. **A click that opens a modal dialog got no reply in 40 s**, and the next read of that app took 27.9 s (until the dialog closed). Diffs showed effects |
| `right_click` | A | No | overlay | Opened WinForms and Explorer context menus (diff shows the popup's rows). Edge at `x,y`: refused `background_occluded` |
| `double_click` | A | No | overlay | WinForms received `clicks=2` |
| `drag` | A, ~0.9 s | No | overlay | WinForms got button-down and button-up at the two ends, but no move with the button held. Not tried elsewhere |
| `scroll` | A | No | overlay | By element: UIA scroll works (list moved; reply says "1 ticks" for `by:page`). At `x,y` on WinForms, and on Chromium either way: refused `background_unavailable` |
| `type_text` | A | No | overlay | By element: **writes the whole value as old + new** (appends at the end, not at the caret; `type_text.rs:441-450`); confirmed in WinForms and Notepad. **On a filled password field it replaced the content** (the old value reads as empty). Without element: posted characters, `unverifiable` (landed in Calculator). Chromium: refused, with or without element |
| `set_value` | A, ~17 ms | No | overlay | Works in WinForms, Notepad, Edge (page got `input`). VS Code editor: accepted, nothing changed (its accessibility mode was off) |
| `press_key` | A | **Yes, whenever sent with `element_token` to WinForms or Notepad (4 of 4), and left there** | overlay | Without element: posted, front unchanged (Calculator took the digit). Chromium: refused `background_unavailable` |
| `hotkey` | A | No | overlay | Win32: "Pressed", but WinForms received `ControlKey` then plain `P`: **modifiers did not apply**, and the menu shortcut did not fire. XAML without a matching accelerator, and Chromium: refused |
| `invoke_menu` | A; refusals `menu_path_unavailable` | **Yes, every call (4 of 4), including refused ones**; the driver gave it back after ~0.2–0.3 s | overlay | `File > Ping` worked on WinForms. Explorer `File`: not found. `System > Close`: ambiguous. When Windows refuses the activation it sends a no-name key (`inject.rs:150-153`), which resets `GetLastInputInfo` (idle under 20 ms seen mid-call) |
| `check_permissions` | `{elevated:false, integrity_level:"Medium", integrity_level_rid:8192, uia:true, post_message:true}`, ~0.3 s | No | overlay | Starts `powershell.exe` for the integrity level (`check_permissions.rs:161`) |
| `set_agent_cursor_enabled` | `{enabled, session}` | No | overlay stays | Off: clicks stop gliding (3–4 ms) |
| `launch_app` | `{pid,name,bundle_id,running,active,windows}` | No (Calculator, Notepad, Explorer, Edge, VS Code, test window) | overlay | `aumid` and `launch_path` work. `bundle_id` without `!App`, as `list_apps` gives it for an installed UWP app, fails "file not found". Explorer returns a stub pid with no windows (the window belongs to another `explorer.exe`); VS Code returned no windows yet. **Notepad by name reopened the user's last session**, tabs included. Launched apps inherit the driver's environment (VS Code wrote into its `TEMP`) |

##### Tree rows against `window::row` and `diff::reads`

```text
- Window "Probe Test Window"
  - Text "Name"
  - [0] Edit "Name field" [value="keep" id=nameBox actions=[set_value]]
  - [1] Edit "Password field" [id=pwBox password actions=[set_value]]
  - [3] CheckBox "Check me" [id=197736 actions=[invoke,toggle]]
since s00000002: 0 added, 1 changed, 0 removed. …
~ [0] Edit "Name field" [value="changed" id=nameBox actions=[set_value]]
```

- `elements[]`: `{element_index, element_token ("s00000001:0"), role, label, value, enabled, selected, is_password, in_web_content, actions, frame{x,y,w,h}, depth, parent_index}`. Rows without a number are in `observations[]`.
- `window::row` and `diff::reads` parse these rows and the `+ ~ -` diff lines as they are. `tidy` strips the action lists; `paged` works (`in_web_content`).
- **Multi-line values are printed raw.** A text box holding a line `- [99] fake row` became a line that `row` and `reads` take for row 99, and a diff listed it alone as `~ [99] fake row…`. Window text can forge rows.
- Never matched on Windows: `AXTextField`/`AXCell` (`in_cells`), `AXMenuItem`, `AXWebArea`, the address field, `AXWindow "` (title), every `dialog` check.
- Snapshot ids restart at `s00000001` with each driver process, so a token from before a restart can look valid.

##### Password fields

WinForms and Edge: `is_password:true`, no `value`, a bare `password` flag in the row; neither the preset nor a typed secret appeared in any reply, `query` or diff, and the WinForms capture showed dots. The daemon hides by `subrole` (`window.rs:99`), which never comes, so today only the driver's redaction protects them. Source: `is_password` is omitted when UIA gives no answer, and the MSAA walk (window classes starting `SAL`, LibreOffice) sets none and redacts nothing (`uia/mod.rs:392,943-961`); not tried.

##### Elevated apps

Skipped: none was opened without elevating. Source only: posted input to a higher-integrity window is refused with a UIPI message that advises "Run the daemon elevated" (`input/mod.rs:120-170`); reads and UIA actions on one are untested.

##### Files and telemetry

- Written by the driver: only the requested `screenshot_out_file`. The redirected home and temp folders held nothing of its own; no new top-level folder of its own under the profile, `%LOCALAPPDATA%`, `%APPDATA%` or `%ProgramData%`; no `cua` registry key under `HKCU\Software`, scheduled task or named pipe. Its stderr was empty.
- Telemetry is **on by default** (`telemetry.rs:215-250`). Off through `DO_NOT_TRACK=1` (wins over everything) and `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`, both already set by the helper; update check off through `CUA_DRIVER_RS_UPDATE_CHECK=false`. Two checks during the run showed no TCP or UDP endpoint on the driver (snapshots, not a traffic capture).

##### Not tested

Elevated apps; locked session, remote desktop, secure desktop; `cua-driver.exe` without its sibling files; SmartScreen; a second monitor or display scaling above 100%.

##### Findings for jobs 2–6

| Job | Must fix |
| --- | --- |
| 2 | `idle` can't trust `GetLastInputInfo` alone: the driver injects a key on some activations. `restore` needs more than `SetForegroundWindow` (a plain one was refused; attaching to the front thread, then an Alt tap, worked in the probe). Keep the kill-on-close job and the telemetry variables; don't redirect `TEMP` or the profile, launched apps inherit them |
| 3 | Ready from `uia`, not Mac grants; don't poll `check_permissions` (PowerShell each time). All binaries are signed: pin sha256 per file, and don't reject on the certificate's end date |
| 4 | `shot.rs:99` sends `screenshot_format`, so **every screenshot is refused**; the file is PNG. Hide `is_password` rows ourselves, and treat an unflagged MSAA window as unsafe. Escape or join multi-line values before `row`/`reads`. Map UIA roles. Name UWP windows by the hosted app. Reword minimized and `bring_to_front` advice |
| 5 | Identity by exe path (UWP shows as `ApplicationFrameHost`). Launch by `aumid` or `launch_path`, not the listed `bundle_id`. Find the window after launch; the returned pid may be a stub. Decide Notepad (it restores the user's tabs) |
| 6 | `press_key` with `element_token` takes the front and keeps it (`typing.rs:106` sends it): don't send it, or refuse. `invoke_menu` always takes the front: refuse it, per the user's decision. Don't trust posted `hotkey`. Chromium gets no background typing, keys or scroll: only `set_value`, which replaces the value. `type_text` by element appends, and wipes a password field: refuse filled and password fields. A modal-opening click outlasts the 20 s call limit (`computer.rs:33`) and must not restart the driver or repeat. `drag` may not drag. A click on a file opens it. A posted Escape did not close an Explorer context menu. Strip the driver's `hint`/`delivery_mode:"foreground"` advice. Void tokens when the driver restarts |

### Job 2: Helper exe for Windows
- Owns: `crates/computer/` (`main.rs`, new `win.rs`, `Cargo.toml`).
- Do: remove the exit for Windows (Linux still exits); driver at `<helper folder>\cua-driver.exe`; accept only a daemon of the same user (`wire::same_user`) whose exe is in this data folder's `bin`; driver in a kill-on-close job with no console window; own calls `front`, `restore`, `hit`, `idle`; clear widening environment variables (scripts, unrestricted mode); refuse when elevated.
- Accept: common checks; started with `--data <test folder>` it connects to that daemon; ending it in Task Manager ends `cua-driver.exe`; a daemon from another folder is refused.
- macOS: the `mac` module and `ax.rs` untouched.
- **Done** (`win.rs`, `main.rs`'s `cfg(windows)` lines). It refuses to run elevated or if the token cannot be queried. Per-monitor DPI keeps its points aligned with the driver's frames. `ours` requires `wire::same_user` and the exact canonical `<data>\bin\<current>\brigadierd.exe` path. Authenticode publisher verification is the Windows counterpart to the Mac team check when signed builds are available. The helper joins a kill-on-close job before spawning the suspended driver, which inherits the job at creation. The job allows the driver's own children to leave once the driver is contained. Every `CUA_DRIVER_*` variable is cleared except the two that refuse scripts and unrestricted mode, which are set. `idle` uses low-level keyboard and mouse hooks that skip injected input. If either hook fails to install or the hook thread's message loop ends, it always reports recent activity. `restore` tries a plain foreground request first, then one attached to the front window's thread, then one after a key with no name, and never a different pid's window. No console window (`windows_subsystem`).
- Checked live, on a test data folder: started with `--data` it connected. Against a stand-in daemon, `front`, `restore` (own window back in front, another pid refused), `hit` (UIA chain up to the window) and `idle` (an injected move not counted) worked, and an unknown call was refused. Ending the helper ended `cua-driver.exe`, and the daemon started a fresh pair. A daemon run from outside the data folder's `bin` was refused with "the daemon isn't this data folder's".
- Review recheck on isolated data: the current build was accepted and the same binary run from a different folder under `bin` was refused. Windows reported both the helper and driver in a job, with the driver's console child outside it. Ending the helper ended the original driver and a new pair reached ready. Hook installation and token-query failures were checked in the code without forcing those errors on the live desktop.

### Job 3: Download, start, stop, status
- Owns: `crates/cli/src/computer.rs`, `computer/{fetch,start,status}.rs` (plus new `*_windows.rs`), `crates/daemon/src/install.rs`, `crates/frames/src/background.rs`, `crates/cli/src/lib.rs`.
- Do: on Windows the manifest has per-file sha256 in place of `cdhash`; unzip with Windows' `tar.exe` into `<data>\computer\<sha256>\`; verify before each start; start the exe directly; stop through `procs::kill_checked` at all four unix-only sites in these files; no grants: `ready` when `check_permissions` says `uia`, `grant` and `test` refused; the helper and driver never counted as a session's background processes; Windows words ("this computer").
- Accept: with a locally served zip (`COMPUTER_USE_URL` at packaging, or a hand-written json): `computer on` goes `downloading` then `ready` and stays ready for a minute; a changed byte in the zip or an exe is refused with the mismatch words; `computer off` leaves no helper or driver in `tasklist`; ending `brigadierd` leaves none; offline shows the offline words.
- macOS: `codesign`, `ditto`, `open` code and the status reply unchanged.
- **Done** (`fetch_windows.rs`, `start_windows.rs`, `cfg(windows)` lines elsewhere). On Windows `computer-use.json` is `{url, sha256, size, files: {"brigadier-computer.exe": sha256, "cua-driver.exe": sha256}}`. The zip holds one folder, `Brigadier Computer Use\`, with those two files: 0.54.0's `cua-driver.exe` needs no DLL beside it. Each launch checks the folder holds exactly those files with exactly those hashes; anything else drops the cache. The helper is started directly, with no window, and refused while Brigadier runs elevated. Its start time is taken at connect, so all four kill sites use `kill_checked`. `uia` is asked once per helper; the status reply's two grant fields both read it. `grant` and `test` are refused, and so is the usage line. In `install.rs`, the build's pin goes to `bin\<build>\computer-use.json`. In `background.rs`, processes in a `Brigadier Computer Use` folder never count as a session's. curl starts windowless and paths are de-`\\?\`d; both are no-ops on macOS.
- Checked live with a locally served zip and a test daemon: `on` went `downloading`, `starting`, `ready` in about 3 s and stayed `ready` for 70 s. A changed byte in the zip was refused with the mismatch words. So was a zip whose own hash was pinned but held an exe with one changed byte. A tampered cached exe and a planted `version.dll` were caught at the next launch, the cache was dropped and downloaded again clean. `off` left no helper or driver, and neither did ending the daemon. Offline showed "Check that this computer is online"; `grant` and `test` were refused.
- Review recheck with the pinned driver and isolated data: `ready` held until helper replacement, then status reported unknown grants until the replacement checked UIA. Windows status now reads grants from the current link. The cache rejects reparse points from `computer` through all unpacked entries and checks each opened file's final path before hashing. Both the cache root and app folder junctions were refused and their targets were preserved. A modified cached executable followed by an offline download reported both the mismatch and offline advice. `computer off` and stopping the daemon each left no session-owned helper or driver. Windows Clippy and formatting still pass. macOS helper and frames Clippy pass, and the CLI's cross-check still stops at the missing `cc` for `libsqlite3-sys`.
- Common checks: `fmt` and Windows `clippy` pass, `ax.rs` diff is empty, and `pnpm typecheck && pnpm build` pass. Mac `clippy` passes for `brigadier-computer` and `brigadier-frames`; `brigadier` and `brigadierd` can't build for Mac on this PC (`libsqlite3-sys` needs `cc`), so CI decides.
- Left over: job 8 must build that zip and json (`scripts/package` is untouched) and put the json beside `brigadierd.exe`. Job 7 must hide the Accessibility and Screen Recording rows on Windows: the reply still carries both, read from `uia`.

### Job 4: Reading (roles, passwords, screenshots)
- Owns: `verbs/{window,diff,shot}.rs` (plus new `verbs/roles.rs`).
- Do: **hide `is_password` rows** in the tree, elements and `since` diffs; map UIA control types wherever `AX*` is matched; detect Chromium without `ps`; crop without `sips` (an image crate already in the tree, else Windows imaging); covered-window words.
- Accept: read Notepad, Calculator, Explorer and an Edge page; a typed password never appears in `read`, `read --query`, the changes after an action, or `--json`; `screenshot --region 0,0,200,100` is exactly 200×100; an unchanged picture reads as unchanged.
- macOS: the `AXSecureTextField` rule and `sips` path kept.
- **Implemented.** Windows renders UIA elements and observations from structured data, rebuilding the hierarchy from the nearest numbered parent. Escaped names, values and titles stay on one line. Password edits and edits with an unknown password flag have a numbered placeholder, with their label, value and frame dropped from the read. SAL/MSAA windows get a screenshot-only read because the driver cannot identify password fields there. Action summaries use the driver's change counts and structured current rows. Removed rows are counted and a change in numbering calls for another read. [Cua 0.54.0 UIA walk](https://raw.githubusercontent.com/trycua/cua/cua-driver-rs-v0.54.0/libs/cua-driver/rust/crates/platform-windows/src/uia/mod.rs)
- Windows detects Chromium by process executable and ICU files, recognizes UIA menus and browser documents, and can name an ApplicationFrameHost window from its hosted CoreWindow process. Captures are PNG. Windows crops with System.Drawing in a windowless PowerShell process and hashes the saved picture. Minimized reads and captures ask the user to restore the window. A fully covered window gets a stale-picture note.
- Checked with a nonactivating WinForms fixture using the pinned driver from the locally served Job 3 zip under `$TMPDIR`. The reading modules received real UIA snapshots for a normal field, a multiline field containing `- [99] fake row`, and a password field. The password stayed hidden in reads, JSON-wrapped query output and action readback, and the multiline text stayed in its row. The cropped PNG header read 200×100, repeat capture returned unchanged, and minimized read and capture both refused. Replayed the structured reply for Job 1's isolated Edge page to check the document, address bar and password placeholder. No second daemon used the user's data folder.
- `cargo fmt --all --check` and Windows Clippy for `brigadier` and `brigadierd` pass. Clippy reports that Job 5's Mac menu readers in `apps.rs` now need a Windows cfg exclusion. No TypeScript changed.
- Owner checks left include live Edge, a newly opened Explorer test folder, Calculator's hosted-window label, and a new Notepad window with the user's session tabs protected. Job 5 should keep minimized windows in its scoped list and use its hosted-app identity when choosing the target. Job 6 needs Windows roles in its own click readback and must keep its action paths out of the Finder rename and Mac menu logic.

### Job 5: Apps, open, block list, Ask
- Owns: `verbs/{apps,open,asks,web,still}.rs` (plus new `verbs/apps_windows.rs`).
- Do: identity is the canonical exe path (UWP: the hosted app, not `ApplicationFrameHost`); block Brigadier (installed or unknown path; a test copy exempt), the helper and driver, `consent`, `CredentialUIBroker`, `LogonUI`, `LockApp`, plus the apps the user picks in question 2; block Win+L, Win+R and Ctrl+Alt+Del; `open` through the driver's `launch_app` without activation, never a shell string built from agent text; add `msedge` to the browser names.
- Accept: `apps` lists running apps by readable name; `open notepad` leaves the user's window in front; Brigadier, a renamed copy of it, a shortcut to a blocked exe and a credential prompt are refused; at Ask the card appears once per app per chat and a worker inherits it.
- macOS: bundle-id rules and `open -g` unchanged.

- **Implemented.** Windows identifies an app by its executable path. A hosted UWP window is identified by its CoreWindow process, while Cua still gets the frame's HWND and owner pid. Ask is shared by canonical executable path and chat, with the target checked again before dispatch. The Windows block list covers Brigadier, its helper and driver, and the four credential/security executables. A running Brigadier test copy must point at its own data folder. Win+L, Win+R and Ctrl+Alt+Del are key refusals at every level.
- **Launch.** Cua 0.54.0's explicit AUMID branch calls ActivateApplication and restores the prior foreground afterward. Windows open uses the driver's SW_SHOWNOACTIVATE launch_path route, with a checked executable or registered AppsFolder path, and observes foreground during launch. It refuses on observed activation. Windows can still let an app activate itself asynchronously. Shortcut targets are resolved before the check, and shortcut parameters are dropped. Windows are matched by executable after launch, including a stub pid handoff. Notepad is permitted and can restore its saved tabs.
- **Checked live with isolated data and a locally served pinned zip.** A new WinForms fixture with single-line, multiline and password fields opened in the background, was read, and appeared by name in apps. Brigadier, a renamed Brigadier exe, a shortcut to it, the security prompt names, the driver name and all three system chords were refused. One Ask card appeared before launch. A repeated read and a second worker in the same chat reused the approval. Test processes exited. Packaged Notepad and Calculator manifest identities were checked without opening either.
- **Real-app checks for the owner.** Observe cold Notepad restoring its tabs behind the current window, Calculator's hosted window attribution, an isolated local Edge page and an Explorer test folder. The live probe exercised the fixture only. A separately running Brigadier test copy and the Mac runtime also remain to check. Job 6 owns the unused Windows CLICK and MODIFIER constants in act.rs after gating the Mac launch watch.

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

- **Done.** Windows shows Computer use under “This computer” and offers `/computer` in the composer. Setup follows the helper's state, with the administrator note and no grant rows or screen test. Settings search uses the same Windows rows the page shows. The notification-area icon gets a dot while a chat holds the computer.
- Checked on Windows with `brigadier show` and an isolated Vite preview using fixture replies. The enable switch went `ready` → `off` → `ready`; search found Show cursor and neither grant. The `darwin` preview showed “This Mac”, both grants, Test screen access, and the original `/computer` description. The Windows tray icon, menu text, Stop and Open chat callbacks were checked with an Electron stub. `cargo fmt --all --check`, Windows `cargo clippy --locked --offline --target x86_64-pc-windows-msvc -- -D warnings`, `pnpm typecheck`, and `pnpm build` passed.
- Left for Job 8: include `app/main/icons/tray-win-active.ico` in the Windows file allowlist in `scripts/package` and verify the live Windows notification-area dot, Stop and Open chat in the packaged app. No real apps were driven for this UI job. The native macOS release pass is still due.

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
