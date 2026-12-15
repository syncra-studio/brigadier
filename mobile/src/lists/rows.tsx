// The sessions list's rows (Sessions.tsx): a project's, a session's, iOS's swipe on one, and the styles both share.
import { memo, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Animated, Image, PanResponder, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { haptic } from "../haptics";
import { SvgCss } from "react-native-svg/css";
import { ContextMenu, Host, menuOf, RNHostView, Section as UISection, disabled } from "../menu";
import { hasBackground, hueOf, isApproval, type Project, projectInitials, type Row, statusWords } from "../../../app/shared/rows";
import { closed } from "../../../app/shared/session/actions";
import { newSessionIn, sentAt, SIDEBAR_WORDS } from "../../../app/shared/words";
import { Archive, Chat, CheckCircle, ChevronDown, ChevronRight, Folder, FolderPlus, Pin, Plus, SidebarSpinner } from "../../../app/ui/src/icons";
import { Clock } from "../../../app/ui/src/icons/source";
import { Spin } from "../compose/motion";
import { computers, type Listed } from "../mac/mac";
import { hasCached } from "../cache";
import { color, fontWeight, radius, space, spacing, text, touch } from "../theme";
import { archiveRows, type Choice, leftWords, type Opens, rowChoices, rowMenu } from "./actions";
import { getProjectLogo, logoSvg, logoUri, macOf, subscribeLogos } from "./logos";

// The tiles' hues in theme.css's order, which is the desktop's TAGS (sidebar/row.tsx) [D283].
const TILES = Object.keys(color).filter((name) => name.startsWith("tile") && name !== "tileInk").map((name) => color[name]!);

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

/**
 * A project's badge, the desktop's ProjectBadge: its logo (`useLogo`), else an emoji picked in its settings, else its
 * initials on its colour, picked or from its name; no project, the chat bubble its tab shows [D62 D214].
 */
export const ProjectBadge = memo(function ProjectBadge({ project }: { project: Pick<Project, "id" | "name" | "icon" | "colour"> & { mac?: string } | undefined }) {
  const logo = useLogo(project);
  if (!project) return <Chat className="size-icon-md" />;
  if (logo) return <LogoImage logo={logo} />;
  const at = project.icon?.indexOf(":") ?? -1;
  const [kind, value] = project.icon && at > 0 ? [project.icon.slice(0, at), project.icon.slice(at + 1)] : [];
  if (kind === "emoji") return <View style={[st.badge, { backgroundColor: color.fill }]}><Text style={{ ...text.base, lineHeight: spacing.iconMd }}>{value}</Text></View>;
  const hue = TILES[project.colour ?? hueOf(project.name, TILES.length)] ?? TILES[0];
  return (
    <View style={[st.badge, { backgroundColor: hue }]}>
      <Text style={{ ...text.badge, color: color.tileInk }}>{projectInitials(project.name)}</Text>
    </View>
  );
});

/**
 * A row's one trailing mark, matching the redesigned desktop `SidebarMark` 6-state taxonomy:
 * working (spinner), snoozed (clock), unread (blue dot), limited (grey ring), failed (red dot),
 * needs approval (amber ring), needs question/sign-in (amber dot), background/watches (grey dot).
 */
export function SidebarMark({ row, mark: explicitMark, label }: { row?: Pick<Row, "mark" | "state" | "reason" | "snoozed" | "background" | "watches">; mark?: Row["mark"]; label: string }) {
  const mark = explicitMark ?? row?.mark;
  if (mark === "working") {
    return (
      <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={st.slot}>
        <Spin><SidebarSpinner className="size-icon-sm text-foreground" /></Spin>
      </View>
    );
  }
  if (row?.snoozed && mark !== "needs" && mark !== "amber") {
    return (
      <View accessible accessibilityRole="image" accessibilityLabel={label || "Snoozed"} style={st.slot}>
        <Clock width={13} height={13} color={color.mutedForeground} />
      </View>
    );
  }
  if (mark === "needs") {
    const approval = row ? isApproval(row) : false;
    return (
      <View style={st.slot}>
        <View accessible accessibilityRole="image" accessibilityLabel={label} style={approval ? [st.ring, { borderColor: color.warning }] : [st.alertDot, { backgroundColor: color.warning }]} />
      </View>
    );
  }
  if (mark === "amber") {
    const limited = row?.state === "limited";
    return (
      <View style={st.slot}>
        <View accessible accessibilityRole="image" accessibilityLabel={label} style={limited ? [st.ring, { borderColor: color.mutedForeground }] : [st.alertDot, { backgroundColor: color.destructive }]} />
      </View>
    );
  }
  if (mark === "unread") {
    return (
      <View style={st.slot}>
        <View accessible accessibilityRole="image" accessibilityLabel={label} style={st.dot} />
      </View>
    );
  }
  if (mark === "background" || (row && hasBackground(row))) {
    return (
      <View style={st.slot}>
        <View accessible accessibilityRole="image" accessibilityLabel={label} style={[st.dot, { backgroundColor: color.mutedForeground }]} />
      </View>
    );
  }
  return null;
}

/** A project's row, the desktop's ProjectRow: its badge, its name, a dot while folded over a session that needs you, and its New session; held, the desktop's project menu. */
export const ProjectRow = memo(function ProjectRow({ project, computer, count, open, dot, onToggle, onNew, menu }: { project: Project; computer?: string; count?: number; open: boolean; dot: boolean; onToggle: () => void; onNew: () => void; menu?: Choice[] }) {
  const line = (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={computer ? `${project.name}, ${computer}` : project.name} accessibilityState={{ expanded: open }} onPress={onToggle} style={({ pressed }) => [st.row, st.indent, st.projectRow, pressed && st.pressed]}>
        {/* Desktop redesign Group header (groups.tsx): badge, bold name, subtle fold chevron, count, dot when folded over attention, + button. */}
        <Text style={[st.title, { fontWeight: fontWeight.semibold }]} numberOfLines={1}>{project.name}{computer ? <Text style={st.computer}>{` · ${computer}`}</Text> : null}</Text>
        {count ? <Fold open={open} /> : null}
        <View style={{ flex: 1 }} />
        {count ? <Text style={st.count}>{count}</Text> : null}
        {dot && <SidebarMark mark="unread" label={SIDEBAR_WORDS.attention} />}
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
    <Host matchContents={{ vertical: true }}>
      <ContextMenu modifiers={[disabled(!menu)]}>
        <ContextMenu.Items>{menuOf(menu ?? [])}</ContextMenu.Items>
        <ContextMenu.Trigger>
          <RNHostView matchContents={{ vertical: true }}>{line}</RNHostView>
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
export const SessionRow = memo(function SessionRow({ row, badged, project, computer, named, indent, snippet, mac, labels, extraMenu, onOpen, opens, picking, onSelect }: { row: Listed; badged?: boolean; project?: Project; computer?: string; named?: boolean; indent: number | boolean; snippet?: string; mac?: string; labels?: readonly string[]; extraMenu?: Choice[]; onOpen: (row: Listed) => void; opens: Opens; picking?: { on: boolean; toggle: () => void }; onSelect: () => void }) {
  // Selecting, a tap picks a live row; an archived one isn't picked.
  const pickable = picking && mac !== undefined && !closed(row);
  // A stale list's row still opens on the thread the phone kept, to write into it meanwhile [D98]; its actions wait [D99].
  const kept = mac !== undefined || hasCached(row.mac, `thread:${row.id}`);
  const onPress = picking ? (pickable ? picking.toggle : undefined) : kept ? () => (haptic.soft(), onOpen(row)) : undefined;
  // VoiceOver's Actions opens them from the bottom: iOS's context menu is the RN row's host's, out of VoiceOver's reach.
  const onActions = mac === undefined ? undefined : () => rowMenu(row, mac, opens);
  const title = row.title || SIDEBAR_WORDS.untitled;
  const staleWorking = mac === undefined && row.mark === "working";
  const mark = staleWorking ? null : row.mark;
  const words = staleWorking ? undefined : statusWords(row);
  const line = (
    <Pressable accessibilityRole={picking ? "checkbox" : "button"} accessibilityState={picking ? { checked: picking.on, disabled: !pickable } : undefined} accessibilityLabel={[title, named && computer, row.pinned && !closed(row) && SIDEBAR_WORDS.pinned, words].filter(Boolean).join(", ")} accessibilityHint={picking ? undefined : onActions && "Hold for its actions"} accessibilityActions={!picking && onActions ? [{ name: "longpress", label: "Actions" }] : undefined} onAccessibilityAction={picking ? undefined : onActions} onPress={onPress} style={({ pressed }) => [st.row, typeof indent === "number" ? (indent > 0 && { paddingLeft: space(2) + indent * space(6) }) : (indent && st.indent), pressed && st.pressed, picking && !pickable && { opacity: 0.4 }]}>
      {/* Unpicked, CheckCircle's ring alone: the desktop has no icon for it. */}
      {picking ? picking.on ? <CheckCircle width={22} height={22} color={color.link} /> : <View style={{ width: 18, height: 18, margin: 2, borderRadius: 9, borderWidth: 2, borderColor: color.faintForeground }} /> : null}
      {badged && <ProjectBadge project={project} />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[st.chatTitle, row.archived ? { color: color.markerForeground } : null]} numberOfLines={1}>{title}{named && computer ? <Text style={st.computer}>{` · ${computer}`}</Text> : null}</Text>
        {/* Only a search's hit has a line under it; what it's doing is its mark and its held card's, as the desktop's [D51]. */}
        {snippet ? <Text style={st.snippet} numberOfLines={1}>{snippet}</Text> : null}
      </View>
      {/* Pinned shows wherever the row is: Pinned, Needs you, Working, a search. */}
      {row.pinned && !closed(row) ? <Pin width={13} height={13} color={color.faintForeground} /> : null}
      <View style={!closed(row) && { marginRight: space(0.5) }}>
        <SidebarMark row={row} mark={mark} label={words ?? ""} />
      </View>
    </Pressable>
  );
  const items = mac === undefined || picking ? [] : menuOf([{ label: "Select", icon: "checkmark.circle", run: onSelect }, ...(extraMenu ?? []), ...rowChoices(row, mac, opens, labels).map((each, at) => (at === 0 ? { ...each, cut: true } : each))]);
  const left = leftWords(row);
  // Held, iOS's own context menu lifts a card of the row (the desktop's hover card) over its actions.
  return (
    <Swipe onArchive={mac === undefined || picking || closed(row) ? undefined : () => void archiveRows([row], mac)}>
      <Host matchContents={{ vertical: true }}>
        <ContextMenu modifiers={[disabled(mac === undefined || Boolean(picking))]}>
          <ContextMenu.Items>{left ? <UISection title={left}>{items}</UISection> : items}</ContextMenu.Items>
          <ContextMenu.Trigger>
            <RNHostView matchContents={{ vertical: true }}>{line}</RNHostView>
          </ContextMenu.Trigger>
          <ContextMenu.Preview>
            <RNHostView matchContents>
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
            </RNHostView>
          </ContextMenu.Preview>
        </ContextMenu>
      </Host>
    </Swipe>
  );
});

/** How far a row opens to show its Archive. */
const ACTION = 88;

/**
 * iOS's swipe on a row, as Mail's: drawn left, Archive shows under it; past half the screen it archives, past half
 * the button it stays open for a tap [phone-polish D31]. With no `onArchive` (an archived row), no swipe.
 */
function Swipe({ onArchive, children }: { onArchive?: () => void; children: ReactNode }) {
  const winWidth = useWindowDimensions().width;
  const [width, setWidth] = useState(() => Math.max(1, winWidth - 2 * space(2)));
  const x = useRef(new Animated.Value(0)).current;
  const open = useRef(false);
  const past = useRef(false);
  // The responder is made once: it reads these as they are now.
  const latest = useRef({ onArchive, width });
  latest.current = { onArchive, width };
  const to = (value: number) => Animated.spring(x, { toValue: value, useNativeDriver: true, bounciness: 0, speed: 20 }).start();
  const at = (dx: number) => Math.min(0, dx - (open.current ? ACTION : 0));
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        Boolean(latest.current.onArchive) &&
        (open.current ? Math.abs(g.dx) > 12 : g.dx < -12) &&
        Math.abs(g.dx) > Math.abs(g.dy) * 2,
      onPanResponderMove: (_, g) => {
        x.setValue(at(g.dx));
        // A tick as the row crosses the point past which letting go archives, either way.
        const beyond = at(g.dx) <= -latest.current.width / 2;
        if (beyond === past.current) return;
        past.current = beyond;
        haptic.select();
      },
      onPanResponderRelease: (_, g) => {
        past.current = false;
        const end = at(g.dx);
        const half = -latest.current.width / 2;
        open.current = end > half && end < -ACTION / 2;
        to(open.current ? -ACTION : 0);
        if (end <= half) latest.current.onArchive?.();
      },
      onPanResponderTerminate: () => ((open.current = past.current = false), to(0)),
    }),
  ).current;
  useEffect(() => {
    if (onArchive) return;
    open.current = false;
    x.setValue(0);
  }, [Boolean(onArchive)]);
  const underX = useMemo(() => x.interpolate({ inputRange: [-width, 0], outputRange: [0, width] }), [x, width]);
  return (
    // Clipped: at rest Archive sits just past the row's end, in the list's margin.
    <View style={{ overflow: "hidden" }} onLayout={(e) => { const w = e.nativeEvent.layout.width; if (w > 0 && Math.abs(w - width) > 1) setWidth(w); }}>
      {/* Archive follows the row's end in from the right: the rows are see-through. */}
      <Animated.View style={[st.swipeUnder, { transform: [{ translateX: underX }] }]}>
        {onArchive ? <Pressable accessibilityRole="button" accessibilityLabel="Archive" onPress={() => ((open.current = false), to(0), onArchive())} style={st.swipeAction}>
          <Archive width={20} height={20} color={color.foreground} />
          <Text style={st.swipeText}>Archive</Text>
        </Pressable> : null}
      </Animated.View>
      <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: x }] }}>{children}</Animated.View>
    </View>
  );
}

/** A folder row inside a Space or Project (matching desktop `sidebar/folders.tsx`), with native iOS context menu. */
export const FolderRow = memo(function FolderRow({ name, open, count, indent = 0, pinned, onToggle, menu }: { name: string; open: boolean; count: number; indent?: number; pinned?: boolean; onToggle: () => void; menu?: Choice[] }) {
  const line = (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onToggle())} style={({ pressed }) => [st.row, indent > 0 && { paddingLeft: space(2) + indent * space(6) }, pressed && st.pressed]}>
      <Folder width={17} height={17} color={color.mutedForeground} />
      <Text style={[st.title, { fontWeight: fontWeight.medium }]} numberOfLines={1}>{name}</Text>
      <Fold open={open} />
      <View style={{ flex: 1 }} />
      {pinned ? <Pin width={13} height={13} color={color.faintForeground} /> : null}
      {count > 0 ? <Text style={st.count}>{count}</Text> : null}
    </Pressable>
  );
  if (!menu?.length) return line;
  return (
    <Host matchContents={{ vertical: true }}>
      <ContextMenu>
        <ContextMenu.Items>{menuOf(menu)}</ContextMenu.Items>
        <ContextMenu.Trigger>
          <RNHostView matchContents={{ vertical: true }}>{line}</RNHostView>
        </ContextMenu.Trigger>
      </ContextMenu>
    </Host>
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
export const ChatsGroupRow = memo(function ChatsGroupRow({ open, count, onToggle, onNew }: { open: boolean; count: number; onToggle: () => void; onNew: () => void }) {
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), onToggle())} style={({ pressed }) => [st.row, st.projectRow, pressed && st.pressed]}>
        <Chat width={17} height={17} color={color.mutedForeground} />
        <Text style={[st.title, { fontWeight: fontWeight.semibold }]} numberOfLines={1}>Chats</Text>
        <Fold open={open} />
        <View style={{ flex: 1 }} />
        {count > 0 ? <Text style={st.count}>{count}</Text> : null}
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
  <View style={st.headRow}>
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: open }} disabled={noFold} onPress={onToggle} style={st.head}>
      <Text style={st.sectionTitle} numberOfLines={1}>{title}</Text>
      {!noFold && <Fold open={open} />}
    </Pressable>
    {trailing ?? null}
  </View>
);

/** Compact "N more" expander row inside a collapsed/capped group. */
export const MoreRow = ({ count, onPress }: { count: number; onPress: () => void }) => (
  <Pressable accessibilityRole="button" onPress={() => (haptic.soft(), onPress())} style={({ pressed }) => [st.moreRow, pressed && st.pressed]}>
    <Text style={st.moreText}>{count} more</Text>
  </Pressable>
);

/** A fold's chevron: right while folded, down while open. */
export const Fold = ({ open }: { open: boolean }) => (open ? <ChevronDown width={13} height={13} color={color.faintForeground} /> : <ChevronRight width={13} height={13} color={color.faintForeground} />);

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
  // What a row swiped left shows under it: Archive, in Mail's indigo.
  swipeUnder: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, borderRadius: 14, backgroundColor: color.groupIndigo, alignItems: "flex-start", justifyContent: "center" },
  swipeAction: { width: ACTION, alignItems: "center", justifyContent: "center", gap: 2, alignSelf: "stretch" },
  swipeText: { fontSize: 13, fontWeight: "600", color: color.foreground },
  // NavSection's title row, a section's gap (gap-4) over it.
  headRow: { flexDirection: "row", alignItems: "center", gap: space(2), marginTop: space(4), marginBottom: space(1), paddingRight: space(1.5) },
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
  alertDot: { width: space(2), height: space(2), borderRadius: radius.capsule },
  ring: { width: space(2), height: space(2), borderRadius: radius.capsule, borderWidth: 2 },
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
