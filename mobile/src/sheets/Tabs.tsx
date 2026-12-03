// The session's tabs on the computer, as Rust pushes them with its thread: each opens in what the phone has for it
// (a page live, its terminal, file, note, PR, mockup, workers), or says to open it on the computer [w08].
import * as Haptics from "expo-haptics";
import { type ComponentType, useState, useSyncExternalStore } from "react";
import { Alert, Dimensions, StyleSheet, Text, View } from "react-native";
import { ago } from "../../../app/shared/rows";
import { TERMINAL_WORDS } from "../../../app/shared/terminal";
import type { SessionTab } from "../../../app/shared/thread";
import { Compare, Dock, Document, FileDocument, Globe, ImageSquare, type IconProps, Phone, PlayCircle, PullRequestOpen, RobotHead, StickyNote } from "../../../app/ui/src/icons";
import { Clock } from "../../../app/ui/src/landing/icons";
import { TeamGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { signed } from "../act/act";
import { lists, thread } from "../mac/mac";
import { refusal, terminalArgs, terminalStart } from "../powers/powers";
import { color } from "../theme";
import { chevron, Card, group, icon } from "./group";
import { type Open, sheet } from "./open";
import { Line, Sheet, st } from "./Sheet";
import { phoneSize } from "./Terminal";

const ICONS: Record<string, ComponentType<IconProps>> = {
  browser: Globe, terminal: Dock, file: Document, attachment: FileDocument, pr: PullRequestOpen, review: Compare, background: Clock,
  note: StickyNote, actions: PlayCircle, mockup: ImageSquare, device: Phone, workers: TeamGlyph as ComponentType<IconProps>, subagents: RobotHead,
};
const NAMES: Record<string, string> = { review: "Review", background: "Background history", note: "Note", actions: "Actions", mockup: "Mockup", device: "Device", workers: "Workers", subagents: "Subagents" };
const base = (path: string) => path.split("/").filter(Boolean).pop() ?? path;

/** Its words: a page's address (host, then the rest grey), a terminal by its order, a file's name, a PR's number. */
function title(tab: SessionTab, all: SessionTab[]): [string, string?] {
  const target = tab.target ?? "";
  if (tab.kind === "browser") {
    const bare = target.replace(/^https?:\/\//, "");
    const at = bare.indexOf("/");
    return at < 0 ? [bare] : [bare.slice(0, at), bare.slice(at).replace(/^\/$/, "")];
  }
  if (tab.kind === "terminal") {
    const terminals = all.filter((each) => each.kind === "terminal");
    return [terminals.length > 1 ? `${TERMINAL_WORDS.name} ${terminals.indexOf(tab) + 1}` : TERMINAL_WORDS.name];
  }
  if (tab.kind === "file" || tab.kind === "attachment") return [base(target)];
  if (tab.kind === "pr") return [target === "list" || !target ? "Pull requests" : target.includes("#") ? target.slice(target.indexOf("/") + 1).replace("#", " #") : `#${target}`];
  if (tab.kind === "mockup") return [thread.get()?.session?.mockups?.find((each) => each.worker === target)?.title || NAMES.mockup];
  return [NAMES[tab.kind] ?? tab.kind];
}

/** Where it opens on the phone; none: only on the computer. */
function destination(id: string, tab: SessionTab): Open | "live" | "terminal" | null {
  const target = tab.target ?? undefined;
  switch (tab.kind) {
    case "browser": return "live";
    case "terminal": return "terminal";
    case "file": return target ? { kind: "file", path: target } : null;
    case "note": return { kind: "notes", note: target };
    case "review": return { kind: "changes" };
    case "background": return { kind: "background" };
    case "mockup": return target ? { kind: "mockup", worker: target } : null;
    case "workers": return { kind: "workers", worker: target };
    case "subagents": return { kind: "workers", agent: target };
    case "pr": {
      const pr = lists.get().rows.find((row) => row.id === id)?.prs?.prs.find((each) => String(each.number) === target?.replace(/^.*#/, ""));
      return pr ? { kind: "pr", pr } : { kind: "prs" };
    }
    default: return null;
  }
}

/** Terminal tab `tab` of session `id` in its sheet, once signed for: a new tab is granted as it is made, its shell then
 *  starting unsigned in the sheet, which gives the grant up if left first. */
export function openTerminal(id: string, tab: { id: string; name: string; fresh?: boolean }) {
  const size = phoneSize(Dimensions.get("window"));
  void signed(terminalArgs(id, tab.id, size, tab.fresh)).then((reply) => {
    if (!reply.ok) return Alert.alert("Couldn't open the terminal", refusal(reply));
    sheet.set({ id, kind: "terminal", tab: tab.id, name: tab.name, start: tab.fresh ? terminalStart(id, tab.id, size) : undefined });
  });
}

export function Tabs({ id, onClose }: { id: string; onClose: () => void }) {
  const open = useSyncExternalStore(thread.subscribe, thread.get);
  const tabs = open?.id === id ? open.session?.tabs : undefined;
  // A computer from before the Tabs sheet sends no tabs with its snapshot; today's always sends them, empty or not.
  const older = open?.id === id && open.status === "ready" && !open.session.tabs;
  // A tab's page or sheet opens once this one has slid down: iOS shows a full-screen one only then [D86].
  const [then, setThen] = useState<() => void>();
  const pick = (tab: SessionTab, all: SessionTab[]) => {
    const to = destination(id, tab);
    if (!to) return Alert.alert("Open it on your computer", "This tab shows only in Brigadier on your computer.");
    void Haptics.selectionAsync();
    setThen(() => () => {
      if (to === "live") return sheet.set({ id, kind: "screen", tab: tab.id });
      if (to === "terminal") return openTerminal(id, { id: tab.id, name: title(tab, all)[0] });
      sheet.set({ ...to, id });
    });
  };
  const row = (tab: SessionTab, all: SessionTab[], closed: boolean) => {
    const [name, rest] = title(tab, all);
    const live = !closed && (tab.kind === "browser" || tab.kind === "terminal");
    const end = (
      <View style={styles.end}>
        {closed && tab.at ? <Text style={styles.detail} numberOfLines={1}>{ago(tab.at, Date.now())}</Text> : null}
        {!closed && tab.driver ? <Text style={styles.tag}>Agent</Text> : null}
        {live ? <View style={styles.dot} /> : null}
        {closed ? null : chevron}
      </View>
    );
    return (
      <Line key={`${closed ? "c" : "o"}-${tab.id}-${tab.at ?? 0}`} icon={icon(ICONS[tab.kind] ?? Globe)} end={end} onPress={closed ? undefined : () => pick(tab, all)} label={[name, rest].filter(Boolean).join("")}>
        <Text style={[st.lineText, closed && { color: color.mutedForeground }]} numberOfLines={1}>
          {name}
          {rest ? <Text style={group.detail}>{rest}</Text> : null}
        </Text>
      </Line>
    );
  };
  const shown = tabs?.open ?? [];
  const closed = (tabs?.closed ?? []).slice(0, 5);
  return (
    <Sheet title="Tabs" description="Live from your computer, as they are there." shut={then !== undefined} onClose={then ?? onClose}>
      {shown.length === 0 ? <Text style={group.empty}>{older ? "Update Brigadier on your computer to see its tabs here." : "No tabs are open in this chat on your computer."}</Text> : <Card>{shown.map((tab) => row(tab, shown, false))}</Card>}
      {closed.length > 0 && (
        <>
          <Text style={group.heading}>Closed</Text>
          <Card>{closed.map((tab) => row(tab, closed, true))}</Card>
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  end: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 },
  detail: { fontSize: 15, color: color.mutedForeground },
  tag: { fontSize: 13, color: color.mutedForeground },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: color.success },
});
