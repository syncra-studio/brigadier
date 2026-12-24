// Safari/Arc-style visual workspace tab switcher for the active session: 2-column visual tab cards with live dots,
// one-tap close, quick-create actions (+ Terminal, + Device, Changes, Files, Notes, Workers), and restorable closed tabs.
import * as Haptics from "expo-haptics";
import { type ComponentType, useState, useSyncExternalStore } from "react";
import { Alert, Dimensions, Pressable, StyleSheet, Text, View } from "react-native";
import type { Draft } from "../../../app/shared/draft";
import { ago, planStep } from "../../../app/shared/rows";
import { TERMINAL_WORDS } from "../../../app/shared/terminal";
import type { SessionTab } from "../../../app/shared/thread";
import { Clock, Compare, Dock, Document, EditPencil, FileDocument, Folder, Globe, Grid, type IconProps, Link, Phone, PlayCircle, Plus, PullRequestOpen, RobotHead, Search, StickyNote, Tasks, ThumbMixed, X } from "../../../app/ui/src/icons";
import { TeamGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { confirm } from "../ask";
import { signed } from "../act/act";
import { forMac, newId } from "../compose/state";
import { linkOf, macNow } from "../link";
import { lists, thread } from "../mac/mac";
import { refusal, terminalArgs, terminalStart } from "../powers/powers";
import { openFeedback } from "../feedback/Feedback";
import { lostRewinds } from "../rewind/Rewind";
import { isRef, kindName, TAB_NAMES, tabName } from "../../../app/shared/tabs";
import { openPr } from "../prs/open";
import type { Scope } from "./Changes";
import { color, fontWeight, radius, space, touch } from "../theme";
import { finding } from "../thread/Find";
import { chevron, Card, group, icon } from "./group";
import { type Open, sheet } from "./open";
import { Line, Sheet, st } from "./Sheet";
import { phoneSize } from "./Terminal";

const ICONS: Record<string, ComponentType<IconProps>> = {
  browser: Globe, terminal: Dock, file: Document, attachment: FileDocument, pr: PullRequestOpen, review: Compare, background: Clock,
  note: StickyNote, actions: PlayCircle, mockup: Grid, mockups: Grid, device: Phone, workers: TeamGlyph as ComponentType<IconProps>, subagents: RobotHead,
};

/** Title and optional muted detail line for a session tab. */
function title(tab: SessionTab, all: SessionTab[]): [string, string?] {
  const target = tab.target ?? "";
  if (tab.kind === "browser") {
    const bare = target.replace(/^https?:\/\//, "");
    const at = bare.indexOf("/");
    return at < 0 ? [bare || "Browser"] : [bare.slice(0, at), bare.slice(at).replace(/^\/$/, "")];
  }
  if (tab.kind === "terminal") {
    const terminals = all.filter((each) => each.kind === "terminal");
    return [terminals.length > 1 ? `${TERMINAL_WORDS.name} ${terminals.indexOf(tab) + 1}` : TERMINAL_WORDS.name];
  }
  if (tab.kind === "file") return [tabName(tab), target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : undefined];
  if (tab.kind === "device") return [target || TAB_NAMES.device, "Live device"];
  return [tabName(tab)];
}

/** Where a tab opens on iPhone ("ref": a PR named in full, on the PR page); null means desktop-only. */
export function destination(id: string, tab: SessionTab): Open | "live" | "terminal" | "ref" | null {
  const target = tab.target ?? undefined;
  switch (tab.kind) {
    case "browser": return "live";
    case "terminal": return "terminal";
    case "device": return { kind: "device", device: target, tab: tab.id, fromTabs: true };
    case "file": return target ? { kind: "file", path: target, fromTabs: true } : null;
    case "note": return { kind: "notes", note: target, fromTabs: true };
    // On the file it opened on, in the scope last picked.
    case "review": return { kind: "changes", file: target ? { path: target, from: null, status: "", insertions: 0, deletions: 0 } : undefined, scope: (tab.scope ?? undefined) as Scope | undefined, fromTabs: true };
    case "background": return { kind: "background", fromTabs: true };
    case "actions": return { kind: "actions", fromTabs: true };
    case "mockup":
    case "mockups": return { kind: "board", fromTabs: true };
    // `<id>/<name>`: a sent file, or a picture `brigadier show` opened, read as the desktop's attachment tab reads it.
    case "attachment": {
      const at = target?.indexOf("/") ?? -1;
      return at > 0 ? { kind: "attachment", file: { id: target!.slice(0, at), name: target!.slice(at + 1), mime: "" }, fromTabs: true } : null;
    }
    case "workers": return { kind: "workers", worker: target, fromTabs: true };
    case "subagents": return { kind: "workers", agent: target, fromTabs: true };
    case "pr": {
      const pr = lists.get().rows.find((row) => row.id === id)?.prs?.prs.find((each) => String(each.number) === target?.replace(/^.*#/, ""));
      return pr ? { kind: "pr", pr, fromTabs: true } : isRef(target) ? "ref" : { kind: "prs", fromTabs: true };
    }
    default: return null;
  }
}

// Sign only the creation here. Each existing terminal's screen gets its own grant.
async function createTerminal(id: string, tab: string, size: ReturnType<typeof phoneSize>) {
  const pk = macNow();
  const open = sheet.get();
  const ready = await linkOf(pk).ready();
  if (pk !== macNow() || open !== sheet.get()) return false;
  if (!ready) {
    Alert.alert("Couldn't open a new terminal", refusal({ error: "closed" }));
    return false;
  }
  const reply = await signed(terminalArgs(id, tab, size, true), undefined, pk);
  if (pk !== macNow() || open !== sheet.get()) return false;
  if (!reply.ok) Alert.alert("Couldn't open a new terminal", refusal(reply));
  return !!reply.ok;
}

export function openTerminal(id: string, tab: { id: string; name: string; fresh?: boolean; fromTabs?: boolean }) {
  const size = phoneSize(Dimensions.get("window"));
  const show = () => sheet.set({ id, kind: "terminal", tab: tab.id, name: tab.name, start: tab.fresh ? terminalStart(id, tab.id, size) : undefined, fromTabs: tab.fromTabs });
  if (tab.fresh) void createTerminal(id, tab.id, size).then((ok) => ok && show());
  else show();
}

export function Tabs({ id, onClose }: { id: string; onClose: () => void }) {
  // Narrow selectors so streaming text deltas never re-render the Tabs sheet.
  const tabs = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get()?.session?.tabs : undefined));
  const older = useSyncExternalStore(thread.subscribe, () => {
    const open = thread.get();
    return Boolean(open?.id === id && open.status === "ready" && !open.session?.tabs);
  });
  // How far the agent is in its plan while it works, as the desktop's panel/plan-pill.tsx.
  const step = useSyncExternalStore(lists.subscribe, () => {
    const row = lists.get().rows.find((each) => each.id === id);
    return row?.mark === "working" ? planStep(row.plan ?? [])?.words : undefined;
  });
  const allLost = useSyncExternalStore(lostRewinds.subscribe, lostRewinds.get);
  const lost = allLost.filter((each) => each.mac === macNow() && each.id === id);
  const [then, setThen] = useState<() => void>();
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  const [busyTerminal, setBusyTerminal] = useState(false);

  const inSheet = (next: Open) => {
    void Haptics.selectionAsync();
    sheet.set({ ...next, id });
  };
  const launch = (next: () => void) => {
    void Haptics.selectionAsync();
    setThen(() => next);
  };

  const pick = (tab: SessionTab, all: SessionTab[]) => {
    const to = destination(id, tab);
    if (!to) return Alert.alert("Open on your computer", "This tab kind is currently desktop-only.");
    if (to === "terminal") return launch(() => openTerminal(id, { id: tab.id, name: title(tab, all)[0], fromTabs: true }));
    if (to === "ref") return launch(() => (sheet.set(null), openPr(macNow(), tab.target!)));
    if (to === "live") return launch(() => sheet.set({ id, kind: "screen", tab: tab.id }));
    if (to.kind === "device") return launch(() => sheet.set({ ...to, id }));
    inSheet(to);
  };

  const newTerminal = () => {
    if (busyTerminal) return;
    setBusyTerminal(true);
    const tabId = `t-${newId()}`;
    const existing = (tabs?.open ?? []).filter((each) => each.kind === "terminal").length;
    const name = existing > 0 ? `${TERMINAL_WORDS.name} ${existing + 1}` : TERMINAL_WORDS.name;
    const size = phoneSize(Dimensions.get("window"));
    void createTerminal(id, tabId, size).then((ok) => {
      setBusyTerminal(false);
      if (!ok) return;
      launch(() => sheet.set({ id, kind: "terminal", tab: tabId, name, start: terminalStart(id, tabId, size), fromTabs: true }));
    });
  };

  const closeTab = async (tab: SessionTab) => {
    if (tab.kind === "terminal") {
      const ok = await confirm({ title: `Close ${TERMINAL_WORDS.name}?`, body: "Its shell stops on your computer.", confirm: "Close", destructive: true });
      if (!ok) return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setClosing((was) => new Set(was).add(tab.id));
    const reply = await forMac().run(["tabs", id, "close", tab.id]);
    if (!reply.ok) {
      setClosing((was) => new Set([...was].filter((each) => each !== tab.id)));
      Alert.alert("Couldn't close tab", refusal(reply));
    }
  };

  const shown = (tabs?.open ?? []).filter((tab) => !closing.has(tab.id));
  const closed = (tabs?.closed ?? []).slice(0, 5);

  return (
    <Sheet title={shown.length ? `Tabs · ${shown.length}` : "Tabs"} start="large" shut={then !== undefined} onClose={then ?? onClose}>
      {/* Quick-launch chips for creating/opening workspace views right from Tabs. */}
      <View style={styles.quickRow}>
        <QuickChip Icon={Plus} label={busyTerminal ? "Opening…" : "Terminal"} disabled={busyTerminal} onPress={newTerminal} />
        <QuickChip Icon={Phone} label="Device" onPress={() => launch(() => sheet.set({ id, kind: "device", fromTabs: true }))} />
        <QuickChip Icon={Compare} label="Changes" onPress={() => inSheet({ kind: "changes", fromTabs: true })} />
        <QuickChip Icon={Folder} label="Files" onPress={() => inSheet({ kind: "files", fromTabs: true })} />
        <QuickChip Icon={StickyNote} label="Notes" onPress={() => inSheet({ kind: "notes", fromTabs: true })} />
        <QuickChip Icon={TeamGlyph as ComponentType<IconProps>} label="Workers" onPress={() => inSheet({ kind: "workers", fromTabs: true })} />
      </View>

      {shown.length === 0 ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyTitle}>{older ? "Update Brigadier on your computer" : "No open tabs"}</Text>
          <Text style={group.empty}>{older ? "Update your desktop app to sync live tabs here." : "Open a Terminal, Device, or workspace view above, or open tabs on your computer."}</Text>
        </View>
      ) : (
        <View style={styles.grid}>
          {shown.map((tab) => {
            const [name, rest] = title(tab, shown);
            const Icon = ICONS[tab.kind] ?? Globe;
            // A terminal's comes from the computer: nothing is claimed until it's known, or from an older one.
            const shell = tab.kind === "terminal" ? (tab as SessionTab & { live?: boolean | null }).live : undefined;
            const live = tab.kind === "browser" || shell === true || tab.kind === "device";
            const supported = destination(id, tab) !== null;
            return (
              <Pressable
                key={`o-${tab.id}`}
                accessibilityRole="button"
                accessibilityLabel={`${kindName(tab.kind)}: ${name}`}
                onPress={() => pick(tab, shown)}
                style={({ pressed }) => [styles.tile, pressed && styles.tilePressed, !supported && styles.tileMuted]}
              >
                <View style={styles.tileTop}>
                  <View style={styles.tileBadge}>
                    <Icon width={15} height={15} color={color.foreground} />
                    <Text style={styles.tileKind}>{kindName(tab.kind)}</Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Close ${name}`}
                    hitSlop={10}
                    onPress={(e) => { e.stopPropagation(); void closeTab(tab); }}
                    style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.6 }]}
                  >
                    <X width={13} height={13} color={color.mutedForeground} />
                  </Pressable>
                </View>
                <Text style={styles.tileTitle} numberOfLines={2}>{name}</Text>
                {rest ? <Text style={styles.tileDetail} numberOfLines={1}>{rest}</Text> : null}
                <View style={styles.tileFoot}>
                  {live ? <View style={styles.liveRow}><View style={styles.dot} /><Text style={styles.liveText}>Live</Text></View> : null}
                  {shell === false ? <Text style={styles.tag}>Ended</Text> : null}
                  {tab.driver ? <Text style={styles.tag}>Agent</Text> : null}
                  {!supported ? <Text style={styles.tag}>Desktop</Text> : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      )}

      <Text style={group.heading}>Chat</Text>
      <Card>
        <Line icon={icon(Dock)} end={chevron} onPress={() => inSheet({ kind: "terminals", fromTabs: true })} label={TERMINAL_WORDS.name}>
          <Text style={st.lineText}>{TERMINAL_WORDS.name}</Text>
        </Line>
        <Line icon={icon(Clock)} end={chevron} onPress={() => inSheet({ kind: "background", fromTabs: true })} label="Background">
          <Text style={st.lineText}>Background</Text>
        </Line>
        <Line icon={icon(Tasks)} end={<View style={styles.end}>{step ? <Text style={[styles.detail, { fontVariant: ["tabular-nums"] }]}>{step}</Text> : null}{chevron}</View>} onPress={() => inSheet({ kind: "plan", fromTabs: true })} label={step ? `Plan, ${step}` : "Plan"}>
          <Text style={st.lineText}>Plan</Text>
        </Line>
        <Line icon={icon(PullRequestOpen)} end={chevron} onPress={() => inSheet({ kind: "prs", fromTabs: true })} label="Pull requests">
          <Text style={st.lineText}>Pull requests</Text>
        </Line>
        <Line icon={icon(PlayCircle)} end={chevron} onPress={() => inSheet({ kind: "actions", fromTabs: true })} label={TAB_NAMES.actions}>
          <Text style={st.lineText}>{TAB_NAMES.actions}</Text>
        </Line>
        <Line icon={icon(Link)} end={chevron} onPress={() => inSheet({ kind: "sources", fromTabs: true })} label="Sources">
          <Text style={st.lineText}>Sources</Text>
        </Line>
        <Line icon={icon(Search)} onPress={() => launch(() => (sheet.set(null), finding.set(id)))} label="Find in chat">
          <Text style={st.lineText}>Find in chat</Text>
        </Line>
        <Line icon={icon(ThumbMixed)} onPress={() => launch(() => (sheet.set(null), void openFeedback("Chat", id)))} label="Send feedback">
          <Text style={st.lineText}>Send feedback</Text>
        </Line>
      </Card>

      {lost.length > 0 && (
        <Card>
          {lost.map((each) => {
            const label = `Try again: ${rewindLabel(each.text, each.draft)}`;
            return (
              <Line key={each.op} icon={icon(EditPencil)} end={chevron} onPress={() => launch(() => sheet.set({ id, kind: "rewind", cid: each.cid, text: each.text, draft: each.draft, lost: each, fromTabs: true }))} label={label}>
                <Text style={st.lineText} numberOfLines={1}>{label}</Text>
              </Line>
            );
          })}
        </Card>
      )}

      {closed.length > 0 && (
        <>
          <Text style={group.heading}>Recently closed</Text>
          <Card>
            {closed.map((tab) => {
              const [name, rest] = title(tab, closed);
              const canReopen = tab.kind !== "browser" && tab.kind !== "terminal" && destination(id, tab) !== null;
              return (
                <Line
                  key={`c-${tab.id}-${tab.at ?? 0}`}
                  icon={icon(ICONS[tab.kind] ?? Globe)}
                  onPress={canReopen ? () => pick(tab, closed) : undefined}
                  label={[name, rest].filter(Boolean).join(" ")}
                  end={
                    <View style={styles.end}>
                      {tab.at ? <Text style={styles.detail} numberOfLines={1}>{ago(tab.at, Date.now())}</Text> : null}
                      {canReopen ? chevron : null}
                    </View>
                  }
                >
                  <Text style={[st.lineText, !canReopen && { color: color.mutedForeground }]} numberOfLines={1}>
                    {name}
                    {rest ? <Text style={group.detail}>{` ${rest}`}</Text> : null}
                  </Text>
                </Line>
              );
            })}
          </Card>
        </>
      )}
    </Sheet>
  );
}

const rewindLabel = (text: string, draft?: Draft | null) => (draft?.shell ? `!${draft.shell}` : text).replace(/\s+/g, " ").slice(0, 60) || "Message";

function QuickChip({ Icon, label, disabled, onPress }: { Icon: ComponentType<IconProps>; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.chip, pressed && styles.tilePressed, disabled && { opacity: 0.5 }]}
    >
      <Icon width={15} height={15} color={color.foreground} />
      <Text style={styles.chipText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  quickRow: { flexDirection: "row", flexWrap: "wrap", gap: space(2) },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 38, paddingHorizontal: 14, borderRadius: radius.capsule, backgroundColor: color.fill },
  chipText: { fontSize: 14, fontWeight: fontWeight.medium, color: color.foreground },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: space(2.5) },
  tile: { width: "48%", flexGrow: 1, minHeight: 118, padding: space(3), borderRadius: 16, backgroundColor: color.card, borderWidth: 1, borderColor: color.border, justifyContent: "space-between", gap: space(1.5) },
  tilePressed: { backgroundColor: color.fillHover },
  tileMuted: { opacity: 0.65 },
  tileTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 },
  tileBadge: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 },
  tileKind: { fontSize: 12, fontWeight: fontWeight.medium, color: color.mutedForeground, flexShrink: 1 },
  closeBtn: { width: 24, height: 24, borderRadius: 12, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  tileTitle: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.foreground },
  tileDetail: { fontSize: 12, color: color.mutedForeground },
  tileFoot: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: "auto" },
  liveRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  liveText: { fontSize: 12, fontWeight: fontWeight.medium, color: color.success },
  emptyCard: { padding: space(5), borderRadius: 16, backgroundColor: color.card, borderWidth: 1, borderColor: color.border, alignItems: "center", gap: space(1.5) },
  emptyTitle: { fontSize: 16, fontWeight: fontWeight.semibold, color: color.foreground },
  end: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 },
  detail: { fontSize: 14, color: color.mutedForeground },
  tag: { fontSize: 12, color: color.mutedForeground },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.success },
});
