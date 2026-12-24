// The sessions list's rows (Sessions.tsx): projects, sessions and their shared styles.
import { memo, type ReactNode, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { haptic } from "../haptics";
import { SvgCss } from "react-native-svg/css";
import { accessibilityLabel, ContextMenu, frame, Host, Image as UIImage, Menu, menuOf, RNHostView, Section as UISection, disabled } from "../menu";
import { type Project, projectInitials, resetAhead, type Row, statusWords } from "../../../app/shared/rows";
import { effectiveMark, iconOf, type LiveTurn, liveTurnOf, markGlyph, RESET_POLL_MS, rolledMark, tintOf } from "../../../app/shared/sidebar";
import { answering, answerOf, overlay } from "../../../app/shared/cards-state";
import { closed } from "../../../app/shared/session/actions";
import { snoozedWords } from "../../../app/shared/snooze";
import { newSessionIn, sentAt, SIDEBAR_WORDS } from "../../../app/shared/words";
import { Chat, CheckCircle, ChevronDown, Folder, FolderPlus, HandRaised, Pin, Plus, SidebarClock, SidebarError, SidebarQuestion, SidebarSpinner } from "../../../app/ui/src/icons";
import { Clock } from "../../../app/ui/src/icons/source";
import { Spin } from "../compose/motion";
import { computers, type Listed, type ListedSpace, type ListedFolder, thread, threadMacNow } from "../mac/mac";
import { hasCached } from "../cache";
import { color, fontWeight, radius, space, spacing, text, touch } from "../theme";
import { ARCHIVE_KINDS, ARCHIVE_ORDERS, type ArchiveFilter, archiveFilter, type Choice, leftWords, type Opens, rowChoices, rowMenu } from "./actions";
import type { ArchiveShown } from "./layout";
import { getProjectLogo, logoSvg, logoUri, macOf, SHARED_PX, subscribeLogos, svgShot, svgShots } from "./logos";
import { rowSpaceChoices } from "./spaces";
import { Tilt, Turn } from "./motion";

export { FoldCell } from "./motion";

// The tiles' hues in theme.css's order, which is the desktop's TAGS (sidebar/row.tsx) [D283].
export const TILES = Object.keys(color).filter((name) => name.startsWith("tile") && name !== "tileInk").map((name) => color[name]!);

/**
 * An SVG logo as the desktop's <img> draws it, which react-native-svg doesn't on its own: a root sized but with no
 * viewBox scales to fit rather than being cut to its corner, and a dark scheme's rules win, the app being dark.
 */
function asImage(xml: string) {
  const root = /<svg\b[^>]*>/i.exec(xml)?.[0] ?? "";
  const [w, h] = ["width", "height"].map((name) => new RegExp(`\\s${name}\\s*=\\s*["']?([\\d.]+)`, "i").exec(root)?.[1]);
  const sized = !/\sviewBox\s*=/i.test(root) && w && h;
  // Only when added: an undefined viewBox would override the root's own.
  return { xml: xml.replace(/@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/gi, "$1"), ...(sized && { viewBox: `0 0 ${w} ${h}` }) };
}

/**
 * A project's logo, as the desktop's `/project-icon/` gives it: a picked image, else one its folder has [D27]. Read from
 * the device's kept logos on the first frame (`logos.ts`), which asks the computer again once it is in.
 */
export function useLogo(project: Pick<Project, "id" | "icon"> & { mac?: string } | undefined) {
  // A project of All's carries its computer; else the one in front's, or whichever has it.
  const mac = useSyncExternalStore(computers.subscribe, () => project && macOf(project));
  const logo = useSyncExternalStore(subscribeLogos, () => (project && mac ? getProjectLogo(mac, project) : null));
  const svg = logo && mac && logo.kind === "svg" ? logoSvg(mac, logo) : null;
  return logo && mac && (svg || logo.kind !== "svg") ? { uri: logoUri(mac, logo), svg } : null;
}

/** A kept logo at `size`, a project's or a space's. */
export function LogoImage({ logo, size = spacing.iconMd }: { logo: NonNullable<ReturnType<typeof useLogo>>; size?: number }) {
  const svg = useMemo(() => (logo.svg ? asImage(logo.svg) : null), [logo.svg]);
  const box = [st.badge, { width: size, height: size, borderRadius: size * (radius.badge / spacing.iconMd) }];
  if (svg) return <View style={box}><SvgCss {...svg} width={size} height={size} /></View>;
  return <Image accessibilityIgnoresInvertColors source={{ uri: logo.uri }} style={box} resizeMode="cover" />;
}

/** Draws each SVG logo the Live Activity card needs into its PNG, off screen and one at a time (logos.ts `svgShots`). */
export function LogoShots() {
  const shot = useSyncExternalStore(svgShots.subscribe, () => svgShots.get()[0]);
  const ref = useRef<{ toDataURL: (done: (png: string) => void, size: object) => void }>(null);
  const svg = useMemo(() => (shot ? asImage(shot.xml) : null), [shot]);
  // One that never draws (an SVG it can't read lays out nothing): skipped, not holding up the rest.
  useEffect(() => {
    if (!shot) return;
    const late = setTimeout(() => svgShot(shot, ""), 5000);
    return () => clearTimeout(late);
  }, [shot]);
  if (!shot || !svg) return null;
  const draw = () => ref.current?.toDataURL((png) => svgShot(shot, (png ?? "").replace(/\s/g, "")), { width: SHARED_PX, height: SHARED_PX });
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: -2 * SHARED_PX, opacity: 0 }}>
      <SvgCss key={shot.n} {...svg} {...({ ref } as object)} width={SHARED_PX} height={SHARED_PX} onLayout={draw} />
    </View>
  );
}

/**
 * A project's badge, the desktop's ProjectBadge: its logo (`useLogo`), else an emoji picked in its settings, else its
 * initials on its colour, picked or from its name; no project, the chat bubble its tab shows [D62 D214].
 */
export const ProjectBadge = memo(function ProjectBadge({ project }: { project: Pick<Project, "id" | "name" | "icon" | "colour"> & { mac?: string } | undefined }) {
  const logo = useLogo(project);
  if (!project) return <Chat className="size-icon-md" />;
  if (logo) return <LogoImage logo={logo} />;
  const { kind, value } = iconOf(project.icon);
  if (kind === "emoji") return <View style={[st.badge, { backgroundColor: color.fill }]}><Text style={{ ...text.base, lineHeight: spacing.iconMd }}>{value}</Text></View>;
  const hue = TILES[tintOf(project)] ?? TILES[0];
  return (
    <View style={[st.badge, { backgroundColor: hue }]}>
      <Text style={{ ...text.badge, color: color.tileInk }}>{projectInitials(project.name)}</Text>
    </View>
  );
});

/**
 * A row's one trailing mark, the desktop's SidebarMark (sidebar/row.tsx): a spinner while it runs, a glyph when it needs
 * you (`glyphOf`), a small blue dot for a new reply (and with no row), a small grey dot for background work, or nothing.
 */
export function SidebarMark({ mark: given, label, row }: { mark?: Row["mark"] | null; label: string; row?: Pick<Row, "mark" | "state"> & { reason?: unknown } }) {
  // None given, the row's own; null, none.
  const mark = given === undefined ? row?.mark : given;
  if (mark === "working")
    return (
      <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={st.slot}>
        <Spin><SidebarSpinner className="size-icon-sm text-foreground" /></Spin>
      </View>
    );
  if (mark === "needs" || mark === "amber" || mark === "unread")
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={label} style={st.slot}>
        {!row || mark === "unread" ? <View style={st.dot} /> : glyphOf(mark, row)}
      </View>
    );
  if (mark === "background")
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={label} style={st.slot}>
        <View style={[st.dot, { backgroundColor: color.mutedForeground }]} />
      </View>
    );
  return null;
}

/** What waits on you, as the desktop's glyphOf: a usage limit a grey clock, a failure a red exclamation, an approval a yellow raised hand, a question a yellow question mark. */
function glyphOf(mark: Row["mark"], row: Pick<Row, "state"> & { reason?: unknown }) {
  const glyph = markGlyph(mark, row);
  if (glyph === "limit") return <SidebarClock className="size-icon-md text-muted-foreground" />;
  // Turned over, its ring's i reads as an exclamation.
  if (glyph === "failed") return <View style={{ transform: [{ rotate: "180deg" }] }}><SidebarError className="size-icon-md text-destructive" /></View>;
  return glyph === "approval" ? <HandRaised className="size-icon-md text-group-yellow" /> : <SidebarQuestion className="size-icon-md text-group-yellow" />;
}

/** A closed folder's or group's one mark, the desktop's Rolled (sidebar/folders.tsx): the first of its chats that needs you, failed, runs or is new. */
export function Rolled({ rows }: { rows: Row[] }) {
  const rolled = rolledMark(rows, null);
  return rolled ? <SidebarMark mark={rolled.top.mark} label={`${rolled.hidden} hidden`} row={rolled.top} /> : null;
}

/** What `row`'s thread shows of its turn where it's the chat open on this phone, its answers on their way already in. */
function liveOf(row: Listed): LiveTurn {
  const open = thread.get();
  return open?.id === row.id && threadMacNow() === row.mac && open.session ? liveTurnOf(overlay(open.session, answering.get().get(row.id))) : "";
}
const onLive = (heard: () => void) => {
  const offs = [thread.subscribe(heard), answering.subscribe(heard)];
  return () => offs.forEach((off) => off());
};
/** Whether the card `row` waits on, the one Rust's notice names, is answered here with none left; refused, it isn't. */
export function cardAnswered(row: Listed) {
  const notice = (row as { notice?: { id?: string } | null }).notice?.id;
  const answer = notice?.startsWith("ask:") ? answerOf(row.id, notice.slice(4)) : undefined;
  return answer !== undefined && answer.error === undefined && liveOf(row) !== "card";
}

/**
 * The mark a row draws, the desktop's useMark: Rust's, and for the chat open on this phone what its thread already shows
 * (shared effectiveMark). A send or an answer on its way is in the row already (Sessions.tsx). Waiting on a usage limit, it draws again till the reset has passed: a poll, as timers sleep.
 */
function useMark(row: Listed): Row["mark"] {
  const live = useSyncExternalStore(onLive, () => liveOf(row));
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const ahead = resetAhead(row.resets);
  useEffect(() => {
    if (!ahead) return;
    const timer = setInterval(redraw, RESET_POLL_MS);
    return () => clearInterval(timer);
  }, [ahead]);
  return effectiveMark(row, { live, sending: false, answered: false, inFront: false });
}

/** A project's row, the desktop's ProjectRow: its badge, its name, folded its chats' one mark (`Rolled`), and its New session; held, the desktop's project menu. */
export const ProjectRow = memo(function ProjectRow({ project, computer, count, open, rows, onToggle, onNew, menu }: { project: Project; computer?: string; count?: number; open: boolean; rows: Row[]; onToggle: () => void; onNew: () => void; menu?: Choice[] }) {
  const line = (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={computer ? `${project.name}, ${computer}` : project.name} accessibilityState={{ expanded: open }} onPress={onToggle} style={({ pressed }) => [st.row, st.indent, st.projectRow, pressed && st.pressed]}>
        {/* Desktop redesign Group header (groups.tsx): badge, bold name, subtle fold chevron, count, dot when folded over attention, + button. */}
        <Text style={[st.title, { fontWeight: fontWeight.semibold }]} numberOfLines={1}>{project.name}{computer ? <Text style={st.computer}>{` · ${computer}`}</Text> : null}</Text>
        {count ? <Fold open={open} /> : null}
        <View style={{ flex: 1 }} />
        {count ? <Text style={st.count}>{count}</Text> : null}
        {!open && <Rolled rows={rows} />}
      </Pressable>
      {/* Desktop uses Plus (+) on every group header (groups.tsx:115). */}
      <View style={st.projectAction}>
        <Pressable accessibilityRole="button" accessibilityLabel={newSessionIn(project.name)} onPress={() => (haptic.light(), onNew())} hitSlop={(touch - space(5)) / 2} style={({ pressed }) => [st.action, pressed && st.pressed]}>
          <Plus width={17} height={17} color={color.faintForeground} />
        </Pressable>
      </View>
      <View pointerEvents="none" style={st.badgeAt}>
        <ProjectBadge project={project} />
      </View>
    </View>
  );
  return (
    <Host ignoreSafeArea="all">
      <ContextMenu modifiers={[disabled(!menu)]}>
        <ContextMenu.Items>{menuOf(menu ?? [])}</ContextMenu.Items>
        <ContextMenu.Trigger>
          <RNHostView matchContents boundedByHost>{line}</RNHostView>
        </ContextMenu.Trigger>
      </ContextMenu>
    </Host>
  );
});

/**
 * A session on one line, the desktop's SessionRowItem: with `badged` (the dock's) its project's badge first; its title and
 * its mark; under its project, at the name's x. A search's hit has its message under the title. `mac`, the Mac its list
 * came from; none, a stale list's, its actions wait. `named`: its computer after the title, out of its project's place.
 */
type ChatProps = {
  row: Listed; badged?: boolean; project?: Project; computer?: string; named?: boolean; indent: number; snippet?: string; mac?: string;
  labels?: readonly string[]; spaces: ListedSpace[]; folders: ListedFolder[]; picked?: boolean;
  /** Selecting, whether the chats picked are archived ones: only their like is picked with them, as on the desktop. */
  pickedClosed?: boolean;
  onOpen: (row: Listed) => void; onFork: (row: Listed) => void; projectSettings: (row: Listed) => void; pick: (row: Listed) => void;
};

// The card lives in the menu overlay. Keep its height out of the list cell's Yoga layout.
const previewHost = { matchContents: true, style: { position: "absolute" } } as const;

export const SessionRow = memo(function SessionRow({ row, badged, project, computer, named, indent, snippet, mac, labels, spaces, folders, onOpen, onFork, projectSettings, picked, pickedClosed, pick }: ChatProps) {
  // iOS needs the trigger immediately, but the menu and card only when a finger lands.
  const [touched, setTouched] = useState(false);
  const opens: Opens = { fork: () => onFork(row), projectSettings: () => projectSettings(row) };
  const onSelect = () => pick(row);
  const picking = picked === undefined ? undefined : { on: picked, toggle: onSelect };
  const pickable = picking && mac !== undefined && (pickedClosed ?? closed(row)) === closed(row);
  // Only what can be picked has a circle; a picked one keeps its check if its computer goes away.
  const box = picking && (picking.on || pickable);
  // A stale list's row still opens on the thread the phone kept, to write into it meanwhile [D98]; its actions wait [D99].
  const kept = mac !== undefined || hasCached(row.mac, `thread:${row.id}`);
  const onPress = picking ? (pickable ? picking.toggle : undefined) : kept ? () => (haptic.soft(), onOpen(row)) : undefined;
  // VoiceOver's Actions opens them from the bottom: iOS's context menu is the RN row's host's, out of VoiceOver's reach.
  const choices = (at: string): Choice[] => [{ label: "Select", icon: "CheckCircle", run: onSelect }, ...rowSpaceChoices(row, spaces, folders), ...rowChoices(row, at, opens, labels)];
  const onActions = mac === undefined ? undefined : () => rowMenu(row, choices(mac));
  const title = row.title || SIDEBAR_WORDS.untitled;
  const marked = useMark(row);
  const staleWorking = mac === undefined && marked === "working";
  const mark = staleWorking ? null : marked;
  const words = staleWorking ? undefined : statusWords({ ...row, mark: marked, state: marked === "working" && row.state === "waiting_answer" ? "working" : row.state });
  const line = (
    <Pressable onTouchStart={onActions && !picking && !touched ? () => setTouched(true) : undefined} accessibilityRole={box ? "checkbox" : "button"} accessibilityState={picking ? { checked: box ? picking.on : undefined, disabled: !pickable } : undefined} accessibilityLabel={[title, named && computer, row.pinned && !closed(row) && SIDEBAR_WORDS.pinned, words].filter(Boolean).join(", ")} accessibilityHint={picking ? undefined : onActions && "Hold for its actions"} accessibilityActions={!picking && onActions ? [{ name: "longpress", label: "Actions" }] : undefined} onAccessibilityAction={picking ? undefined : onActions} onPress={onPress} style={({ pressed }) => [st.row, indent > 0 && { paddingLeft: space(2) + indent * space(6) }, pressed && st.pressed, picking && !pickable && { opacity: 0.4 }]}>
      {/* Unpicked, CheckCircle's ring alone: the desktop has no icon for it. */}
      {box ? picking.on ? <CheckCircle width={22} height={22} color={color.link} /> : <View style={{ width: 18, height: 18, margin: 2, borderRadius: 9, borderWidth: 2, borderColor: color.faintForeground }} /> : null}
      {badged && <ProjectBadge project={project} />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[st.chatTitle, row.archived ? { color: color.markerForeground } : null]} numberOfLines={1}>{title}{named && computer ? <Text style={st.computer}>{` · ${computer}`}</Text> : null}</Text>
        {/* Only a search's hit has a line under it; what it's doing is its mark and its held card's, as the desktop's [D51]. */}
        {snippet ? <Text style={st.snippet} numberOfLines={1}>{snippet}</Text> : null}
      </View>
      {/* Pinned shows wherever the row is: Pinned, Needs you, Working, a search. */}
      {row.pinned && !closed(row) ? <Pin width={13} height={13} color={color.faintForeground} /> : null}
      <View style={!closed(row) && { marginRight: space(0.5) }}>
        {row.snoozed && !mark ? (
          // Snoozed, it keeps its place in a space, with this; only when nothing else shows, as the desktop's.
          <View accessible accessibilityRole="image" accessibilityLabel={snoozedWords(row.snoozed)} style={st.slot}>
            <Clock className="size-icon-sm text-faint-foreground" />
          </View>
        ) : (
          <SidebarMark row={row} mark={mark} label={words ?? ""} />
        )}
      </View>
    </Pressable>
  );
  // Disabling the SwiftUI menu also disables taps on its trigger, including the checkbox.
  if (mac === undefined || picking) return line;
  const items = touched && menuOf(choices(mac));
  const left = touched && leftWords(row);
  // Held, iOS's own context menu lifts a card of the row (the desktop's hover card) over its actions.
  return (
    <Host ignoreSafeArea="all">
      <ContextMenu>
        <ContextMenu.Items>{left ? <UISection title={left}>{items}</UISection> : items}</ContextMenu.Items>
        <ContextMenu.Trigger>
          <RNHostView matchContents boundedByHost>{line}</RNHostView>
        </ContextMenu.Trigger>
        <ContextMenu.Preview>
          {touched && <RNHostView {...previewHost}>
            <View style={st.preview}>
              <Text style={st.previewTitle} numberOfLines={3}>{title}</Text>
              {project || computer ? (
                <View style={st.previewLine}>
                  {project ? <ProjectBadge project={project} /> : null}
                  <Text style={st.snippet} numberOfLines={1}>{[project?.name, computer].filter(Boolean).join(" · ")}</Text>
                </View>
              ) : null}
              <Text style={st.snippet}>{words ?? `Last message ${sentAt(row.sent)}`}</Text>
            </View>
          </RNHostView>}
        </ContextMenu.Preview>
      </ContextMenu>
    </Host>
  );
}, (a, b) => (Object.keys(a) as (keyof ChatProps)[]).every((key) => {
  const prev = a[key], next = b[key];
  return prev === next || (Array.isArray(prev) && Array.isArray(next) && prev.length === next.length && prev.every((v, i) => v === next[i]));
}));

/** As in Expo's MenuView, Yoga sizes the trigger in one pass, including wrapped text. */
export const Held = ({ menu, children }: { menu?: Choice[]; children: ReactNode }) =>
  !menu?.length ? children : (
    <Host ignoreSafeArea="all">
      <ContextMenu>
        <ContextMenu.Items>{menuOf(menu)}</ContextMenu.Items>
        <ContextMenu.Trigger>
          <RNHostView matchContents boundedByHost><View>{children}</View></RNHostView>
        </ContextMenu.Trigger>
      </ContextMenu>
    </Host>
  );

/** A folder row inside a Space or Project (matching desktop `sidebar/folders.tsx`), with native iOS context menu; a live one has its own `icon` and `end`. */
export const FolderRow = memo(function FolderRow({ name, open, count, indent = 0, pinned, icon, end, onToggle, menu }: { name: string; open: boolean; count: number | string | null; indent?: number; pinned?: boolean; icon?: ReactNode; end?: ReactNode; onToggle: () => void; menu?: Choice[] }) {
  return (
    <Held menu={menu}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onToggle())} style={({ pressed }) => [st.row, indent > 0 && { paddingLeft: space(2) + indent * space(6) }, pressed && st.pressed]}>
        <Tilt open={open}>{icon ?? <Folder width={17} height={17} color={color.mutedForeground} />}</Tilt>
        <Text style={[st.title, { fontWeight: fontWeight.medium }]} numberOfLines={1}>{name}</Text>
        <Fold open={open} />
        <View style={{ flex: 1 }} />
        {end}
        {pinned ? <Pin width={13} height={13} color={color.faintForeground} /> : null}
        {count ? <Text style={st.count}>{count}</Text> : null}
      </Pressable>
    </Held>
  );
});

/** Desktop redesign quiet "+ New chat" row with optional right-aligned Add project button (groups.tsx NewChatRow). */
export const NewChatLine = memo(function NewChatLine({ onNewChat, onAddProject }: { onNewChat: () => void; onAddProject?: () => void }) {
  return (
    <View style={st.newChatWrap}>
      <Pressable accessibilityRole="button" onPress={() => (haptic.light(), onNewChat())} style={({ pressed }) => [st.row, { flex: 1 }, pressed && st.pressed]}>
        <Plus width={17} height={17} color={color.faintForeground} />
        <Text style={st.newChatText}>New chat</Text>
      </Pressable>
      {onAddProject ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Add project" hitSlop={8} onPress={() => (haptic.soft(), onAddProject())} style={({ pressed }) => [st.action, pressed && st.pressed]}>
          <FolderPlus width={17} height={17} color={color.faintForeground} />
        </Pressable>
      ) : null}
    </View>
  );
});

/** Desktop redesign collapsible loose "Chats" group header inside a Space (groups.tsx Group when project is null). */
export const ChatsGroupRow = memo(function ChatsGroupRow({ open, count, rows, onToggle, onNew }: { open: boolean; count: number; rows: Row[]; onToggle: () => void; onNew: () => void }) {
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onToggle())} style={({ pressed }) => [st.row, st.projectRow, pressed && st.pressed]}>
        <Chat width={17} height={17} color={color.mutedForeground} />
        <Text style={[st.title, { fontWeight: fontWeight.semibold }]} numberOfLines={1}>Chats</Text>
        <Fold open={open} />
        <View style={{ flex: 1 }} />
        {count > 0 ? <Text style={st.count}>{count}</Text> : null}
        {!open && <Rolled rows={rows} />}
      </Pressable>
      <View style={st.projectAction}>
        <Pressable accessibilityRole="button" accessibilityLabel="New chat" hitSlop={(touch - space(5)) / 2} onPress={() => (haptic.light(), onNew())} style={({ pressed }) => [st.action, pressed && st.pressed]}>
          <Plus width={17} height={17} color={color.faintForeground} />
        </Pressable>
      </View>
    </View>
  );
});

/** Thin hairline separating pinned items from unpinned groups inside a Space. */
export const SpaceDivider = () => <View style={st.spaceDivider} />;

/** Section header for Inbox groups (Needs you, Working, Quiet, Snoozed, Archived). */
export const SectionHeader = ({ title, open, noFold, trailing, onToggle }: { title: string; open: boolean; noFold?: boolean; trailing?: ReactNode; onToggle: () => void }) => (
  <View style={[st.headRow, trailing != null && st.headMenu]}>
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: open }} disabled={noFold} onPress={onToggle} style={st.head}>
      <Text style={st.sectionTitle} numberOfLines={1}>{title}</Text>
      {!noFold && <Fold open={open} />}
    </Pressable>
    {trailing ?? null}
  </View>
);

/** Archived's "…": which chats show and in what order, the desktop's Archived page's menus, and Select all of them. */
export function ArchiveMenu({ of, onSelect }: { of: ArchiveShown; onSelect: (rows: Listed[]) => void }) {
  const { filter, projects, rows } = of;
  const set = (to: Partial<ArchiveFilter>) => archiveFilter.set({ ...archiveFilter.get(), ...to });
  const one = <K extends keyof ArchiveFilter>(label: string, key: K, choices: readonly { value: ArchiveFilter[K]; label: string }[]): Choice => ({
    label, run: () => {}, sub: choices.map((each) => ({ label: each.label, on: filter[key] === each.value, run: () => set({ [key]: each.value }) })),
  });
  return (
    <Host matchContents>
      <Menu label={<UIImage systemName="ellipsis" size={15} color={color.mutedForeground} modifiers={[frame({ width: 36, height: touch }), accessibilityLabel("Filter archived chats")]} />}>
        {menuOf([
          ...(rows.length ? [{ label: "Select all", icon: "CheckCircle", run: () => onSelect(rows) }] : []),
          one("Type", "kind", ARCHIVE_KINDS),
          ...(projects.length ? [one("Project", "project", [{ value: "all", label: "All projects" }, ...projects])] : []),
          one("Sort by", "order", ARCHIVE_ORDERS),
        ])}
      </Menu>
    </Host>
  );
}

/** Compact "N more" expander row inside a collapsed/capped group. */
export const MoreRow = ({ count, onPress }: { count: number; onPress: () => void }) => (
  <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), onPress())} style={({ pressed }) => [st.moreRow, pressed && st.pressed]}>
    <Text style={st.moreText}>{count} more</Text>
  </Pressable>
);

/** A fold's chevron: right while folded, down while open, turning between them. */
export const Fold = ({ open }: { open: boolean }) => <Turn open={open}><ChevronDown width={13} height={13} color={color.faintForeground} /></Turn>;

export const st = StyleSheet.create({
  page: { flex: 1, backgroundColor: "transparent" },
  list: { paddingHorizontal: space(2), paddingBottom: space(2) },
  // Over the search bar: in the home indicator's inset, or 29 up where there is none (a home button) [D169].
  float: { position: "absolute", right: 16, bottom: 64, paddingBottom: 29 },
  // Select's bar and Undo's, where New chat floats.
  bottomBar: { position: "absolute", left: 16, right: 16, bottom: 64, paddingBottom: 29 },
  bar: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 52, paddingHorizontal: 20, borderRadius: radius.capsule, overflow: "hidden" },
  barText: { flex: 1, fontSize: 15, color: color.foreground, textAlign: "center" },
  barAction: { fontSize: 17, fontWeight: "600", color: color.link },
  barEnd: { flexDirection: "row", gap: space(4) },
  // The hold's card over the row's actions: its whole title, its project and computer, how it stands.
  preview: { width: 300, padding: 16, gap: 6, backgroundColor: color.popover },
  previewTitle: { fontSize: 17, fontWeight: "600", color: color.foreground },
  previewLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  // NavSection's title row, a section's gap (gap-4) over it.
  headRow: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(4), marginBottom: space(1), paddingRight: space(1.5) },
  // With a menu, as tall as a finger needs, out of its margins: the title stays where it was.
  headMenu: { marginTop: space(4) - (touch - spacing.sectionTitle) / 2, marginBottom: space(1) - (touch - spacing.sectionTitle) / 2 },
  head: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(1), minHeight: spacing.sectionTitle, paddingLeft: space(2) },
  sectionTitle: { fontSize: 15, fontWeight: fontWeight.medium, color: color.faintForeground, flexShrink: 1 },
  sectionUpper: { fontSize: 12, fontWeight: fontWeight.semibold, letterSpacing: 0.65, textTransform: "uppercase", color: color.faintForeground, flexShrink: 1 },
  count: { fontSize: 12, color: color.faintForeground, marginRight: space(1), fontVariant: ["tabular-nums"] },
  newChatWrap: { flexDirection: "row", alignItems: "center", paddingRight: space(1) },
  newChatText: { fontSize: 15.5, color: color.faintForeground },
  spaceDivider: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider, marginHorizontal: space(2), marginVertical: space(2) },
  moreRow: { paddingLeft: space(8), paddingVertical: space(2) },
  moreText: { fontSize: 13, color: color.faintForeground },
  // NavRow: r10, ps-2 pe-1.5, gap-2; as tall as a finger needs, where the desktop's is 30.
  row: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: touch, borderRadius: radius.row, paddingLeft: space(2), paddingRight: space(1.5) },
  indent: { paddingLeft: space(8) },
  // The project row leaves its New session room at its end; the button sits over it, a sibling.
  projectRow: { paddingRight: space(1.5) + space(5.25) + space(2) },
  projectAction: { position: "absolute", top: 0, bottom: 0, right: space(1.5), justifyContent: "center" },
  pressed: { backgroundColor: color.fill },
  // The desktop's text-sm, regular, at the phone's reading size.
  title: { fontSize: 16, color: color.foreground, flexShrink: 1 },
  chatTitle: { fontSize: 16, color: color.foreground },
  snippet: { fontSize: 13, color: color.mutedForeground, marginTop: 2 },
  computer: { fontSize: 13, color: color.mutedForeground },
  slot: { width: space(5.25), height: space(5), alignItems: "center", justifyContent: "center" },
  dot: { width: space(1.5), height: space(1.5), borderRadius: radius.capsule, backgroundColor: color.link },
  // RowAction: 21×20, its 14 glyph.
  action: { width: space(5.25), height: space(5), borderRadius: radius.xs, alignItems: "center", justifyContent: "center" },
  badge: { width: spacing.iconMd, height: spacing.iconMd, borderRadius: radius.badge, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  // Over the room the row leaves it, 5 in, as RowAction's 22 square there.
  badgeAt: { position: "absolute", top: 0, bottom: 0, left: space(1.25), width: space(5.5), alignItems: "center", justifyContent: "center" },
  offline: { alignItems: "center", paddingVertical: space(1) },
  // Nothing to show and its computer down: what went wrong as pairing's card has it, in the middle.
  trouble: { alignItems: "center", justifyContent: "center", gap: space(2), paddingHorizontal: space(6) },
  empty: { ...text.sm, color: color.faintForeground, minHeight: spacing.navRow, paddingHorizontal: space(2), lineHeight: spacing.navRow },
});
