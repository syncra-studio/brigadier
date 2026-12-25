// The Cards page: what shows over a web page or a device in the panel beside a chat, and the pieces of Review and the composer that come from there.
import { type ReactNode, useRef, useState } from "react";

import { pausedFor, useAgentPause, userUsed } from "../browser/pause";
import { OsRefusedNotice, PermissionPrompt } from "../browser/permission";
import { PrAccessBanner, prAccessSeen } from "../browser/pr-access";
import { signInSeen } from "../browser/sign-in";
import { PageBanners, PausedBanner } from "../browser/toolbar-parts";
import { captured, Captures } from "../device/capture";
import type { Driving } from "../device/driver";
import { DeviceTab, FLAGS } from "../device/tab";
import { AgentChipTile } from "../landing/agent-chip";
import { BriefStrip } from "../review/brief";
import { CommentBox, CommentChip, CommentNote } from "../review/comments";
import { driveTab, useTabs } from "../shell/tab-store";
import type { AgentChip, DiffComment } from "../../../shared/chips";
import type { Device, DeviceState } from "../../../shared/device";
import type { Review } from "../../../shared/review";
import { useRun } from "./demo-daemon";
import { type Group, NOW, picture, Press, type Shown, useStart } from "./demo-parts";
import { FindBar } from "./find-bar";

/** A web page's place in the panel: the bar on top, a plain page under it. */
const Page = ({ children }: { children?: ReactNode }) => (
  <div className="overflow-hidden rounded-settings border border-divider">
    {children}
    <div aria-hidden className="h-40 bg-fill-faint" />
  </div>
);

const USES = { camera: { camera: true, microphone: false }, both: { camera: true, microphone: true }, location: { camera: false, microphone: false, location: true } };
/** Main holds a page's question in the app, so its card goes here on any press that would answer it. */
function Permission({ id, state }: Shown) {
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const refused = state === "refused" || state === "off";
  // The real card's buttons are drawn over the page, so what they do is heard as it leaves them.
  const answered = (event: { target: EventTarget }) => (event.target as HTMLElement).closest("button:not([disabled])") && open && setTimeout(() => setOpen(false));
  return (
    <div onClick={answered} onKeyDown={(event) => event.key === "Escape" && setOpen(false)}>
      <Press label="The page asks" go={() => setTimeout(() => setOpen(true))} />
      <div ref={anchor} className="h-60" />
      {refused ? (
        <OsRefusedNotice id={id} anchor={anchor} refused={open ? { origin: "https://example.com", refused: [state === "off" ? "location" : "camera"], why: state === "off" ? "off" : undefined } : null} />
      ) : (
        <PermissionPrompt id={id} anchor={anchor} asking={open ? { request: 1, origin: "https://example.com", ...USES[state as keyof typeof USES] } : null} />
      )}
    </div>
  );
}

function Paused({ id, state }: Shown) {
  const tab = `${id}-tab`;
  const paused = tab in useAgentPause().paused;
  const driven = useTabs(id).tabs.some((each) => each.id === tab);
  const stop = () => (state === "used" ? userUsed(tab) : pausedFor(tab, { kind: state === "window" ? "signIn" : (state as "ask"), window: state === "window", site: "example.com", key: "k", what: "which of the two calendars is yours?" }));
  useRun(`tabs ${id}`, () => ({ rev: 1, tabs: [{ id: tab, kind: "browser", opener: "chat", target: "https://example.com/tides", driver: "Tide tables" }], active: "chat", groups: {} }));
  useStart(() => driveTab(id, tab, "https://example.com/tides", "Tide tables"));
  useStart(() => (driven ? stop() : undefined), String(driven));
  return <Page>{paused ? <PausedBanner owner={id} id={tab} driver="Tide tables" /> : <div className="p-3"><Press label="The agent stops here again" go={stop} /></div>}</Page>;
}

function Refused({ id }: Shown) {
  useStart(() => (signInSeen(id, { rejected: true }), () => signInSeen(id, { rejected: false })));
  return <Page><PageBanners id={id} onReload={() => {}} /></Page>;
}

function NoAccess({ id, state }: Shown) {
  useRun(`host ${id} account`, () => ({ host: "github.com", account: state === "denied" ? "sam" : null }));
  useStart(() => (prAccessSeen(id, { prUrl: "https://github.com/example/tides/pull/42", host: "github.com", reason: state as "denied" }), () => prAccessSeen(id, null)));
  return <Page><PrAccessBanner id={id} owner={id} /></Page>;
}

const WORDS = "The spring tide comes in before the neap tide, and the tide after that is the highest.";
function Find({ state }: Shown) {
  const [query, setQuery] = useState(state === "none" ? "ebb" : "tide");
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(true);
  const found = query ? WORDS.toLowerCase().split(query.toLowerCase()).length - 1 : 0;
  return (
    <div className="relative h-32">
      <p className="pt-20 text-sm">{WORDS}</p>
      {open ? <FindBar query={query} label={query ? `${found ? (at % found) + 1 : 0} / ${found} results` : null} older={state === "searching" ? "searching" : state === "failed" ? "failed" : null} none={!!query && !found} onQuery={setQuery} onStep={(by) => setAt((was) => was + by + found)} onClose={() => setOpen(false)} /> : <Press label="Find in this chat" go={() => setOpen(true)} />}
    </div>
  );
}

const DEVICE: Device & { booted?: boolean } = { id: "d-1", name: "iPhone 17", os: "iOS 26.0", platform: "ios", booted: true };
const STATES: Record<string, DeviceState> = {
  off: { kind: "off" },
  booting: { kind: "booting", seconds: 8 },
  setup: { kind: "booting", seconds: 40, step: "setup" },
  starting: { kind: "starting" },
  bootTimedOut: { kind: "bootTimedOut", reason: "It didn’t finish starting in 3 minutes." },
  helperFailed: { kind: "helperFailed", reason: "The screen stopped sending pictures." },
  inputFailed: { kind: "inputFailed", reason: "It stopped taking touches." },
  notDownloaded: { kind: "notDownloaded", size: 42_000_000 },
  downloading: { kind: "downloading", done: 14_000_000, size: 42_000_000 },
  downloadFailed: { kind: "downloadFailed", reason: "The disk is full." },
  xcode: { kind: "missing", what: "xcode" },
  runtime: { kind: "missing", what: "runtime", runtime: "iOS 26.0" },
  android: { kind: "missing", what: "androidSdk" },
  elsewhere: { kind: "elsewhere", name: "iPhone 17", chat: "Harbour map" },
};
const Phone = (more: Partial<Parameters<typeof DeviceTab>[0]>) => (
  <div className="flex h-160 flex-col">
    <DeviceTab devices={[DEVICE]} device={DEVICE} apps={[]} logs={[]} state={{ kind: "live" }} {...more} />
  </div>
);
function Standing({ state, go }: Shown) {
  // What its button does next: a download or a start, then a running screen.
  const next = () => {
    go(state === "notDownloaded" || state === "downloadFailed" ? "downloading" : "booting");
    setTimeout(() => go("live"), 4_000);
  };
  return <Phone state={STATES[state] ?? { kind: "live" }} screen={<Screen />} on={{ action: next }} />;
}
function Screen() {
  const [src] = useState(() => picture(7, 402, 874));
  return <img src={src} alt="The app on the phone" className="size-full object-cover" />;
}
const HAND: Driving = { session: "s-tide", title: "Tide tables", hue: 4, working: true, waiting: false, here: true, doing: "Filling in the sign-in form" };
function Hands({ state, go }: Shown) {
  const driving = state === "you" || state === "recording" ? undefined : { ...HAND, working: state !== "waiting", waiting: state === "waiting", here: state !== "other", ...(state === "other" && { title: "Harbour map" }) };
  return <Phone screen={<Screen />} driving={driving} flags={{ ...FLAGS, recording: state === "recording" ? NOW : null }} on={{ takeOver: () => go("waiting"), stop: () => go("you"), continue: () => go("agent"), openChat: state === "other" ? () => go("agent") : undefined, control: (what) => what.control === "record" && go(what.value ? "recording" : "you") }} />;
}
function Saved({ id, state }: Shown) {
  const save = () => captured(id, { path: "/srv/shots/tides.png", ...(state === "video" && { seconds: 12 }) });
  useStart(save);
  return (
    <div className="flex h-60 flex-col">
      <Press label="Take another" go={save} />
      <div className="relative flex-1"><Captures device={id} owner={id} /></div>
    </div>
  );
}

const NOTE: DiffComment = { id: "c-1", path: "src/tides.ts", side: "additions", start: 12, end: 14, excerpt: "const high = Math.max(...levels);", text: "This breaks on a day with no levels." };
function Comment({ state, go }: Shown) {
  const [text, setText] = useState(NOTE.text);
  if (state === "gone") return <Press label="Comment on lines 12 to 14" go={() => go("write")} />;
  const comment = { ...NOTE, text };
  if (state === "write") return <CommentBox start={12} end={14} onCancel={() => go("gone")} onSubmit={(said) => (setText(said), go("note"))} />;
  return (
    <div className="flex flex-col items-start gap-4">
      <CommentNote comment={comment} onRemove={() => go("gone")} />
      <CommentChip comment={comment} onRemove={() => go("gone")} />
    </div>
  );
}

const changedFile = (path: string, flag: object | null = null) => ({ path, from: null, status: "modified", insertions: 24, deletions: 6, binary: false, staged: false, large: false, flag });
const REVIEW = { scope: "uncommitted", base: "main", files: [changedFile("src/tides.ts"), changedFile("src/chart.ts")], insertions: 48, deletions: 12, run: { command: "npm test", exit: 0, at: NOW - 240_000, changed: false } } as unknown as Review;
const BRIEFS: Record<string, Partial<Review>> = {
  good: {},
  bad: { run: { command: "npm test", exit: 1, at: NOW - 240_000, changed: false } },
  stale: { run: { command: "npm test", exit: 0, at: NOW - 240_000, changed: true } },
  none: { run: null },
  careful: { files: [changedFile("src/tides.test.ts", { kind: "test", removed: 3, deleted: false }), changedFile("package.json", { kind: "manifest", removed: 0, deleted: false }), changedFile("db/004_levels.sql", { kind: "migration", removed: 0, deleted: false })] as unknown as Review["files"] },
};

const CHIPS: AgentChip[] = [
  { id: "1", kind: "resolve", conflicts: 3, files: 2, operation: "merging", onto: "main" },
  { id: "2", kind: "run", run: "Tests", failed: "2 jobs failed" },
  { id: "3", kind: "quote", words: "The tide after that is the highest" },
];
function Chips() {
  const [left, setLeft] = useState(CHIPS);
  return <div className="flex flex-wrap gap-2">{left.map((chip) => <AgentChipTile key={chip.id} chip={chip} onRemove={() => setLeft((was) => was.filter((each) => each !== chip))} />)}</div>;
}

export const panels: Group = {
  id: "panels",
  name: "Browser, devices and review",
  entries: [
    { name: "A site asks for your camera", when: "When a web page wants your camera, microphone or location. It goes when you answer or close it.", states: [["camera", "Camera"], ["both", "Camera and microphone"], ["location", "Location"], ["refused", "The computer says no"], ["off", "Location is off"]], Show: Permission },
    { name: "The agent waits for you on a page", when: "When you use a page the agent works on, or it meets something only you can do. It goes when you hand the page back.", states: [["used", "You took over"], ["ask", "It asks you"], ["signIn", "A sign-in"], ["window", "A sign-in window"], ["captcha", "A captcha"], ["rejected", "Sign-in refused"]], wide: true, Show: Paused },
    { name: "A site refused this browser", when: "When Google won’t let you sign in here. It goes when you close it.", wide: true, Show: Refused },
    { name: "You can’t see this pull request", when: "When a pull request opens in the browser and the account there has no access. It goes when you sign in or close it.", states: [["denied", "No access"], ["sign-in", "Not signed in"]], wide: true, Show: NoAccess },
    { name: "Find in a chat", when: "When you press Command F in a chat. It goes on Escape or its cross.", states: [["found", "Found"], ["none", "Nothing found"], ["searching", "Still searching"], ["failed", "Older ones failed"]], Show: Find },
    { name: "A device that isn’t ready", when: "In the device panel before its screen shows. It goes when the screen comes.", states: [["off", "Off"], ["booting", "Starting"], ["setup", "First start"], ["starting", "Screen on its way"], ["bootTimedOut", "Took too long"], ["helperFailed", "Screen lost"], ["inputFailed", "Touch lost"], ["notDownloaded", "Not downloaded"], ["downloading", "Downloading"], ["downloadFailed", "Download failed"], ["xcode", "No Xcode"], ["runtime", "No iOS"], ["android", "No Android tools"], ["elsewhere", "In another chat"], ["live", "Running"]], Show: Standing },
    { name: "Who holds the device", when: "Under a running device. It changes when you or the agent takes over.", states: [["agent", "The agent works"], ["waiting", "Waiting for you"], ["you", "You"], ["recording", "Recording"], ["other", "Another chat"]], Show: Hands },
    { name: "A picture of the device was saved", when: "After a screenshot or a recording. It goes after 3 seconds, later while the pointer is on it.", states: [["picture", "Screenshot"], ["video", "Recording"]], Show: Saved },
    { name: "A comment on changed lines", when: "When you pick lines in Review. The chip above the message field goes when you send or remove it.", states: [["write", "Writing"], ["note", "Added"]], Show: Comment },
    { name: "The facts above the changes", when: "At the top of Review when an agent has worked. It changes with every run and every edit.", states: [["good", "Checks passed"], ["bad", "Checks failed"], ["stale", "Changed since"], ["none", "Nothing run"], ["careful", "Worth a look"]], Show: ({ state }) => <BriefStrip review={{ ...REVIEW, ...BRIEFS[state] }} /> },
    { name: "What waits to go with your message", when: "After you press Fix, Resolve with agent or Ask here. It goes when you send or remove it.", Show: Chips },
  ],
};
