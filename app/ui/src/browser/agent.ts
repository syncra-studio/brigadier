import { setBrowserHandler } from "../daemon";
import { run } from "../onboarding/api";
import { newId } from "../session/store";
import { closeTab, driveTab, selectTab, setTabProfile, setTabUrl, type Tab, tabsOf, tabsRead, userTab } from "../shell/tab-store";
import { agentCapture, agentDrive, agentEvents, agentLoad, agentPdf, agentRequest, agentRun, agentShown, waitFrom } from "./hands";
import { agentPage, go } from "./layer";
import { askOf, DOING, errorOf, failed, type Result, urlOf, withDialogs } from "./agent-answer";
import { backgroundBounds, cancelAgentTabCleanup, cancelTabCleanup, closeGoneAgentTabs, idsNow, installAgentTabCleanup, messageOf, READ_MOST, runFillSecret, runResize, sameAddress, scheduleAgentTabCleanup, waited, wakeDevice, withPopups } from "./agent-extras";
import { devOf } from "./dev";
import { downloadsOf, installDownloads } from "./downloads";
import { loaded, settled, shownPage, START_MS, wait } from "./agent-load";
import { typing, writing } from "./focus-guard";
import { agentDoing } from "./overlay";
import { browserPage, closeBrowserPage, loadStarts, openPage, pageReady } from "./pages";
import { endPasskeys } from "./passkeys";
import { askedOf, devToolsOpen, driverOf, handBack, isPaused, levelOf, onPauseChanged, pausedFor, setLevel, type SignInStop } from "./pause";
import { onProfileChanged, resolveProfile } from "./profiles";
import { canVaultSignIn, goesOn, signInCleared, signInStopOf, stopAgent, stoppedWords } from "./sign-in";
import { screenCall } from "./screen";
import { isWindow, tabOf, windowOf, windowsOf } from "./windows";

/**
 * Agents' browser calls (crates/cli/src/browser.rs), as the app runs them, ported from the old app's agentBrowser: a
 * call comes from the daemon, runs on a Browser tab of its session and is answered. `open` uses the agent's tab on that
 * page, else its own tab, else (or with `--new`) makes a Browser tab behind the one in front, with the user's sign-ins;
 * acting works only on the calling agent's own tab. The user's own tabs may be read and shown, never worked.
 */

type Op = Record<string, any> & { op: string };
type Call = { id: string; owner: string; driver: string; label: string; op: Op };

const holdChangeFailed = (error: unknown) => console.error("changing an agent's hold of a tab failed", error);

/** Runs the daemon's calls in this window, and gives the agent its hold back or takes it as the user does. */
export function installBrowserAgent(): void {
  // A call right after its session's turn ended waits for that end's void, 2 s at most; a slower end stops at the call.
  const ending = new Map<string, Promise<unknown>>();
  const begun = new Map<string, number>();
  setBrowserHandler((frame) => {
    const call = frame as Call;
    if (call.op.op.startsWith("screen_")) {
      void screenCall(call.owner, call.op, (tab) => { takenBack(tab); if (isPaused(tab)) handBack(tab); }).then((result) => run(["browser", "answer", call.id, JSON.stringify(result)]), (error) => run(["browser", "answer", call.id, JSON.stringify({ result: "failed", message: String(error) })])).catch(holdChangeFailed);
      return;
    }
    const before = ending.get(call.driver) ?? Promise.resolve();
    if (call.op.op === "gone") setLevel(call.driver);
    else if (typeof call.op.level === "string") setLevel(call.driver, call.op.level);
    if (call.op.op === "gone") {
      ending.delete(call.driver);
      begun.delete(call.driver);
      return closeGoneAgentTabs(call.driver);
    }
    // Offscreen thumbnail capture of an HTML mockup: main's, no tab and no hold.
    if (call.op.op === "check") return void window.brigadierShell.checkMockup(String(call.op.url), call.op.viewport).catch((error) => ({ ok: false, blank: true, fatal: [messageOf(error)], errors: [], png: null })).then((result) => run(["browser", "answer", call.id, JSON.stringify(result)])).catch(holdChangeFailed);
    if (call.op.op === "audit") return void window.brigadierShell.auditPage(call.op).catch((error) => ({ result: "failed", message: messageOf(error) })).then((result) => run(["browser", "answer", call.id, JSON.stringify(result)])).catch(holdChangeFailed);
    if (call.op.op === "end") return void ending.set(call.driver, before.then(() => Promise.race([endTurn(call, begun), wait(2000)])).catch(holdChangeFailed));
    cancelAgentTabCleanup(call.driver);
    const ran = before.then(() => (begun.set(call.driver, (begun.get(call.driver) ?? 0) + 1), runCall(call)));
    // Its next calls wait for the page an open goes to, so two opens at once go on in its tab one after the other.
    if (call.op.op === "open") ending.set(call.driver, Promise.race([ran, wait(50_000)]).catch(holdChangeFailed));
    void ran.then((result) => run(["browser", "answer", call.id, JSON.stringify(result)])).catch(holdChangeFailed);
  });
  // The user took a tab over: the agent's hold of its page goes at once, so what they do is their own. Continue gives
  // it back as it was, except that refs from before the user's turn are void.
  onPauseChanged(({ paused }, before) => {
    for (const tab of Object.keys(paused)) {
      if (!(tab in before.paused)) agentDrive(tab, false, false, () => !isPaused(tab)).catch(holdChangeFailed);
    }
    for (const tab of Object.keys(before.paused)) {
      if (!(tab in paused) && driverOf(tab)) agentDrive(tab, true, true).catch(holdChangeFailed);
    }
  });
  onProfileChanged(({ tabId, reason }) => profileChanged(tabId, reason));
  installAgentTabCleanup();
  installDownloads();
}

/**
 * The agent's turn ended (crates/cli/src/browser/hub.rs): it lets go of its tabs, which stay open in its group, the
 * user's to use until its next turn, as Claude in Chrome's [D894 D901].
 */
async function endTurn({ owner, driver }: Call, begun: Map<string, number>): Promise<void> {
  const calls = begun.get(driver), stale = () => begun.get(driver) !== calls;
  await tabsRead(owner);
  if (stale()) return;
  const mine = browserTabs(owner).filter((tab) => tab.driver === driver || !tab.driver);
  // A tab waiting for the user's Done outlives the turn, a worker's too: Done wakes its agent there (pause.ts).
  await Promise.all(mine.map((tab) => agentDrive(tab.id, false, false, stale).catch(holdChangeFailed)));
  const cleanable = mine.filter((tab) => tab.driver === driver && !tab.given).map((tab) => tab.id);
  if (!stale()) scheduleAgentTabCleanup(owner, driver, cleanable);
}

/** Its page goes with it: a tab of a session not on screen has no view whose unmount would close it. */
function closeAgentTab(owner: string, tab: string): void {
  closeTab(owner, tab);
  closeBrowserPage(tab);
}

/** Ends a request for the user's help without handing the page back to the agent. */
function closeAskedTab(owner: string, tab: string, keep: boolean): Result {
  if (keep) {
    userTab(owner, tab);
    takenBack(tab);
  } else {
    closeAgentTab(owner, tab);
  }
  handBack(tab);
  return { result: keep ? "keptByUser" : "closed", tab };
}

type Moved = "switched" | "deleted";
const profileWords = (reason: Moved) =>
  `profile_changed: ${reason === "switched" ? "the user switched this tab to another profile" : "this tab's profile was deleted, so it moved to another profile"}. Your refs are void and what it's signed in to may differ. Nothing was done: read it again before going on, and don't assume you are still the same user on the site.`;

/** The calls under way on a tab, each with its agent, cancelled when its profile changes. */
const underWay = new Map<string, Map<(result: Result) => void, string>>();
/** Tabs whose agent has yet to hear that the profile changed, and why, which it hears once. */
const moved = new Map<string, Moved>();

/**
 * A move takes tab `tab` to another profile, about to close its page. Calls under way end now, the hold goes, and the
 * agent's next call, in this turn or a later one, hears it once if none of its own was under way to hear it: it
 * mustn't carry on as someone else.
 */
function profileChanged(tab: string, reason: Moved): void {
  const driver = driverOf(tab)?.driver;
  if (!driver) return;
  agentDrive(tab, false).catch(() => {});
  const calls = underWay.get(tab);
  if (![...(calls?.values() ?? [])].includes(driver)) moved.set(tab, reason);
  for (const end of calls?.keys() ?? []) end(failed(profileWords(reason)));
  calls?.clear();
}

const TAKEN_BACK = "taken_back: the user took this tab back, so it's theirs now and nothing more was done. You may read it, not act in it.";

/** The user took tab `tab` back from its agent [D775]: the hold goes, and what was under way there ends now. */
export function takenBack(tab: string): void {
  agentDrive(tab, false).catch(() => {});
  for (const end of underWay.get(tab)?.keys() ?? []) end(failed(TAKEN_BACK));
  underWay.get(tab)?.clear();
}

/** An in-flight call the user's take-over or DevTools overtook. */
function pausedAnswer(answer: unknown, tab: string): Result | null {
  if (typeof answer !== "object" || !answer || !("paused" in answer)) return null;
  return answer.paused === "devtools" ? failed(PAUSED_DEVTOOLS) : { result: "paused", tab };
}

const PAUSED_DEVTOOLS = "Paused: DevTools open. The user has this tab; nothing was done. Calls on it answer devtools_open until they close DevTools and press Continue; `events` still works. Your refs on it are void then: read it again.";
const DEVTOOLS_OPEN = "devtools_open: DevTools is open on this tab, so nothing was done, and it stays open. `events` still works. It goes on when the user closes DevTools and presses Continue.";

const notCancelled = () => {};

/** Reference-counted active calls per tab so a fast read/events call doesn't clear another call's doing label. */
const activeCalls = new Map<string, number>();

/** What `call` comes to on its tab. */
async function runCall(call: Call): Promise<Result> {
  const tab: string | null = typeof call.op.tab === "string" ? tabOf(call.op.tab) : null;
  const closes = call.op.op === "close";
  const change = tab !== null && !closes && driverOf(tab)?.driver === call.driver ? moved.get(tab) : undefined;
  if (tab !== null && change) {
    moved.delete(tab);
    return failed(profileWords(change));
  }
  let end: (result: Result) => void = notCancelled;
  const cancelled = new Promise<Result>((resolve) => { end = resolve; });
  // A close that makes the tab the user's cancels the other calls on it.
  if (tab !== null && !closes) underWay.set(tab, (underWay.get(tab) ?? new Map()).set(end, call.driver));
  if (tab !== null) activeCalls.set(tab, (activeCalls.get(tab) ?? 0) + 1);
  try {
    return await Promise.race([perform(call), cancelled]);
  } catch (error) {
    return failed(messageOf(error));
  } finally {
    if (tab !== null) underWay.get(tab)?.delete(end);
    if (tab !== null) {
      const left = (activeCalls.get(tab) ?? 1) - 1;
      if (left <= 0) {
        activeCalls.delete(tab);
        agentDoing(tab, null);
      } else activeCalls.set(tab, left);
    }
  }
}

const browserTabs = (owner: string) => tabsOf(owner).tabs.filter((tab) => tab.kind === "browser");

async function perform({ op, owner, driver, label }: Omit<Call, "id">): Promise<Result> {
  await tabsRead(owner);
  if (op.op === "open") {
    // Explicit --tab always targets that tab; --subprofile always opens a fresh isolated tab.
    const wantSub = typeof op.subprofile === "string";
    if (op.named) return perform({ op: { ...op, op: "navigate", tab: op.tab }, owner, driver, label });
    // `profile` (hub/user_data.rs), the user's yes behind it: only a tab already on that profile is gone on in. With none,
    // the lead takes a worker's tab only on the profile its own would open on: the yes for another was that worker's.
    const own = driver === owner && typeof op.profile !== "string" ? (await resolveProfile(owner, { url: String(op.url) })).profile : null;
    const onIt = (tab: Tab) => (typeof op.profile === "string" ? tab.profile === op.profile : tab.driver === driver || !tab.profile || tab.profile === own);
    const pausedMine = !op.new && !wantSub ? browserTabs(owner).find((tab) => tab.driver === driver && !tab.given && isPaused(tab.id) && onIt(tab)) : undefined;
    if (pausedMine) return { result: "paused", tab: pausedMine.id };
    // `anew` (hub.rs): only its own tab, loaded again, or a new one. A worker never takes another worker's tab; the lead may.
    const there = op.new || op.anew || wantSub ? undefined : browserTabs(owner).find((tab) => Boolean(tab.driver) && (tab.driver === driver || driver === owner) && sameAddress(tab.target, op.url) && !isPaused(tab.id) && onIt(tab));
    const mine = browserTabs(owner).filter((tab) => tab.driver === driver && !tab.given && !isPaused(tab.id) && onIt(tab));
    const current = there || op.new || wantSub ? undefined : mine.find((tab) => tab.id === tabOf(String(op.tab))) ?? mine.at(-1);
    if (current) return perform({ op: { ...op, op: "navigate", tab: current.id }, owner, driver, label });
    const tab = there?.id ?? `t-${newId()}`, fresh = !there || !browserPage(tab);
    cancelTabCleanup(tab);
    driveTab(owner, tab, op.url, driver);
    if (!there && typeof op.profile === "string") setTabProfile(owner, tab, op.profile);
    agentDoing(tab, DOING.open);
    try {
      const partition = typeof op.subprofile === "string" ? op.subprofile : undefined;
      if (fresh) await openPage(owner, tab, op.url, backgroundBounds(), false, partition);
      await agentDrive(tab, true);
      if (fresh) await loaded(tab);
      return await page(tab, owner, driver);
    } finally {
      agentDoing(tab, null);
    }
  }
  if (op.op === "tabs") {
    const { active } = tabsOf(owner);
    const tabs = await Promise.all(browserTabs(owner).flatMap((each) => {
      const shown = browserPage(each.id);
      const whose = { driver: each.driver ?? "", paused: isPaused(each.id), asked: Boolean(askedOf(each.id)) };
      const opened = windowsOf(each.id).map(({ id, title, url }) => ({ id, title, url, ...whose, front: false, window: true }));
      return [{ id: each.id, title: shown?.title ?? "", url: shown?.url || each.target || "", ...whose, front: active === each.id }, ...opened];
    }).map(async (each) => ({ ...each, device: devOf(each.id).device, ...(await agentShown(each.id, each.url, each.title)) })));
    return { result: "tabs", tabs };
  }
  const id = tabOf(String(op.tab));
  const tab = browserTabs(owner).find((each) => each.id === id);
  if (!tab) return failed(`There is no tab ${op.tab} in this session now: open one with \`brigadier browser open <url>\`.`);
  const opened = isWindow(op.tab) ? op.tab as string : null;
  if (opened && !windowOf(opened)) return failed(`The window ${opened} closed. Its tab is ${tab.id}.`);
  if (opened && TABS_ONLY.has(op.op)) return failed(`\`${op.op}\` works on a tab, not on a window its page opened: ${opened} is one, of ${tab.id}.`);
  // Showing never moves the window or the session: only which tab the session has in front, once the user isn't typing.
  if (op.op === "show") {
    const behind = writing() && tabsOf(owner).active !== tab.id;
    if (!behind) selectTab(owner, tab.id);
    return { result: "shown", tab: tab.id, behind };
  }
  if (op.op === "close") {
    const stop = askedOf(tab.id);
    if (stop && tab.driver === stop.driver && (driver === stop.driver || driver === owner)) {
      const leaves = tab.given && !stop.used ? unapproved(tab.id, op, "leave") : null;
      return leaves ?? closeAskedTab(owner, tab.id, stop.used === true || tab.given === true);
    }
    if (isPaused(tab.id) && !devToolsOpen(tab.id)) return { result: "paused", tab: tab.id };
  }
  // Worked only by its own agent, which the user's input in the tab pauses.
  const users = tab.driver !== driver;
  if (users && !READ_ONLY.has(op.op))
    return failed(tab.driver
      ? driver !== owner
        ? `Tab ${tab.id} was opened by another agent: you may read it. Open your own with \`brigadier browser open <url>\`.`
        : `Tab ${tab.id} was opened by another agent: you may read it. To work in it, \`brigadier browser open\` its address; that goes on in this tab.`
      : `Tab ${tab.id} is the user's: you may read it, not click, type, navigate or close it. Open your own with \`brigadier browser open <url>\`.`);
  if (devToolsOpen(tab.id) && op.op !== "events") return failed(DEVTOOLS_OPEN);
  // The user took it over: nothing is done until they press Continue.
  if (!users && isPaused(tab.id)) return { result: "paused", tab: opened ?? tab.id };
  // Its page goes with a restart: it loads again where it was. The user may take it over meanwhile.
  if (!pageReady(tab.id)) {
    await openPage(owner, tab.id, browserPage(tab.id)?.url || tab.target || "about:blank", backgroundBounds());
    await loaded(tab.id);
    await wakeDevice(tab.id).catch(() => {});
    if (op.op === "close" && (isPaused(tab.id) || driverOf(tab.id)?.driver !== driver)) return perform({ op, owner, driver, label });
    if (!users && isPaused(tab.id)) return { result: "paused", tab: opened ?? tab.id };
  }
  // A tab the user gave asks before its page is left or it closes, at Ask only, as a script does [C41, D70].
  const leaves = tab.given && ["navigate", "go", "close"].includes(op.op) ? unapproved(tab.id, op, "leave") : null;
  if (leaves) return leaves;
  if (!users && op.op !== "close") {
    const doing = DOING[op.op] ?? (op.op === "fillSecret" ? "Filling a saved login" : null);
    if (doing) agentDoing(tab.id, doing);
    await agentDrive(tab.id, true);
    // The user may take it over as the debugger comes on.
    if (isPaused(tab.id)) return { result: "paused", tab: opened ?? tab.id };
    if (!["ask", "request", "pdf"].includes(op.op) && !READ_ONLY.has(op.op)) endPasskeys(tab.id);
  }
  // A tab another works is only read: not scrolled for a picture of a part out of view.
  const result = await act(opened ?? tab.id, users ? { ...op, mayScroll: false } : op, owner, label, driver);
  return !tab.driver && result.result === "page" ? { ...result, user: true } : result;
}

/** The calls that only look, which work on any tab of the session. */
const READ_ONLY = new Set(["read", "screenshot", "events", "wait", "downloads"]);
/** The calls a window a page opened doesn't take. */
const TABS_ONLY = new Set(["navigate", "go", "eval", "ask", "show", "close", "resize"]);

async function act(tab: string, op: Op, owner: string, label: string, driver: string): Promise<Result> {
  switch (op.op) {
    case "events": {
      const { lines, next, dropped, hidden } = await agentEvents(tab, Number(op.since), op.kinds, op.types) as Record<string, unknown>;
      return { result: "events", tab, lines, next, dropped, hidden };
    }
    case "request": {
      const answer = await agentRequest(tab, Number(op.id)), error = errorOf(answer);
      return error ? failed(error) : { result: "request", tab, text: String((answer as { text?: unknown }).text ?? "") };
    }
    case "pdf": {
      const answer = await agentPdf(tab), error = errorOf(answer);
      if (error) return failed(error);
      const { pdf, url } = answer as { pdf: string; url: string };
      return { result: "pdf", tab, url: (await agentShown(tab, url)).url, pdf };
    }
    case "downloads":
      return { result: "downloads", tab, going: await downloadsOf(driver) };
    case "navigate":
    case "go": {
      // A page's beforeunload may keep it (main's browserAgentActivity.ts tells so among its navigations).
      const since = Number((await agentEvents(tab, Number.MAX_SAFE_INTEGER, []) as { next?: unknown }).next);
      if (op.op === "navigate") {
        loadStarts(tab);
        agentLoad(tab, op.url);
        await loaded(tab);
      } else {
        const started = Date.now();
        go(tab, op.action);
        await settled(tab, started);
      }
      const { lines } = await agentEvents(tab, since, ["navigation"]) as { lines?: string[] };
      const stayed = lines?.some((line) => line.endsWith("the page asked to stay (unsaved changes), so it didn't leave"));
      return stayed ? failed("The page asked to stay (unsaved changes); nothing was done.") : page(tab, owner, driver);
    }
    case "read":
      return page(tab, owner, driver, op.target);
    case "wait":
      return waited(tab, op, (id) => page(id, owner, driver));
    case "hover":
    case "scroll": {
      const started = Date.now();
      const answer = await agentRun(tab, { kind: op.op, label, target: op.target, way: op.way });
      const overtaken = pausedAnswer(answer, tab);
      if (overtaken) return overtaken;
      const error = errorOf(answer);
      if (error) return withDialogs(failed(error), answer);
      const left = await settled(tab, started);
      // What a panel scrolled to is at its own middle, not the screen's.
      return withDialogs(await page(left, owner, driver, undefined, (answer as { look?: unknown } | null)?.look), answer);
    }
    case "click":
    case "type":
    case "press":
    case "drag":
    case "upload": {
      const before = idsNow(owner, driver);
      const waited = waitFrom(tab);
      const started = Date.now();
      const ask = (yes: { url: string; for?: string[]; covered?: boolean } | null) => agentRun(tab, {
        kind: op.op,
        label,
        target: op.target,
        ...(op.op === "type" ? { text: op.text, submit: op.submit, options: op.options } : {}),
        ...(op.op === "press" ? { key: op.key } : {}),
        ...(op.op === "click" ? { count: op.count, button: op.button } : {}),
        ...(op.op === "drag" ? { to: op.to } : {}),
        ...(op.op === "upload" ? { files: op.files } : {}),
        modifiers: op.modifiers,
        answer: op.answer ?? undefined,
        allowPassword: op.level === "auto" || op.level === "full",
        confirm: op.confirm,
        declared: op.declared,
        always: op.always,
        approved: yes?.url ?? null,
        approvedFor: yes?.for,
        covered: yes?.covered === true,
      }, waited).catch(async (error: unknown) => {
        // A window may close on the very click, as Approve's does, before the click's own answer comes.
        if (isWindow(tab)) await wait(START_MS);
        if (!isWindow(tab) || windowOf(tab)) throw error;
        return { done: true };
      });
      let answer = await ask(approvedHere(tab, op.approved));
      // Full answers the page's own question yes at once, Auto a sign-in's, for what it asked then: paying and cards always ask.
      const own = askOf(answer);
      if (own && answersItself(op.level, own.reasons)) answer = await ask({ url: urlOf(answer) ?? "", for: own.reasons });
      const overtaken = pausedAnswer(answer, tab);
      if (overtaken) return overtaken;
      const asked = askOf(answer);
      if (asked) {
        const shown = shownPage(tab);
        return { result: "needsApproval", tab, url: urlOf(answer) ?? shown?.url ?? "", generation: agentPage(tab).generation, ...asked };
      }
      const error = errorOf(answer);
      if (error) return withDialogs(failed(error), answer);
      const opened = [...idsNow(owner, driver)].some((id) => !before.has(id));
      const input = answer as { sentAt?: number; delayed?: boolean } | null;
      const key = String(op.key ?? "");
      const delayed = op.op === "press" ? [...key].length === 1 || ["Enter", "Space", "Backspace", "Delete"].includes(key) : input?.delayed !== false;
      const left = await settled(tab, input?.sentAt ?? started, delayed && !opened);
      const after = withDialogs(await withPopups(await page(left, owner, driver), owner, driver, before), answer);
      return left === tab ? after : { ...after, note: [after.note, `The window ${tab} closed; this is its tab.`].filter(Boolean).join(" ") };
    }
    case "eval": {
      // At Ask a run asks: a yes goes with one call, on the page it was given on [D70].
      const shown = browserPage(tab), asked = unapproved(tab, op, "script");
      if (asked) return asked;
      const started = Date.now();
      const answer = await agentRun(tab, { kind: "eval", script: op.script });
      const overtaken = pausedAnswer(answer, tab);
      if (overtaken) return overtaken;
      if (devToolsOpen(tabOf(tab))) return failed(PAUSED_DEVTOOLS);
      const error = errorOf(answer);
      if (error) return failed(error);
      await settled(tab, started, false);
      const { url } = await agentShown(tab, urlOf(answer) ?? shown?.url ?? "");
      return { result: "evaluated", tab, url, text: String((answer as { text?: unknown }).text ?? "") };
    }
    case "screenshot": {
      // The page as this picture has it, for a click at a place in it.
      if (!op.full && !op.ref && op.mayScroll !== false) await agentRun(tab, { kind: "pictured" }).catch(() => null);
      const shot = await agentCapture(tab, { full: op.full, ref: op.ref, mayScroll: op.mayScroll !== false });
      const { url } = await agentShown(tab, shot.url);
      return { result: "shot", tab, url, png: shot.png };
    }
    case "ask": {
      // The tab is the user's until Done; surface it unless the user is actively typing in an input.
      pausedFor(tab, { kind: "ask", what: String(op.what), site: "", key: `ask:${Date.now()}` });
      if (!typing()) selectTab(owner, tab);
      return { result: "asked", tab };
    }
    case "resize":
      return runResize(tab, op);
    case "origins":
      return { result: "origins", tab, origins: await window.brigadierShell.agent({ call: "origins", guest: agentPage(tab).guest }) };
    case "fillSecret":
      cancelTabCleanup(tab);
      return runFillSecret(tab, op, (id) => page(id, owner, driver));
    case "close":
      cancelTabCleanup(tab);
      closeAgentTab(owner, tab);
      return { result: "closed", tab };
    default:
      return failed(`Unknown browser call ${op.op}.`);
  }
}

const ALWAYS_ASK = new Set(["pay", "card"]);
const SIGN_IN_KINDS = new Set(["signIn", "credentials", "oneTimeCode"]);
const answersItself = (level: unknown, reasons: string[]) => level === "full" ? !reasons.some((each) => ALWAYS_ASK.has(each))
  : level === "auto" && reasons.length > 0 && reasons.every((each) => SIGN_IN_KINDS.has(each));

/** The user's yes, while the tab is still on the page it was given on: its address, and what it was for, or that it is one for the session. */
function approvedHere(tab: string, approved: { generation: number; url: string; for?: string[]; covered?: boolean } | undefined): { url: string; for?: string[]; covered?: boolean } | null {
  return approved && approved.generation === agentPage(tab).generation ? approved : null;
}

/** The card's ask, at Ask and Auto, unless the user's yes is for the page the tab is on now. */
const unapproved = (tab: string, op: Op, sensitive: string, url = browserPage(tab)?.url): Result | null =>
  op.asks && (approvedHere(tab, op.approved)?.url ?? null) !== url ? { result: "needsApproval", tab, url: url ?? "", generation: agentPage(tab).generation, sensitive, what: "" } : null;

/** The tab's page, read for the agent, or only its part `target`; `look` is the point it hears what shows at, else the screen's middle. */
async function page(tab: string, owner: string, driver: string, target?: string, look?: unknown): Promise<Result> {
  const { stopped, vaultSite } = await stoppedAt(tab, driver);
  if (stopped) return stopped;
  const taken = () => driverOf(tabOf(tab))?.driver === driver && isPaused(tabOf(tab));
  const TAKEN = "The user took this tab over: what you asked is done, and your next call on it waits until they hand it back.";
  // A page's script waits for its load to end, so one the user took over while it loads is answered unread.
  const loading = taken() ? shownPage(tab) : undefined;
  if (loading?.loading && !devToolsOpen(tabOf(tab)))
    return { result: "page", tab, note: TAKEN, page: { ...(await agentShown(tab, loading.url, loading.title)), generation: agentPage(tab).generation, loading: true, text: "" }, user: false };
  const level = levelOf(driver), answer = await agentRun(tab, { kind: "read", ...(target ? { target } : {}), ...(look ? { look } : {}), max: READ_MOST, allowPassword: level === "auto" || level === "full" });
  if (devToolsOpen(tabOf(tab))) return failed(PAUSED_DEVTOOLS);
  const error = errorOf(answer);
  if (error) return failed(error);
  const read = answer as { url: string; title: string; text: string; at?: number; scrolled?: boolean };
  // A tab no one has on screen follows its page here, so it opens there again after a restart (8192: tabs.rs's URL_MAX).
  if (/^https?:/i.test(read.url) && read.url.length <= 8192 && browserTabs(owner).some((each) => each.id === tab && each.target !== read.url)) setTabUrl(owner, tab, read.url);
  const shown = shownPage(tab);
  const note = taken() ? TAKEN : vaultSite ? `Brigadier Vault has a saved login for ${vaultSite}. Run \`brigadier browser credentials ${vaultSite}\` and \`brigadier browser fill --credential <id> --field both --submit\` to sign in without seeing the password.` : undefined;
  return { result: "page", tab, ...(note ? { note } : {}), page: { ...(await agentShown(tab, read.url, read.title)), generation: agentPage(tab).generation, loading: shown?.loading ?? false, text: read.text, at: read.at, scrolled: read.scrolled }, user: false };
}

/**
 * What the agent hears on a page that stops it: the action it asked for is done, so this is its answer and not `paused`,
 * which the daemon would run again after Continue. Its next call on the tab waits. Only the tab's own agent, `driver`,
 * stops there: another's read of it leaves the tab as it is.
 */
async function stoppedAt(id: string, driver: string): Promise<{ stopped: Result | null; vaultSite?: string }> {
  const tab = tabOf(id);
  if (driverOf(tab)?.driver !== driver) return { stopped: null };
  let stop: SignInStop | undefined = askedOf(tab);
  if (!stop && !isPaused(tab)) {
    const found = await signInStopOf(id);
    if (!found) {
      if (!isWindow(id)) signInCleared(tab);
    } else if (!isWindow(id) && (await canVaultSignIn(found))) {
      return { stopped: null, vaultSite: found.site };
    } else if (!goesOn(tab, found) && stopAgent(tab, { ...found, window: isWindow(id) })) stop = found;
  }
  if (!stop) return { stopped: null };
  // A window that closed meanwhile leaves its tab.
  const at = isWindow(id) && !windowOf(id) ? tab : id;
  const shown = shownPage(at);
  const { generation } = agentPage(at);
  const read = { ...(await agentShown(at, shown?.url ?? "", shown?.title)), generation, loading: shown?.loading ?? false, text: stoppedWords(stop, tab) };
  return { stopped: { result: "page", tab: at, page: read, user: false, stopped: true } };
}
