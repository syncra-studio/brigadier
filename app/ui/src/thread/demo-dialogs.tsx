// The Cards page: every question the app asks before it does something, opened by the act that asks it.
import { useState } from "react";

import { ProvidersPage } from "../accounts/providers";
import { PermissionPicker } from "../components/composer/pickers";
import { SwitchAgentDialog } from "../components/composer/switch-agent";
import { Button } from "../components/button";
import { Dialog, DialogContent } from "../components/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { showToast } from "../components/toast";
import { useRerun } from "../landing/action-run";
import { AskLink } from "../mockup/card";
import { NotesColumn } from "../note/list";
import { openRemoveProject } from "../projects/remove";
import { DeleteAsk as ScheduleAsk } from "../scheduled/delete";
import type { Held, Ran } from "../scheduled/state";
import { daemonRun } from "../session/composer";
import { RewindProvider } from "../session/rewind";
import { DeleteForm } from "../sessions/archived";
import { AgentAccessDialog, loadVault, type VaultItem, type VaultPasskey } from "../settings/vault-modals";
import { VaultExplorerDialog } from "../settings/vault-explorer";
import { type Remote } from "../settings/connections";
import { type Device, DeviceRow } from "../settings/connections-device";
import { RemoveDialog, StartDialog } from "../settings/plugins-dialogs";
import { RoutingSettings } from "../settings/routing";
import { SimulatorsPage } from "../settings/simulators";
import { VoiceInput } from "../session/voice";
import { CloseAllDialog, TabMenuItems } from "../shell/chat-tab";
import { CHAT } from "../shell/tab-store";
import { StatusButton } from "../sidebar/foot-menus";
import { DeleteSpaceAsk, deleting, RemoveAllSpacesAsk } from "../sidebar/space-menu";
import { removingAll } from "../sidebar/spaces";
import type { Run } from "../../../shared/actions";
import type { PermissionLevel } from "../../../shared/session/composer";
import type { Schedule } from "../../../shared/schedules";
import type { Item as Plugin } from "../../../shared/plugins";
import { onRun, putLists, putRow, useRun } from "./demo-daemon";
import { type Entry, type Group, NOW, Opens, Press, Rows, type Shown, useChat, useStart } from "./demo-parts";
import type { Item } from "./item";

const GB = 1024 ** 3;
const DAY = 86_400_000;

function DeleteChat({ id, state }: Shown) {
  const rows = [{ id, title: "Tide tables" }, ...(state === "several" ? [{ id: `${id}-b`, title: "Moon phases" }, { id: `${id}-c`, title: "Harbour list" }] : [])];
  useRun(`delete ${id}`, (args) => (args.includes("--check") ? { running: state === "workers" ? ["w-1", "w-2"] : [] } : state === "fails" ? { ok: false, error: "its folder is open in another app" } : { kept_branches: state === "kept" ? ["tide-chart"] : [] }));
  return (
    <Opens label="Delete">
      {(open, setOpen) => (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent showCloseButton={false}>
            <DeleteForm rows={rows} onClose={() => setOpen(false)} />
          </DialogContent>
        </Dialog>
      )}
    </Opens>
  );
}

function RemoveProject({ id, state }: Shown) {
  const worked = state !== "free";
  useStart(() => putRow(id, { project: "p-site", title: "New header", ...(state === "working" && { state: "running", mark: "working" }) }));
  useRun("projects remove p-site", (args) =>
    args.includes("--check")
      ? state === "unread"
        ? { ok: false, error: "the folder can’t be read" }
        : { sessions: worked ? [id] : [], working: state === "working" ? [id] : [], worktrees: worked ? 2 : 0, bytes: 1.4 * GB, merged: worked ? 3 : 0, branches: worked ? [{ id, branch: "new-header" }] : [], notes: worked ? 2 : 0, simulators: worked ? 1 : 0, lost: worked ? [{ ids: [id], files: [".env", "dist/"] }] : [] }
      : state === "fails"
        ? { ok: false, error: "a file in its folder is in use" }
        : { repo: "/srv/site", kept_branches: worked ? ["new-header"] : [] },
  );
  useRun("projects drop-branches", () => ({ branches: { "new-header": "a1b2c3d" }, failed: [] }));
  return <Press label="Remove project…" go={() => void openRemoveProject("p-site")} />;
}

const SPACES = [{ id: "s-home", name: "Home" }, { id: "s-work", name: "Work" }];
/** The spaces there while the entry shows. */
const useSpaces = () => useStart(() => (putLists({ spaces: SPACES }), () => putLists({ spaces: [] })));
function DeleteSpace() {
  useSpaces();
  return (
    <>
      <Press label="Delete space" go={() => deleting.set("s-work")} />
      <DeleteSpaceAsk counts={() => ({ projects: 2, chats: 14 })} />
    </>
  );
}
function RemoveAll() {
  useSpaces();
  return (
    <>
      <Press label="Remove All spaces" go={() => removingAll.set(true)} />
      <RemoveAllSpacesAsk />
    </>
  );
}

const SCHEDULE: Schedule = { id: "sch-1", name: "Morning report", on: true, when: { kind: "daily", time: "08:00" }, next: NOW + DAY, start: [], same: false, runs: [] };
const ran = (n: number, end: string) => ({ run: { at: NOW - n * DAY, turn: `t-${n}` }, at: NOW - n * DAY, end, said: "", row: { id: `r-${n}` } }) as unknown as Ran;
function DeleteSchedule({ state }: Shown) {
  const [asking, ask] = useState(false);
  const runs = state === "new" ? [] : [ran(1, state === "working" ? "working" : "done"), ran(2, "done"), ran(3, "done")];
  const held: Held[] = runs.map((_, at) => ({ chat: `r-${at + 1}`, bytes: 0.4 * GB, ...(state === "unmerged" && at === 1 && { unmerged: { name: "Fix the chart", files: 3 } }) }));
  if (!asking) return <Press label="Delete schedule" go={() => ask(true)} />;
  return <ScheduleAsk schedule={SCHEDULE} name={SCHEDULE.name} ran={runs} held={state === "measuring" ? null : held} onCancel={() => ask(false)} onDelete={(_, said) => (ask(false), showToast(said))} />;
}

const REWINDS: Record<string, object> = {
  files: { restore: true, paths: ["src/chart.ts", "src/tides.ts"], hand: [], leftOut: [], nested: [], commits: false },
  edited: { restore: true, paths: ["src/chart.ts", "src/tides.ts", "README"], hand: ["README"], leftOut: ["dist/"], nested: [], commits: true, workers: ["Draw the moon"], merges: ["Draw the moon"] },
  shared: { with: "other", why: "busy" },
  none: { why: "This chat’s folder isn’t a repository, so its files stay as they are." },
};
function Rewind({ id, state }: Shown) {
  const cid = `${id}-ask`;
  const items = [
    { kind: "message", role: "user", text: "Draw the chart as bars.", streaming: false, origin: "user", cid },
    { kind: "message", role: "assistant", text: "The chart now draws bars, one an hour.", streaming: false },
  ] as unknown as Partial<Item>[];
  const store = useChat(id, items, { status: "done", endedAt: NOW }, { rewind: [cid] });
  useRun(`rewind ${id}`, (args) => {
    if (args.includes("--preview")) return REWINDS[state]!;
    if (args.includes("--undo")) return { restored: 2, kept: [] };
    store.set((was) => ({ ...was, items: [], rewind: [] }));
    return { restored: args.includes("--restore") ? 2 : 0, complete: true };
  });
  return (
    <RewindProvider id={id} row={{ id, title: "Tide tables", state: "idle" } as never} offline={false} run={daemonRun} source={store}>
      <Rows source={store} />
    </RewindProvider>
  );
}

const SwitchAgent = ({ state }: Shown) => (
  <Opens label={state === "fork" ? "Fork with Agent B" : "Pick Agent B"}>
    {(open, setOpen) => (
      <SwitchAgentDialog to={open ? "Agent B" : null} fork={state === "fork"} connections={state === "differs" ? { gained: ["Design files"], lost: ["Issue tracker"] } : null} onCancel={() => setOpen(false)} onConfirm={() => setOpen(false)} />
    )}
  </Opens>
);

function FullAccess() {
  const [level, set] = useState<PermissionLevel>("ask");
  return (
    <div className="flex">
      <PermissionPicker value={level} onChange={set} />
    </div>
  );
}

const CloseTabs = ({ id }: Shown) => (
  <>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" />}>The tab’s menu</DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <TabMenuItems owner={id} id="one" order={[CHAT, "one", "two", "three"]} onClose={() => {}} />
      </DropdownMenuContent>
    </DropdownMenu>
    <CloseAllDialog />
  </>
);

const RUN = { id: 7, title: "Draw the tide chart", workflow: "Build", number: 128, attempt: 1, event: "push", actor: "sam", branch: "tide-chart", sha: "a1b2c3d", commit: "Draw the tide chart", pr: 42, state: "failure", createdAtMs: NOW, startedAtMs: NOW } as unknown as Run;
function Rerun({ id, state }: Shown) {
  const { dialog, rerun } = useRerun(id, () => {});
  useRun("host", () => (state === "fails" ? { ok: false, error: "This run is too old to run again" } : {}));
  return (
    <div className="flex gap-2">
      <Press label="Re-run all jobs" go={() => rerun(RUN, false)} />
      <Press label="Re-run failed jobs" go={() => rerun(RUN, true)} />
      {dialog}
    </div>
  );
}

const plugin = (name: string, more: Partial<Plugin> = {}): Plugin =>
  ({ key: name, kind: "server", name, description: "Reads and writes issues.", detail: "https://mcp.example.com", on: true, scope: "all", status: null, sign_in: null, signed_in: null, agents: ["Agent A"], note: null, ...more }) as Plugin;
const RemovePlugin = ({ state }: Shown) => {
  const item = state === "skill" ? plugin("Release notes", { kind: "skill", detail: "/srv/skills/release-notes", folders: ["~/skills/release-notes"] }) : plugin("Issue tracker");
  return <Opens label="Remove">{(open, setOpen) => open && <RemoveDialog item={item} onRemove={() => setOpen(false)} onClose={() => setOpen(false)} />}</Opens>;
};
const StartPlugin = () => (
  <Opens label="Switch it on">{(open, setOpen) => open && <StartDialog items={[plugin("Chart data", { detail: "node tools/chart-data.js", repo: true })]} onStart={() => setOpen(false)} onClose={() => setOpen(false)} />}</Opens>
);

const PHONE = { id: "phone-1", name: "Sam’s iPhone", model: "iPhone 17", os: "iOS 26", paired: NOW - 9 * DAY, seen: NOW, learned: true, via: null } as Device;
function Revoke({ state }: Shown) {
  const [there, set] = useState(true);
  const remote: Remote = async () => {
    await new Promise((done) => setTimeout(done, 500));
    if (state === "fails") throw new Error("Brigadier couldn’t save that. Try again.");
    set(false);
    return {};
  };
  return there && <DeviceRow device={state === "away" ? { ...PHONE, seen: NOW - 2 * DAY } : PHONE} off={false} away remote={remote} load={async () => {}} />;
}

const listed = (id: string, title: string, preview: string, pinned = false) => ({ id, title, name: title, head: title, preview, at: NOW - DAY, pinned, match: null });
function DeleteNote() {
  const [notes, set] = useState([listed("n-1", "Harbour ideas", "Show the next high tide first", true), listed("n-2", "Launch list", "Icon, name, first page")]);
  const [renaming, rename] = useState<string | null>(null);
  const drop = (gone: string) => set((was) => was.filter((each) => each.id !== gone));
  useRun("note list", () => ({ notes }));
  const run = async (args: readonly string[]) => (args[0] === "delete" && drop(args[1]!), { ok: true, notes });
  return (
    <div className="flex h-60 w-64">
      <NotesColumn key={notes.length} note="n-0" project="p-demo" run={run as never} renaming={renaming} onRenaming={rename} onOpen={() => {}} onNew={() => {}} onRenameOpen={() => {}} onDeleteOpen={() => {}} />
    </div>
  );
}

const secret = (id: string, kind: VaultItem["kind"], label: string, username = ""): VaultItem => ({ id, kind, label, origin: `https://${id}.example.com`, site: `${id}.example.com`, username, hasTotp: false, source: "Brigadier", updatedAtMs: NOW - DAY });
const VAULT = { items: [secret("harbour", "login", "Harbour office", "sam@example.com"), secret("weather", "secret", "Weather key")], passkeys: [{ id: "pk-1", rpId: "tides.example", rpName: "Tides", origin: "https://tides.example", userName: "sam@example.com", userDisplayName: "Sam", createdAtMs: NOW - 9 * DAY, lastUsedMs: NOW - DAY }] as VaultPasskey[] };
const GRANTS = [{ id: "g-1", itemId: "harbour", label: "Harbour office", site: "harbour.example.com", lastUsedMs: NOW - DAY }];
// Changed by their entries, and put back as each shows again.
let [vault, grants] = [VAULT, GRANTS];
const activity = [{ atMs: NOW - DAY, agent: "Agent A", label: "Harbour office", site: "harbour.example.com", outcome: "filled" }];
onRun("browser - credentials", (args) => {
  const [what, one] = args.slice(3);
  if (what === "delete") vault = { ...vault, items: vault.items.filter((each) => each.id !== one) };
  if (what === "passkey-delete") vault = { ...vault, passkeys: vault.passkeys.filter((each) => each.id !== one) };
  if (what?.startsWith("revoke")) grants = [];
  return { ...vault, grants, activity, username: "sam@example.com", password: "example-password", notes: "", value: "example-key" };
});
function Vault() {
  useStart(() => ((vault = VAULT), void loadVault()));
  return <Opens label="Open the vault">{(open, setOpen) => <VaultExplorerDialog open={open} onClose={() => setOpen(false)} />}</Opens>;
}
function Grants() {
  useStart(() => ((grants = GRANTS), void loadVault()));
  return <Opens label="Site grants and history">{(open, setOpen) => <AgentAccessDialog open={open} onClose={() => setOpen(false)} />}</Opens>;
}

const SIMS = [{ id: "sim-1", name: "iPhone 17", os: "iOS 26", platform: "ios", booted: true, holder: null }, { id: "sim-2", name: "Pixel 9", os: "Android 16", platform: "android", booted: false, holder: null }];
const HELPER: object = { kind: "ready", line: "" };
let [sims, helper] = [SIMS, HELPER];
function Simulators() {
  useStart(() => void ([sims, helper] = [SIMS, HELPER]));
  useRun("sim_devices", () => ({ devices: sims }));
  useRun("sim_delete", (_, { device }) => ((sims = sims.filter((each) => each.id !== device)), {}));
  useRun("sim remove", () => ((helper = { kind: "absent" }), {}));
  useRun("sim download", () => ((helper = HELPER), {}));
  useRun("sim licence", () => ({ text: "The licence’s own words, as its maker wrote them.\n\n1. What you may do with it.\n\n2. What you may not." }));
  useRun("sim status", () => ({ helper, size: 48e6, removable: false, ios: true, xcode: { kind: "ready", line: "Installed" }, runtime: { kind: "ready", line: "iOS 26" }, android: { kind: "absent" }, jdk: { kind: "absent" }, jdk_home: null, openh264: null, codec_on: true, openh264_owned: false, kept: [] }));
  return <SimulatorsPage embedded />;
}

const uses = (agent: string, model: string) => ({ agent, model, effort: null });
const job = (id: string, name: string, what: string, own = false) => ({ id, name, for: what, instructions: "", entries: [uses("agent-a", "model-a"), uses("agent-b", "model-b")], mode: own ? "yours" : "auto", own: own ? [uses("agent-a", "model-a")] : null, on: "coding" });
const ROUTING: object = { jobs: [job("code", "Code", "Writing and changing code"), job("job-1", "Charts", "Drawing and checking charts", true), job("review", "Review", "Checking finished code")], rules: [], review: true, news: { moved: [], offers: [] }, notes: { review: "" } };
let routing = ROUTING;
onRun("routing", (args) => {
  const next = args.slice(1).find((each) => each.startsWith("{"));
  if (next) routing = { ...routing, ...JSON.parse(next) };
  return routing as Record<string, unknown>;
});

function Jobs() {
  useStart(() => void (routing = ROUTING));
  return <RoutingSettings />;
}

function Voice() {
  useRun("voice status", () => ({ installed: true, on: true }));
  return (
    <div className="relative flex h-10 items-center justify-end">
      <VoiceInput onText={() => {}} empty />
    </div>
  );
}

const FAILS = ["fails", "Can’t be done"] as const;
export const confirms: Group = {
  id: "confirms",
  name: "Asks before it acts",
  entries: [
    { name: "Delete a chat", when: "When you pick Delete on an archived chat. The chat goes at once; if it can’t, it comes back with a message.", states: [["one", "One chat"], ["several", "Several"], ["workers", "Workers at work"], ["kept", "Keeps a branch"], FAILS], Show: DeleteChat },
    { name: "Remove a project", when: "When you pick Remove project in its menu. It lists what goes and what stays.", states: [["work", "With chats"], ["free", "Nothing in it"], ["working", "A chat at work"], ["unread", "Can’t look"], FAILS], Show: RemoveProject },
    { name: "Delete a space", when: "When you pick Delete space in a space’s menu.", Show: DeleteSpace },
    { name: "Remove All spaces", when: "When you pick Remove in the menu of the space that shows everything.", Show: RemoveAll },
    { name: "Delete a schedule", when: "On the schedule’s own page, when you press Delete. It opens in the page, not over it.", states: [["runs", "With runs"], ["new", "Never ran"], ["working", "Running now"], ["unmerged", "Unmerged work"], ["measuring", "Still measuring"]], Show: DeleteSchedule },
    { name: "Rewind to a message", when: "When you press Edit under one of your messages and send it again. Point at the message to see its buttons.", states: [["files", "With files"], ["edited", "With more at stake"], ["shared", "Another chat works here"], ["none", "Files can’t go back"]], Show: Rewind },
    { name: "Change agent mid chat", when: "When you pick a model of another agent in a chat that has begun.", states: [["switch", "Switch"], ["fork", "In a fork"], ["differs", "Other connections"]], Show: SwitchAgent },
    { name: "Give full access", when: "When you pick Full access in the menu under the message field.", Show: FullAccess },
    { name: "Close all tabs", when: "When you pick Close all in a tab’s menu.", Show: CloseTabs },
    { name: "Run checks again", when: "On a run’s page in the Actions tab, when you press Re-run.", states: [["ok", "Works"], FAILS], Show: Rerun },
    { name: "Open a design’s link", when: "When you press a link inside a design an agent drew.", Show: ({ id }) => <Opens label="Press the link">{(open, setOpen) => <AskLink session={id} link={open ? "https://example.com/tides" : null} onDone={() => setOpen(false)} />}</Opens> },
    { name: "Remove a plugin", when: "On the Extensions page, when you press Remove.", states: [["server", "A server"], ["skill", "A skill"]], Show: RemovePlugin },
    { name: "Switch on a project’s own server", when: "On the Extensions page, when the server comes from the project’s files, not from you.", Show: StartPlugin },
    { name: "Remove a phone", when: "In Settings, Connections, when you press Revoke beside a phone.", states: [["now", "Connected"], ["away", "Away"], FAILS], Show: Revoke },
    { name: "Delete a note", when: "When you pick Delete in a note’s menu, in the list beside the open note.", Show: DeleteNote },
    { name: "Change agent at a limit", when: "In the menu at the foot of the sidebar, when you set At limit to change agent.", Show: () => <StatusButton /> },
    { name: "Remove an account", when: "On an agent’s page in Settings, Providers, when you remove one of its accounts.", wide: true, Show: () => <ProvidersPage detail="agent-a" /> },
    { name: "Passwords and passkeys", when: "In Settings, when you open the vault. Delete asks first.", Show: Vault },
    { name: "What agents may fill in", when: "In Settings, from the vault’s section.", Show: Grants },
    { name: "Simulators", when: "In Settings. Remove, Delete and the Android licence each ask first.", wide: true, Show: Simulators },
    { name: "Delete a job", when: "In Settings, Routing: open a job of your own, then Edit, then Delete.", wide: true, Show: Jobs },
    { name: "Voice", when: "The microphone in the message field, once voice is set up in Settings.", Show: Voice },
  ] satisfies Entry[],
};
