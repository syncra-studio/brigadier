// The sessions list's rows (Sessions.tsx): a project's, a session's, iOS's swipe on one, and the styles both share.
import { memo, type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Animated, Image, PanResponder, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { haptic } from "../haptics";
import { SvgCss } from "react-native-svg/css";
import { ContextMenu, Host, menuOf, RNHostView, Section as UISection, disabled } from "../menu";
import { hueOf, type Project, projectInitials, type Row, statusWords } from "../../../app/shared/rows";
import { closed } from "../../../app/shared/session/actions";
import { newSessionIn, sentAt, SIDEBAR_WORDS } from "../../../app/shared/words";
import { Archive, Chat, CheckCircle, ChevronDown, ChevronRight, ComposeEditSquare, SidebarSpinner } from "../../../app/ui/src/icons";
import { forMac } from "../compose/state";
import { Spin } from "../compose/motion";
import { macNow } from "../link";
import { computers, type Listed } from "../mac/mac";
import { cached, hasCached, keep } from "../cache";
import { color, fontWeight, radius, space, spacing, text, touch } from "../theme";
import { archiveRows, type Choice, leftWords, type Opens, rowChoices, rowMenu } from "./actions";

// The tiles' hues in theme.css's order, which is the desktop's TAGS (sidebar/row.tsx) [D283].
const TILES = Object.keys(color).filter((name) => name.startsWith("tile") && name !== "tileInk").map((name) => color[name]!);

type Logo = { kind: string; data: string } | null;
// Per computer, project and pick: keep the logo on device too, and retry a failed read when its live list returns.
const logos = new Map<string, Promise<Logo>>();
const MIME: Record<string, string> = { jpg: "jpeg", ico: "x-icon" };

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

/** A project's logo, as the desktop's `/project-icon/` gives it: a picked image, else one its folder has [D27]. */
function useLogo(project: Pick<Project, "id" | "icon"> & { mac?: string } | undefined) {
  // A project of All's carries its computer; else it is the one in front's.
  const mac = project?.mac ?? macNow();
  const look = project && (!project.icon || project.icon.startsWith("image:")) ? `${mac}\n${project.id}\n${project.icon ?? ""}` : null;
  const key = `logo:${project?.id}`;
  const saved = look ? cached<{ pick: string; logo: Logo }>(mac, key) : null;
  const held = saved?.pick === (project?.icon ?? "") ? saved.logo : null;
  const ready = useSyncExternalStore(computers.subscribe, () => !!computers.get()[mac]?.ready);
  const [logo, setLogo] = useState<{ look: string; logo: Logo }>();
  useEffect(() => {
    if (!look || !ready) return;
    let live = true;
    const forget = () => (logos.delete(look), held);
    if (!logos.has(look)) logos.set(look, forMac(mac).run(["projects", "icon", project!.id]).then((reply) => {
      if (!reply.ok) return forget();
      const logo: Logo = reply.icon ?? null;
      keep(mac, key, { pick: project!.icon ?? "", logo });
      return logo;
    }, forget));
    void logos.get(look)!.then((logo) => live && setLogo({ look, logo }));
    return () => void (live = false);
  }, [look, ready]);
  return logo?.look === look ? logo.logo : held;
}

/**
 * A project's badge, the desktop's ProjectBadge: its logo (`useLogo`), else an emoji picked in its settings, else its
 * initials on its tile's hue, picked or from its name; no project, the chat bubble its tab shows [D62 D214].
 */
export const ProjectBadge = memo(function ProjectBadge({ project }: { project: Pick<Project, "id" | "name" | "icon"> & { mac?: string } | undefined }) {
  const logo = useLogo(project);
  const svg = useMemo(() => {
    if (logo?.kind !== "svg") return null;
    try {
      return asImage(atob(logo.data));
    } catch {
      return null;
    }
  }, [logo?.kind, logo?.data]);
  if (!project) return <Chat className="size-icon-md" />;
  if (svg) return <View style={st.badge}><SvgCss {...svg} width={spacing.iconMd} height={spacing.iconMd} /></View>;
  if (logo && logo.kind !== "svg") return <Image accessibilityIgnoresInvertColors source={{ uri: `data:image/${MIME[logo.kind] ?? logo.kind};base64,${logo.data}` }} style={st.badge} resizeMode="cover" />;
  const at = project.icon?.indexOf(":") ?? -1;
  const [kind, value] = project.icon && at > 0 ? [project.icon.slice(0, at), project.icon.slice(at + 1)] : [];
  if (kind === "emoji") return <View style={[st.badge, { backgroundColor: color.fill }]}><Text style={{ ...text.base, lineHeight: spacing.iconMd }}>{value}</Text></View>;
  const hue = TILES[kind === "tag" ? Number(value) : hueOf(project.name, TILES.length)] ?? TILES[0];
  return (
    <View style={[st.badge, { backgroundColor: hue }]}>
      <Text style={{ ...text.badge, color: color.tileInk }}>{projectInitials(project.name)}</Text>
    </View>
  );
});

/** A row's one trailing mark, the desktop's SidebarMark: a spinner while it runs, a small blue dot when it has news or needs you, a grey dot for background work. */
function SidebarMark({ mark, label }: { mark: Row["mark"]; label: string }) {
  if (mark === "working")
    return (
      <View accessible accessibilityRole="progressbar" accessibilityLabel={label} style={st.slot}>
        <Spin><SidebarSpinner className="size-icon-sm text-foreground" /></Spin>
      </View>
    );
  if (mark === "needs" || mark === "amber" || mark === "unread")
    return (
      <View style={st.slot}>
        <View accessible accessibilityRole="image" accessibilityLabel={label} style={st.dot} />
      </View>
    );
  if (mark === "background")
    return (
      <View style={st.slot}>
        <View accessible accessibilityRole="image" accessibilityLabel={label} style={[st.dot, { backgroundColor: color.mutedForeground }]} />
      </View>
    );
  return null;
}

/** A project's row, the desktop's ProjectRow: its badge, its name, a dot while folded over a session that needs you, and its New session; held, the desktop's project menu. */
export function ProjectRow({ project, computer, open, dot, onToggle, onNew, menu }: { project: Project; computer?: string; open: boolean; dot: boolean; onToggle: () => void; onNew: () => void; menu?: Choice[] }) {
  const line = (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={computer ? `${project.name}, ${computer}` : project.name} accessibilityState={{ expanded: open }} onPress={onToggle} style={({ pressed }) => [st.row, st.indent, st.projectRow, pressed && st.pressed]}>
        {/* The desktop's project row: its badge, its name, no chevron; a tap folds it [D51]. */}
        <Text style={st.title} numberOfLines={1}>{project.name}{computer ? <Text style={st.computer}>{` · ${computer}`}</Text> : null}</Text>
        <View style={{ flex: 1 }} />
        {dot && <SidebarMark mark="unread" label={SIDEBAR_WORDS.attention} />}
      </Pressable>
      {/* On the desktop it shows on hover; a phone has none, so it stays: beside the fold, so VoiceOver reaches it. */}
      <View style={st.projectAction}>
        <Pressable accessibilityRole="button" accessibilityLabel={newSessionIn(project.name)} onPress={() => (haptic.light(), onNew())} hitSlop={(touch - space(5)) / 2} style={({ pressed }) => [st.action, pressed && st.pressed]}>
          <ComposeEditSquare width={18} height={18} color={color.mutedForeground} />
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
}

/**
 * A session on one line, the desktop's SessionRowItem: with `badged` (the dock's) its project's badge first; its title and
 * its mark; under its project, at the name's x. A search's hit has its message under the title. `mac`, the Mac its list
 * came from; none, a stale list's, its actions wait. `named`: its computer after the title, out of its project's place.
 */
export function SessionRow({ row, badged, project, computer, named, indent, snippet, mac, onOpen, opens, picking, onSelect }: { row: Listed; badged?: boolean; project?: Project; computer?: string; named?: boolean; indent: boolean; snippet?: string; mac?: string; onOpen: (row: Listed) => void; opens: Opens; picking?: { on: boolean; toggle: () => void }; onSelect: () => void }) {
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
    <Pressable accessibilityRole={picking ? "checkbox" : "button"} accessibilityState={picking ? { checked: picking.on, disabled: !pickable } : undefined} accessibilityLabel={[title, named && computer, words].filter(Boolean).join(", ")} accessibilityHint={picking ? undefined : onActions && "Hold for its actions"} accessibilityActions={!picking && onActions ? [{ name: "longpress", label: "Actions" }] : undefined} onAccessibilityAction={picking ? undefined : onActions} onPress={onPress} style={({ pressed }) => [st.row, indent && st.indent, pressed && st.pressed, picking && !pickable && { opacity: 0.4 }]}>
      {/* Unpicked, CheckCircle's ring alone: the desktop has no icon for it. */}
      {picking ? picking.on ? <CheckCircle width={22} height={22} color={color.link} /> : <View style={{ width: 18, height: 18, margin: 2, borderRadius: 9, borderWidth: 2, borderColor: color.faintForeground }} /> : null}
      {badged && <ProjectBadge project={project} />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[st.chatTitle, row.archived ? { color: color.markerForeground } : null]} numberOfLines={1}>{title}{named && computer ? <Text style={st.computer}>{` · ${computer}`}</Text> : null}</Text>
        {/* Only a search's hit has a line under it; what it's doing is its mark and its held card's, as the desktop's [D51]. */}
        {snippet ? <Text style={st.snippet} numberOfLines={1}>{snippet}</Text> : null}
      </View>
      <View style={!closed(row) && { marginRight: space(0.5) }}>
        <SidebarMark mark={mark} label={words ?? ""} />
      </View>
    </Pressable>
  );
  const items = mac === undefined || picking ? [] : menuOf([{ label: "Select", icon: "checkmark.circle", run: onSelect }, ...rowChoices(row, mac, opens).map((each, at) => (at === 0 ? { ...each, cut: true } : each))]);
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
}

/** How far a row opens to show its Archive. */
const ACTION = 88;

/**
 * iOS's swipe on a row, as Mail's: drawn left, Archive shows under it; past half the screen it archives, past half
 * the button it stays open for a tap [phone-polish D31]. With no `onArchive` (an archived row), no swipe.
 */
function Swipe({ onArchive, children }: { onArchive?: () => void; children: ReactNode }) {
  const [width, setWidth] = useState(useWindowDimensions().width);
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
  return (
    // Clipped: at rest Archive sits just past the row's end, in the list's margin.
    <View style={{ overflow: "hidden" }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {/* Archive follows the row's end in from the right: the rows are see-through. */}
      <Animated.View style={[st.swipeUnder, { transform: [{ translateX: x.interpolate({ inputRange: [-width, 0], outputRange: [0, width] }) }] }]}>
        {onArchive ? <Pressable accessibilityRole="button" accessibilityLabel="Archive" onPress={() => ((open.current = false), to(0), onArchive())} style={st.swipeAction}>
          <Archive width={20} height={20} color={color.foreground} />
          <Text style={st.swipeText}>Archive</Text>
        </Pressable> : null}
      </Animated.View>
      <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: x }] }}>{children}</Animated.View>
    </View>
  );
}

/** A fold's chevron: right while folded, down while open. */
export const Fold = ({ open }: { open: boolean }) => (open ? <ChevronDown width={13} height={13} color={color.faintForeground} /> : <ChevronRight width={13} height={13} color={color.faintForeground} />);

export const st = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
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
