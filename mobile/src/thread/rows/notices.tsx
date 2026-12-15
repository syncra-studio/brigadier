// Notices, lines across the thread, compaction and the limit's switch, after the desktop's components/thread/{body,cards,line}.tsx and accounts/limit.tsx.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { accountName, type SwitchAgent } from "../../../../app/shared/accounts";
import { Confirm } from "../../act/Confirm";
import { DialogButton } from "../../Button";
import { forMac, newId } from "../../compose/state";
import { ProviderMark } from "../../compose/KindIcons";
import { shownStream } from "../../link";
import { failure } from "../../../../app/shared/session/run";
import { MODEL_WORDS } from "../../../../app/shared/session/composer";
import type { Draft } from "../../../../app/shared/draft";
import { store } from "../../../../app/shared/store";
import { refusal } from "../../powers/powers";
import type { Item, Progress } from "../../../../app/shared/thread";
import { COMPUTER_USE_ROWS, COMPUTER_USE_WORDS } from "../../../../app/shared/settings";
import { SIMULATOR_WORDS } from "../../../../app/shared/device";
import { COMPACTION, type Connections, FAILED_CAUSE, gainsLoses, lineWords, movedConnections, NOTICE_WORDS, switchWords, TURN_FAILED } from "../../../../app/shared/words";
import { lists, thread } from "../../mac/mac";
import { color, space } from "../../theme";
import { ArrowRotateCw, Check, ExclamationMarkCircle, Info, PauseCircle, Plug, ShieldExclamation, Sparkle, Stop, TextShorterConcise, Warning } from "../../../../app/ui/src/icons";
import { Divider, ErrorState, Glyph, type IconType, Live, RowIcon, s } from "./parts";

/** Something the app or agent wants seen after its icon, the desktop's NoticeRow; an error in red, announced as it comes [D120]. */
export function NoticeRow({ level, text, announce }: {
  level: "info" | "success" | "warning" | "error"; text: string; announce?: boolean;
}) {
  const error = level === "error";
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: space(2) }} accessibilityRole={error || announce ? "alert" : undefined}>
      <Glyph>{error ? <RowIcon icon={ExclamationMarkCircle} tint={color.destructive} /> : level === "warning" ? <RowIcon icon={Warning} tint={color.warning} /> : level === "success" ? <RowIcon icon={Check} tint={color.success} /> : <RowIcon icon={Info} />}</Glyph>
      <Text style={[s.row, s.shrink, error && { color: color.destructive }]}>{text}</Text>
    </View>
  );
}

/** A notice; a failed turn's Try again as the desktop's; its Sign in and Open Providers are the Mac's. */
export function NoticeItem({ item }: { item: Extract<Item, { kind: "notice" }> }) {
  if (!("reason" in item)) return <NoticeRow level={item.level} text={item.text} />;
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
      // Importing sign-ins is the Mac's.
      return <NoticeRow level="info" text={`${COMPUTER_USE_ROWS.browser.label} ${COMPUTER_USE_WORDS.importOnMac}`} />;
    case "other-sim":
      return <NoticeRow level="info" text={`${SIMULATOR_WORDS.outsideHint} ${SIMULATOR_WORDS.installOnMac}`} />;
    case "sign-in":
      // A library server's is a quiet line; an agent's is an error.
      return item.plugin ? <Divider icon={Plug}>{item.text}</Divider> : <NoticeRow level="error" text={item.text} />;
  }
}

/** The agent shortening its context, as a divider across the column; one not yet started reads as under way (D186). */
export function Compaction({ progress: reported = "done" }: { progress?: Progress }) {
  const progress = reported === "pending" ? "running" : reported;
  return <Divider icon={TextShorterConcise} iconGap={space(3)} live={progress === "running"}>{COMPACTION[progress]}</Divider>;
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
  const open = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  // At its limit, or past an automatic switch that couldn't happen: its carry-on at the reset, as the session's row says.
  const live = change.state === "limit" || change.state === "failed";
  const carries = live ? rows.find((row) => row.id === open)?.reset : null;
  const { run, models } = forMac();
  const [agents, setAgents] = useState<SwitchAgent[] | null>(null);
  useEffect(() => void (live && open && run(["accounts"]).then((reply) => reply.ok !== false && setAgents(reply.agents ?? []))), [open, live]);
  const agent = agents?.find((each) => each.name === change.backend);
  const login = agent?.accounts?.list.find((each) => each.id === (change.account ?? ""));
  // At its limit Rust names no side: the login as the desktop names it, by its email when known [D129, D133].
  const from = change.from || (login && agent ? `${accountName(login)} (${agent.label})` : change.backend) || (change.reason === "unresumable" ? "The agent" : "this account");
  const { status, words = "", tip, mark } = switchWords(change, change.state, from, carries);
  // The agent switched to by its logo, as the model pill shows it (D231); its name where none is listed.
  const logo = mark && models.last()?.find((group) => group.provider === mark.backend)?.mark;
  const at = logo && mark ? words.indexOf(mark.agent) : -1;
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
  const others = (agent?.accounts?.list ?? []).filter((each) => each.id !== (change.account ?? "") && each.check.signed_in === true && each.check.kept_apart !== false);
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
  const id = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id)) as Rowish | undefined;
  const online = useSyncExternalStore(lists.subscribe, () => lists.get().ready && shownStream() >= 0);
  return { id: online ? id : undefined, row };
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
  // Narrow primitives so Failed never re-renders on unrelated streaming assistant text deltas.
  const isLastFailed = useSyncExternalStore(thread.subscribe, () => {
    const s = thread.get()?.id === id ? thread.get()?.session : null;
    const last = s?.items.findLast((each) => each.kind === "notice" && "why" in each);
    return last?.turnId === item.turnId;
  });
  const canRewind = useSyncExternalStore(thread.subscribe, () => {
    const s = thread.get()?.id === id ? thread.get()?.session : null;
    return Boolean(s?.rewind?.includes(item.turnId));
  });
  const retryMessage = useSyncExternalStore(thread.subscribe, () => {
    const s = thread.get()?.id === id ? thread.get()?.session : null;
    const msg = s?.items.findLast((each) => each.kind === "message" && each.role === "user");
    return msg?.kind === "message" && msg.turnId === item.turnId ? msg : null;
  });
  const retrying = useSyncExternalStore(retries.subscribe, () => (id ? retries.get().get(id) : undefined));
  const [asking, setAsking] = useState<{ words: string; error?: string } | null>(null);
  const summary = item.cause ? FAILED_CAUSE[item.cause] : TURN_FAILED[item.why];
  if (row?.reconnect?.turn === item.turnId && !item.resumed) return <Live>Reconnecting…</Live>;
  const shown = (onRetry?: () => void, error?: string) => (
    <>
      <ErrorState summary={summary} details={item.text} onRetry={onRetry} />
      {error ? <Text style={[s.row, { color: color.destructive }]}>Couldn’t try again: {error}</Text> : null}
    </>
  );
  if (!id || item.why === "ended-for-safety") return shown();
  if (asking && !asking.error) return <>{shown()}<Live>{asking.words}</Live></>;
  const { run, sends } = forMac();
  if (item.cause && row?.state === "failed" && isLastFailed) {
    const go = () => {
      setAsking({ words: "Reconnecting…" });
      void run(["reconnect", id, "--now"]).then((back) => !back.ok && setAsking({ words: "", error: failure(back) }));
    };
    return shown(go, asking?.error);
  }
  if (!retryMessage) return shown();
  // An agent that never started left nothing to rewind: its message just goes again [D476].
  if (item.why === "start-failed") return shown(() => void sends.sendMessage(run, id, retryMessage.text, item.turnId, retryMessage.draft, retryMessage.origin));
  if (!canRewind || (retrying && retrying.turn !== item.turnId)) return shown();
  if (retrying && !retrying.error) return <>{shown()}<Live>Retrying…</Live></>;
  const entry = retrying ?? { turn: item.turnId, text: retryMessage.text, draft: retryMessage.draft, origin: retryMessage.origin, op: newId(), asking: false };
  return shown(retrying?.asking ? undefined : () => rewindRetry(id, entry), retrying?.error);
}

// shortcut: pending retries live while the app runs, as the desktop's; use durable commands if a relaunch must keep them.
type Retrying = { turn: string; text: string; draft?: Draft | null; origin?: string; op: string; asking: boolean; error?: string };
const retries = store<ReadonlyMap<string, Retrying>>(new Map());
function keepRetry(id: string, entry: Retrying | null) {
  const next = new Map(retries.get());
  if (entry) next.set(id, entry);
  else next.delete(id);
  retries.set(next);
}

/** Back to the failed turn's message, files kept, then it again in that attempt's place (D492), its op kept for a try again. */
function rewindRetry(id: string, entry: Retrying) {
  if (retries.get().get(id)?.asking) return;
  const { run, sends } = forMac();
  keepRetry(id, { ...entry, asking: true, error: undefined });
  void run(["rewind", id, entry.turn, "--op", entry.op]).then(async (back) => {
    if (retries.get().get(id)?.op !== entry.op) return;
    if (!back.ok) return keepRetry(id, { ...entry, asking: false, error: failure(back) });
    await sends.sendMessage(run, id, entry.text, entry.turn, entry.draft, entry.origin);
    keepRetry(id, null);
  });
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
