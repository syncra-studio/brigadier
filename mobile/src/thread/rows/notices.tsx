// Notices, lines across the thread, compaction and the limit's switch, after the desktop's components/thread/{body,cards,line}.tsx and accounts/limit.tsx.
import { useNavigation } from "@react-navigation/native";
import { type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { accountId, accountName, type SwitchAgent } from "../../../../app/shared/accounts";
import { Confirm } from "../../act/Confirm";
import { DialogButton } from "../../Button";
import { askModel } from "../../compose/Model";
import { forMac } from "../../compose/state";
import { settingsAsk } from "../../lists/Sessions";
import { ProviderMark } from "../../compose/KindIcons";
import { say } from "../../lists/actions";
import { macNow, shownStream } from "../../link";
import { failure } from "../../../../app/shared/session/run";
import { MODEL_WORDS } from "../../../../app/shared/session/composer";
import { messageBack, REWIND_WORDS } from "../../../../app/shared/session/rewind";
import { sends as sendsIn } from "../../../../app/shared/session/sent";
import { type Retrying, retryOf, retryState } from "../../../../app/shared/thread-rows";
import { refusal } from "../../powers/powers";
import type { Item, Progress } from "../../../../app/shared/thread";
import { otherBrowser } from "../../../../app/shared/settings";
import { SIMULATOR_WORDS } from "../../../../app/shared/device";
import { COMPACTION_TIP, compactionWords, type Connections, FAILED_CAUSE, gainsLoses, lineWords, movedConnections, NOTICE_WORDS, switchWords, TURN_FAILED } from "../../../../app/shared/words";
import { computers, lists, thread } from "../../mac/mac";
import { useWash, type Wash, washed } from "../Find";
import { ThreadItems, useThreadSession } from "../session-context";
import { color, space } from "../../theme";
import { ArrowRotateCw, ExclamationMarkCircle, Info, PauseCircle, Plug, ShieldExclamation, Sparkle, Stop, TextShorterConcise, Warning } from "../../../../app/ui/src/icons";
import { RaiseAction } from "./raise";
import { Divider, ErrorState, Glyph, type IconType, Live, RowIcon, s } from "./parts";

/** Something the app or agent wants seen after its icon, the desktop's NoticeRow; an error in red, announced as it comes [D120]. */
function NoticeRow({ level, text, wash, link }: {
  level: "info" | "warning" | "error"; text: string; /** Find's, on them. */ wash?: Wash | null; /** After its words: where it's fixed. */ link?: ReactNode;
}) {
  const error = level === "error";
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space(2) }} accessibilityRole={error ? "alert" : undefined}>
      <Glyph>{error ? <RowIcon icon={ExclamationMarkCircle} tint={color.destructive} /> : level === "warning" ? <RowIcon icon={Warning} tint={color.warning} /> : <RowIcon icon={Info} />}</Glyph>
      <Text style={[s.row, s.shrink, error && { color: color.destructive }]}>{washed(text, wash)}</Text>
      {link}
    </View>
  );
}

const OtherBrowser = ({ text, feature, label }: ReturnType<typeof otherBrowser>) => <NoticeRow level="info" text={text} link={<RaiseAction to={{ feature }} label={label} />} />;

/** A notice; a failed turn's Try again as the desktop's; what isn't set up yet puts up its setup card here. */
export function NoticeItem({ item }: { item: Extract<Item, { kind: "notice" }> }) {
  const wash = useWash(item.id);
  if (!("reason" in item)) return <NoticeRow level={item.level} text={item.text} wash={wash} />;
  switch (item.reason) {
    case "blocked":
      return <Divider icon={ShieldExclamation} tip={item.text || undefined} inline>{NOTICE_WORDS.blocked}</Divider>;
    case "failed":
      // Brigadier carried it on once the network was back: a quiet line, the error's words its tip [D339].
      if (item.resumed) return <Divider icon={ArrowRotateCw} tip={item.text || undefined}>{NOTICE_WORDS.resumed}</Divider>;
      return <Failed item={item} />;
    case "untrusted":
      return <NoticeRow level="info" text={NOTICE_WORDS.untrusted} />;
    case "other-browser":
      return <OtherBrowser {...otherBrowser(item.feature)} />;
    case "other-sim":
      return <NoticeRow level="info" text={SIMULATOR_WORDS.outsideHint} link={<RaiseAction to={{ feature: "sim", target: item.target ?? "ios" }} label={SIMULATOR_WORDS.installExtension} />} />;
    case "sign-in":
      // A library server's is a quiet line, its Sign in the Mac's; an agent's is an error, its sign-in on Settings › Providers [D347, D381].
      return item.plugin ? <Divider icon={Plug} after={<RaiseAction to={{ feature: "mcp", target: item.plugin }} label="Sign in" done="Signed in" />}>{washed(item.text, wash)}</Divider> : <NoticeRow level="error" text={item.text} wash={wash} link={<Action label="Open Providers" onPress={() => settingsAsk.set({ at: { page: "providers" } })} />} />;
  }
}

/** The agent shortening its context, as a divider across the column; one not yet started reads as under way (D186). */
export function Compaction({ id, progress: reported = "done" }: { id?: string; progress?: Progress }) {
  const progress = reported === "pending" ? "running" : reported;
  return (
    <Divider icon={TextShorterConcise} iconGap={space(3)} live={progress === "running"} tip={progress === "done" ? COMPACTION_TIP : undefined}>
      {compactionWords(progress, id)}
    </Divider>
  );
}

type LineItem = Extract<Item, { kind: "line" }>;

const ICONS: Record<LineItem["reason"], IconType> = {
  "limit-reset": ArrowRotateCw,
  model: Sparkle,
  stopped: Stop,
  paused: PauseCircle,
  interrupted: Stop,
  "review-ended": ShieldExclamation,
  stalled: Stop,
  retried: ArrowRotateCw,
};

const rowsNow = () => lists.get().rows;

/** Rust's `line` row in words: what changed, and the rest on its ⓘ; a session that stopped it by its title; a stall's Continue. */
export function ChangeLine({ item }: { item: LineItem }) {
  const rows = useSyncExternalStore(lists.subscribe, rowsNow);
  const lead = item.reason === "stopped" && item.by === "lead" ? rows.find((row) => row.id === item.from) : undefined;
  const { words, tip } = lineWords(item, lead ? lead.title : null);
  return <Divider icon={ICONS[item.reason]} tip={tip} after={item.reason === "stalled" && item.turnId ? <GoOn turn={item.turnId} /> : undefined}>{words}</Divider>;
}

type Switch = Extract<Item, { kind: "switch" }>;

/**
 * A usage limit, or a refused resume, and the switch past it: one divider whose state Rust changes in place [D51,
 * D132]. With Settings and accounts on for this iPhone, the desktop's switch past it (accounts/limit.tsx): to each other
 * signed-in account of the agent, or a new conversation for one it won't resume; each confirmed first, as the desktop asks. Try again's
 * automatic switch is the Mac's.
 */
export function SwitchRow({ item: change }: { item: Switch }) {
  const rows = useSyncExternalStore(lists.subscribe, rowsNow);
  const open = useThreadSession().id || undefined;
  // At its limit, or past an automatic switch that couldn't happen: its carry-on at the reset, as the session's row says.
  const live = change.state === "limit" || change.state === "failed";
  const carries = live ? rows.find((row) => row.id === open)?.reset : null;
  const { run, models } = forMac();
  const [agents, setAgents] = useState<SwitchAgent[] | null>(null);
  useEffect(() => void (live && open && run(["accounts"]).then((reply) => reply.ok !== false && setAgents(reply.agents ?? []))), [open, live]);
  const agent = agents?.find((each) => each.name === change.backend);
  const login = agent?.accounts?.list.find((each) => each.id === accountId(agent, change.account ?? ""));
  // At its limit Rust names no side: the login as the desktop names it, by its email when known [D129, D133].
  const from = change.from || (login && agent ? `${accountName(login)} (${agent.label})` : change.backend) || (change.reason === "unresumable" ? "The agent" : "this account");
  const { status, words = "", tip, mark } = switchWords(change, change.state, from, carries);
  // The agent switched to by its logo, as the model pill shows it (D231); its name where none is listed.
  const logo = mark && models.last()?.find((group) => group.provider === mark.backend)?.mark;
  // The side switched to, last: an automatic one names the side it left first.
  const at = logo && mark ? words.lastIndexOf(mark.agent) : -1;
  const shown = at < 0 || !mark ? words : <>{words.slice(0, at)}<ProviderMark mark={logo} size={13} />{words.slice(at + mark.agent.length)}</>;
  const after = live && open ? <SwitchPast id={open} change={change} agents={agents} /> : undefined;
  // VoiceOver reads the agent's name where its logo stands.
  const label = shown === words ? undefined : status !== undefined ? `${status} ${words}` : words;
  if (status !== undefined) return <Divider icon={Warning} iconGap={space(1.5)} tip={tip || undefined} after={after} label={label}>{words ? <>{`${status} `}{shown}</> : status}</Divider>;
  // What the move's login changed of the chat's connections: one quiet line, none when nothing did [D225].
  const connections = change.state === "switched" ? movedConnections(change.connections) : null;
  return (
    <View>
      <Divider tip={tip || undefined} live={change.state === "switching"} after={after} label={label}>{shown}</Divider>
      {connections ? <Text style={[s.small, s.center]}>{connections}</Text> : null}
    </View>
  );
}

/** The switch's links; none while the Mac keeps its accounts from this iPhone (Settings and accounts off). */
function SwitchPast({ id, change, agents }: { id: string; change: Switch; agents: SwitchAgent[] | null }) {
  const [ask, setAsk] = useState<{ to: string; args: string[]; connections?: Connections } | null>(null);
  const looked = useRef(0);
  // A tap's look on its way: said, and the links wait, so a slow link isn't a lost tap.
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agent = agents?.find((each) => each.name === change.backend);
  // Never the login it's on: the computer's login is the row Providers merged it into (`own_login`).
  const others = (agent?.accounts?.list ?? []).filter((each) => each.id !== accountId(agent, change.account ?? "") && each.check.signed_in === true && each.check.kept_apart !== false);
  // Never Try again's automatic switch: where it goes is picked after the signature, so the phone names the account.
  const links =
    change.reason === "unresumable"
        ? [{ to: "Start a new conversation", args: ["switch", id, "--agent", change.backend ?? ""] }]
        : others.map((each) => ({ to: `Switch to ${accountName(each)}`, args: ["switch", id, "--account", each.id, "--agent", change.backend ?? ""] }));
  // Another login: what it changes of the chat's connections first, named in the signed ask [D225].
  const open = (link: (typeof links)[number]) => {
    // Only the newest tap's look counts; an older one's late reply is dropped.
    const mine = ++looked.current;
    if (!link.args.includes("--account")) return setAsk(link);
    setChecking(true);
    void forMac().run([...link.args, "--look"]).then((reply) => {
      if (mine !== looked.current) return;
      setChecking(false);
      if (reply.ok) setAsk({ ...link, connections: reply.connections });
      else setError(refusal(reply));
    });
  };
  const differ = gainsLoses(ask?.connections);
  if (!agents || !change.backend) return null;
  return (
    <>
      {links.map((link) => (
        <DialogButton key={link.to} title={link.to} variant="link-blue" size="inline" disabled={checking} onPress={() => open(link)} />
      ))}
      {checking ? <Live>{MODEL_WORDS.checking}</Live> : null}
      {error ? <Text style={[s.row, { color: color.destructive }]}>{error}</Text> : null}
      {ask ? <Confirm title={`${ask.to}?`} body={`This chat goes on past its limit as shown.${differ ? ` Its connections differ: there the chat ${differ}.` : ""}`} confirm="Switch" shown={ask.to.replace(/^Switch to /, "")} args={ask.args} onDone={(reply) => (setAsk(null), setError(reply && !reply.ok ? refusal(reply) : null))} /> : null}
    </>
  );
}

type Failed = Extract<Item, { kind: "notice"; reason: "failed" }>;
type Rowish = { state?: string; reconnect?: { turn: string } | null; stalled?: string | null };

/** The open session's connection state and row metadata without subscribing to streaming text deltas. */
function useOnlineRow() {
  const { id } = useThreadSession();
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id)) as Rowish | undefined;
  const online = useSyncExternalStore(lists.subscribe, () => lists.get().ready && shownStream() >= 0);
  return { id: online && id ? id : undefined, row };
}

/** A blue action after a line's words, the desktop's ErrorAction. */
const Action = ({ label, disabled, onPress }: { label: string; disabled?: boolean; onPress: () => void }) => <DialogButton title={label} variant="link-blue" size="inline" disabled={disabled} onPress={onPress} />;

/**
 * A failed turn's row, as the desktop's FailedNotice and FailedActions [D54, D339, D476]: "Reconnecting…" while Rust
 * resumes it; a passing failure's Try again carries the last turn on where it was cut; one that never started sends its
 * message again; else, while it is the last turn and Rust offers a rewind to it, Try again goes back to its message
 * and sends it again in that attempt's place.
 */
function Failed({ item }: { item: Failed }) {
  const { id, row } = useOnlineRow();
  const wash = useWash(item.id);
  const { id: sessionId, session } = useThreadSession();
  const navigation = useNavigation<{ navigate: (screen: "start", params: { project?: string; name: string }) => void }>();
  const items = useContext(ThreadItems);
  const rows = session?.items ?? items;
  const { run, sends, uncertain } = forMac();
  const onItsWay = useSyncExternalStore(uncertain.subscribe, () => sendsIn(uncertain.goingOf(sessionId)).some((each) => each.stuck === undefined));
  const retrying = useRetrying(sessionId);
  const [asking, setAsking] = useState<{ words: string; error?: string } | null>(null);
  const summary = item.cause ? FAILED_CAUSE[item.cause] : TURN_FAILED[item.why];
  if (row?.reconnect?.turn === item.turnId && !item.resumed) return <Live>Reconnecting…</Live>;
  // What its reason offers: a new chat in its project for one ended for safety, another model for one that's gone.
  const fresh = () => {
    const project = lists.get().rows.find((each) => each.id === sessionId)?.project ?? undefined;
    navigation.navigate("start", { project, name: (project && lists.get().projects.find((each) => each.id === project)?.name) || "" });
  };
  const offer = item.why === "ended-for-safety" ? <Action label="Start a new one" onPress={fresh} /> : item.why === "model-unavailable" ? <Action label="Choose another model" onPress={() => askModel.set(askModel.get() + 1)} /> : null;
  const shown = (onRetry?: () => void, error?: string, more?: ReactNode) => (
    <>
      <ErrorState summary={summary} details={item.text} wash={wash} onRetry={onRetry} actions={offer} />
      {error ? <View style={s.wrap}><Text style={[s.row, { color: color.destructive }]}>Couldn’t try again: {error}</Text>{more}</View> : null}
    </>
  );
  // Its answer lost, or its check waiting for the computer: asked again by itself (`retry`), never a second rewind.
  if (retrying?.turn === item.turnId && (retrying.unknown || (retrying.asking && !id))) return <>{shown()}<NoticeRow level="info" text={REWIND_WORDS.unconfirmed} /></>;
  if (!id) return shown();
  if (asking && !asking.error) return <>{shown()}<Live>{asking.words}</Live></>;
  const again = retryOf({ items: rows, rewind: session?.rewind }, item, row?.state, retrying);
  if (!again) return shown();
  if (again.by === "reconnect") {
    const go = () => {
      setAsking({ words: "Reconnecting…" });
      void run(["reconnect", id, "--now"]).then((back) => !back.ok && setAsking({ words: "", error: failure(back) }));
    };
    return shown(go, asking?.error);
  }
  // None while it's on its way, so a second tap never sends it twice.
  if (again.by === "send") return shown(onItsWay ? undefined : () => void sends.sendMessage(run, id, again.message.text, item.turnId, again.message.draft, again.message.origin));
  if (retrying && !retrying.error) return <>{shown()}<Live>Retrying…</Live></>;
  // A refused retry's message back in the composer, its files with it, as the desktop's Put back message.
  const back = retrying ? <Action label="Put back message" onPress={() => putBack(macNow(), id, retrying)} /> : undefined;
  return shown(() => void retry(macNow(), id, again.entry), retrying?.error, back);
}

// shortcut: pending retries live while the app runs, as the desktop's; use durable commands if a relaunch must keep them.
const { retries, keep: keepRetry, rewindRetry, useRetrying } = retryState();

const RECHECK_MS = 3000;
/**
 * Try again on computer `mac`, asked again under the same id while its answer is lost, whatever is on screen: a rewind
 * that ran takes the failed row with it, so no row is left to ask. Not done in the end with the row gone, the message comes back.
 */
async function retry(mac: string, id: string, entry: Retrying) {
  const { run, sends } = forMac(mac);
  let came = await rewindRetry(run, sends.sendMessage, id, entry);
  if (came !== "lost") return;
  while (came === "lost") {
    await new Promise((go) => setTimeout(go, RECHECK_MS));
    const left = retries.get().get(id);
    if (!computers.get()[mac] || left?.op !== entry.op) return;
    came = await rewindRetry(run, sends.sendMessage, id, left);
  }
  // Only the open chat, its end loaded, shows whether the row is gone: until then the retry keeps its id, as its rewind may still settle.
  const opened = () => {
    const open = thread.get();
    return macNow() === mac && open?.id === id && open.status === "ready" && open.session.after == null ? open.session : null;
  };
  while (!opened()) {
    await new Promise<void>((go) => {
      const off = thread.subscribe(() => (off(), go()));
    });
  }
  const left = retries.get().get(id);
  if (left?.op !== entry.op || left.asking || left.unknown || opened()?.items.some((each) => each.turnId === entry.turn)) return;
  putBack(mac, id, left);
  say(`Couldn’t retry: ${left.error}`);
}

function putBack(mac: string, id: string, { op, text, draft }: Retrying) {
  const { run, drafts } = forMac(mac);
  drafts.takeBack(run, id, { cid: op, ...messageBack(text, draft) });
  keepRetry(id, null);
}

/** The rebirth loop guard's Continue [D144]: the task carries on in a fresh conversation; gone once the row no longer says stalled. */
function GoOn({ turn }: { turn: string }) {
  const { id, row } = useOnlineRow();
  const [state, setState] = useState<{ asking: boolean; error?: string }>({ asking: false });
  if (!id || row?.stalled !== turn) return null;
  if (state.asking) return <Live>Continuing…</Live>;
  const go = () => {
    setState({ asking: true });
    void forMac().run(["rebirth", id, "--go-on"]).then((back) => setState(back.ok ? { asking: true } : { asking: false, error: failure(back) }));
  };
  return (
    <>
      {state.error ? <Text style={[s.row, { color: color.destructive }]}>Couldn’t continue: {state.error}</Text> : null}
      <Action label={state.error ? "Try again" : "Continue"} onPress={go} />
    </>
  );
}
