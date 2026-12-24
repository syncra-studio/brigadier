import { createDrawerNavigator } from "@react-navigation/drawer";
import { createNavigationContainerRef, DarkTheme, DrawerActions, NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator, type NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { statusWords } from "../../../app/shared/rows";
import { CHAT_TAB_WORDS } from "../../../app/shared/words";
import { Archive, ChevronDown } from "../../../app/ui/src/icons";
import { activeSpace, allSpacesMacs, INBOX_SPACE, useAllSpaces, useInboxLook } from "../lists/ground";
import { ActionToasts, SpaceMark } from "../lists/SpaceMark";
import { spaceSheetAsk } from "../lists/spaces";
import { Sessions } from "../lists/Sessions";
import { ProjectBadge, SidebarMark } from "../lists/rows";
import { useNames } from "../macs/Macs";
import type { Mac } from "../../modules/link";
import { Feedback, recordFeedbackScreen } from "../feedback/Feedback";
import { Drawer, drawerWidth, type Paired, Pushed } from "./Drawer";
import { sheet } from "../sheets/open";
import { useDown } from "../compose/Live";
import { Start } from "../start/Start";
import { color, space, touch } from "../theme";
import { Thread } from "../thread/Thread";
import { type At as SettingsAt, Settings } from "../settings/Settings";
import { Glass, glass } from "../Glass";
import { haptic } from "../haptics";
import { barIcon } from "../desk";
import { focus, macNow } from "../link";
import { closeThread, computers, openThread, showing, thread, threadMacNow } from "./mac";
import { hasCached } from "../cache";
import { onSessionOpen, type PushTarget } from "../push";
import { PrInbox } from "../prs/Inbox";
import { PrNavigation } from "../prs/Navigation";
import { goPrChat } from "../prs/open";
import { ScheduledNavigation } from "../scheduled/Navigation";
import { Scheduled } from "../scheduled/Page";

export type Screens = { main: undefined; page: undefined; sessions: undefined; thread: { id: string; title: string; mac?: string }; start: { project?: string; folder?: string; name: string }; settings: { at?: SettingsAt; inner?: boolean; mac?: string }; prs: undefined; scheduled: { id?: string; mac?: string } | undefined };
// The pages above the drawer [D136 D146]: `main` is React Navigation's drawer, its page the list (`Home`, a native stack
// of one, so the list keeps iOS's own bar and it moves with the page). Every other page pushes over both, so one opened
// from the open drawer slides in over it and back (button or edge swipe) shows it again, open, in one step.
const Stack = createNativeStackNavigator<Screens>();
const Side = createDrawerNavigator<Screens>();
const Home = createNativeStackNavigator<Screens>();
const navRef = createNavigationContainerRef<Screens>();

const screenNames: Record<keyof Screens, string> = { sessions: "Chats", thread: "Chat", start: "New chat", settings: "Settings", prs: "Pull requests", scheduled: "Scheduled", main: "Home", page: "Home" };

const theme = { ...DarkTheme, colors: { ...DarkTheme.colors, background: color.background, card: color.background, text: color.foreground, border: color.border, primary: color.primary } };

/** A signed-in Mac: its sessions, a session's thread and a new chat. */
/** `open`: a screen to start on (simulator screenshots only). */
export function MacScreens({ name, paired, onConnect, onForget, onAdd, open }: { name: string; paired: Paired; onConnect: (mac: Mac) => void; onForget: (mac: Mac) => void; onAdd: () => void; open?: "thread" | "start" }) {
  const recordScreen = () => {
    const route = navRef.getCurrentRoute();
    if (route) recordFeedbackScreen(screenNames[route.name]);
  };
  const { width } = useWindowDimensions();
  // What the list shows, its large heading: one computer's name, or All computers once there are several [phone-polish D30, D31, D55].
  const pc = useSyncExternalStore(showing.subscribe, showing.get);
  const names = useNames(paired.macs);
  const named = pc !== "all" ? (names[pc] ?? name) : paired.macs.length > 1 ? `All computers` : (names[paired.macs[0]?.pk ?? ""] ?? name);
  const pendingTarget = useRef<PushTarget | null>(null);
  const openTarget = useCallback((target: PushTarget) => {
    const all = computers.get();
    const matchedMac = target.mac ? paired.macs.find((m) => m.pk === target.mac || m.id === target.mac)?.pk : undefined;
    const owner = matchedMac
      ?? Object.entries(all).find(([, l]) => l.rows.some((r) => r.id === target.session))?.[0]
      ?? paired.macs.find((m) => hasCached(m.pk, `thread:${target.session}`))?.pk
      ?? (macNow() || paired.macs[0]?.pk);
    if (!owner) return;
    const row = all[owner]?.rows.find((r) => r.id === target.session);
    sheet.set(null);
    openThread(target.session, owner);
    navRef.navigate("thread", { id: target.session, title: target.title ?? row?.title ?? "", mac: owner });
  }, [paired.macs]);
  const openTargetRef = useRef(openTarget);
  openTargetRef.current = openTarget;
  useEffect(() => onSessionOpen((target) => {
    if (navRef.isReady()) openTargetRef.current(target);
    else pendingTarget.current = target;
  }), []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    <NavigationContainer
      ref={navRef}
      theme={theme}
      onStateChange={recordScreen}
      onReady={() => {
        recordScreen();
        const target = pendingTarget.current;
        pendingTarget.current = null;
        if (target) openTargetRef.current(target);
      }}
    >
      <PrNavigation />
      <ScheduledNavigation />
      <Stack.Navigator initialRouteName={open ?? "main"} screenOptions={{ headerShadowVisible: false, headerBackButtonDisplayMode: "minimal", orientation: "portrait_up" }}>
        <Stack.Screen name="main" options={{ headerShown: false }}>
          {() => (
    // Slides in beside the page, pushing it right, undimmed, as the hand-made one did [D30 D60].
    <Side.Navigator
      drawerContent={(props) => <Drawer {...props} paired={paired} onConnect={onConnect} onForget={onForget} onAdd={onAdd} />}
      screenOptions={{ headerShown: false, drawerType: "slide", overlayColor: "transparent", drawerStyle: { width: drawerWidth(width), backgroundColor: color.ground }, sceneStyle: { backgroundColor: color.ground } }}
    >
      <Side.Screen name="page">
        {() => (
    <Pushed>
      <Home.Navigator screenOptions={{ headerShadowVisible: false, headerBackButtonDisplayMode: "minimal", contentStyle: { backgroundColor: color.ground } }}>
        <Home.Screen
          name="sessions"
          options={({ navigation }) => ({
            title: named,
            // Which computers the list shows, centred; the bar glass on iOS 26 (transparent, the list scrolling under it).
            headerTitle: () => <ListTitle named={named} />,
            headerTransparent: true,
            scrollEdgeEffects: { top: "hidden", bottom: "hidden" },
            // The desktop's Sidebar button opens and shuts the drawer (which computers the list shows, and each one's
            // connection) [D134]; the list sets the bar's right (View and Settings).
            unstable_headerLeftItems: () => [{ type: "button", label: "Your computers", icon: barIcon("Sidebar"), onPress: () => (haptic.soft(), navigation.dispatch(DrawerActions.toggleDrawer())) }],
          })}
        >
          {({ navigation }) => (
            <Sessions
              paired={paired}
              onConnect={onConnect}
              onOpen={(row) => {
                openThread(row.id, row.mac);
                navigation.navigate("thread", { id: row.id, title: row.title, mac: row.mac });
              }}
              onFork={(row) => {
                openThread(row.id, row.mac);
                navigation.navigate("thread", { id: row.id, title: row.title, mac: row.mac });
                sheet.set({ id: row.id, kind: "fork" });
              }}
              onNew={(project) => {
                focus(project.mac);
                navigation.navigate("start", { project: project.id, name: project.name });
              }}
              onChat={() => navigation.navigate("start", { name: "" })}
            />
          )}
        </Home.Screen>
      </Home.Navigator>
    </Pushed>
        )}
      </Side.Screen>
    </Side.Navigator>
          )}
        </Stack.Screen>
        <Stack.Screen name="thread" initialParams={open === "thread" ? { id: "s1", title: "Fix the failing login test" } : undefined} options={({ route, navigation }) => ({
            // Slide the chat without the Liquid Glass navigation transition that blurs its messages.
            animation: glass ? "simple_push" : "default",
            // Edgeless, as Settings: the rows scroll on under the floating pills and off the top, no band [D52 D66 D77 D91].
            headerTransparent: true,
            scrollEdgeEffects: { top: "hidden", bottom: "hidden" },
            title: route.params?.title ?? "",
            headerTitle: () => (route.params?.id ? <ChatTitle paired={paired} onConnect={onConnect} id={route.params.id} mac={route.params.mac} title={route.params.title} setOptions={navigation.setOptions} /> : null) })} listeners={{ beforeRemove: closeThread }}>
          {(props) => <Thread {...{ ...props, paired, onConnect }} />}
        </Stack.Screen>
        <Stack.Screen name="start" options={{ title: "New chat", headerTitle: () => <StartTitle paired={paired} onConnect={onConnect} />, headerTransparent: true, scrollEdgeEffects: { top: "hidden", bottom: "hidden" } }} initialParams={open === "start" ? { project: "p1", name: "brigadier" } : undefined}>
          {({ navigation, route }) => (
            <Start
              // Another project is another draft: the page is made again for it.
              key={route.params.project ?? route.params.folder ?? ""}
              project={route.params.project}
              folder={route.params.folder}
              name={route.params.name}
              onProject={(picked) => navigation.setParams({ project: picked?.id, folder: undefined, name: picked?.name ?? "" })}
              onStarted={(id, title) => {
                const owner = macNow();
                openThread(id, owner);
                navigation.replace("thread", { id, title, mac: owner });
              }}
            />
          )}
        </Stack.Screen>
        {/* Edgeless: no band in the bar, the page's name its title beside the floating back [D52 D62]; its edge effects go
            with the title (settings/Settings.tsx), once the page's rows are there to take them [D87]. */}
        <Stack.Screen name="settings" options={{ title: "Settings", headerTransparent: true, scrollEdgeEffects: { top: "hidden", bottom: "hidden" }, contentStyle: { backgroundColor: color.ground } }}>
          {({ navigation, route }) => <Settings paired={paired} onConnect={onConnect} computers={names} at={route.params?.at} mac={route.params?.mac} inner={route.params?.inner} go={(at) => navigation.push("settings", { at, inner: true })} />}
        </Stack.Screen>
        <Stack.Screen name="prs" options={{ title: "Pull requests", headerTransparent: true, scrollEdgeEffects: { top: "hidden", bottom: "hidden" } }}>
          {() => <PrInbox onChat={goPrChat} />}
        </Stack.Screen>
        <Stack.Screen name="scheduled" options={({ route }) => ({ title: route.params?.id ? "" : "Scheduled", headerTransparent: true, scrollEdgeEffects: { top: "hidden", bottom: "hidden" } })}>
          {({ navigation, route }) => <Scheduled id={route.params?.id} mac={route.params?.mac} onOpen={(id, mac) => navigation.push("scheduled", { id, mac })} onChat={goPrChat} onBack={navigation.goBack} />}
        </Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>
    <ActionToasts />
    <Feedback />
    </GestureHandlerRootView>
  );
}

/**
 * The list's title in a glass capsule as tall as the bar's buttons [phone-polish D44, D62]: what it shows, All computers or
 * the one picked, cut short to keep clear of the bar's buttons.
 */
// The bar's words grow only a little with Larger Text, as iOS's own bars, so the capsule stays a finger tall [D133].
const BAR_SCALE = 1.2;

function ListTitle({ named }: { named: string }) {
  const { width } = useWindowDimensions();
  const spaceKey = useSyncExternalStore(activeSpace.subscribe, activeSpace.get);
  const picked = useSyncExternalStore(computers.subscribe, () => {
    if (spaceKey === INBOX_SPACE) return null;
    const at = spaceKey.indexOf(":");
    if (at <= 0) return null;
    const [mk, sid] = [spaceKey.slice(0, at), spaceKey.slice(at + 1)];
    const list = computers.get()[mk]?.spaces ?? [];
    return list.find((s) => s.id === sid) ?? null;
  });
  const computerCount = useSyncExternalStore(computers.subscribe, () => Object.keys(computers.get()).length);
  const all = useAllSpaces();
  const canChangeAll = useSyncExternalStore(computers.subscribe, () => allSpacesMacs().length > 0);
  const resolved = spaceKey === INBOX_SPACE
    ? (canChangeAll ? all : null)
    : (() => {
        const at = spaceKey.indexOf(":");
        if (at <= 0) return null;
        const [mk, sid] = [spaceKey.slice(0, at), spaceKey.slice(at + 1)];
        const base = picked ?? (sid === "main" ? { id: "main", name: "Default", colour: 4, intensity: 100 } : null);
        return base ? { ...base, mac: mk } : null;
      })();
  const inbox = useInboxLook();
  const label = (resolved ?? inbox).name;
  const showComputer = computerCount > 1 && named && named !== label;
  // Keep a single stable <Pressable><Glass> tree so switching Inbox <-> Space never unmounts or rebuilds iOS Liquid Glass.
  return (
    <Pressable
      accessibilityRole={resolved ? "button" : "header"}
      accessibilityLabel={resolved ? `${resolved.name} space options` : label}
      disabled={!resolved}
      onPress={() => resolved && (haptic.soft(), spaceSheetAsk.set({ mode: "menu", space: resolved }))}
      style={({ pressed }) => pressed && resolved && { opacity: 0.8 }}
    >
      <Glass interactive style={{ maxWidth: Math.max(0, width - 2 * (touch + space(8))), borderRadius: 999, paddingHorizontal: 14, height: touch, flexDirection: "row", alignItems: "center", gap: space(2) }}>
        <SpaceMark space={resolved ?? inbox} size={18} filled bare={15} />
        <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: "600", color: color.chatTitle, flexShrink: 1 }} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={BAR_SCALE}>
          {showComputer ? `${label} · ${named}` : label}
        </Text>
        {resolved ? <ChevronDown width={12} height={12} color={color.mutedForeground} /> : null}
      </Glass>
    </Pressable>
  );
}

type Connection = { paired: Paired; onConnect: (mac: Mac) => void };

function StartTitle({ paired, onConnect }: Connection) {
  return useDown("start", macNow(), paired, onConnect) ?? <Text style={{ color: color.chatTitle, fontSize: 17, fontWeight: "600" }}>New chat</Text>;
}

/**
 * The thread's header as the desktop's lone chat tab draws it (shell/chat-tab.tsx, plain): its project's badge, a chat's
 * bubble, the amber ring when it failed or Archive's box; its title, white; then its "…" just after it, the spinner in
 * its square while it works [D196 D200 D287]. iOS centres it, with the back button at the start.
 */
function ChatTitle({ id, mac, title, setOptions, paired, onConnect }: Connection & { id: string; mac?: string; title: string; setOptions: (options: NativeStackNavigationOptions) => void }) {
  const pk = mac ?? macNow();
  const row = useSyncExternalStore(computers.subscribe, () => computers.get()[pk]?.rows.find((each) => each.id === id));
  const projectId = row?.project;
  const project = useSyncExternalStore(computers.subscribe, () => (projectId ? computers.get()[pk]?.projects.find((each) => each.id === projectId) : undefined));
  useThreadMenu(id, pk, setOptions);
  const down = useDown(id, pk, paired, onConnect);
  const { width } = useWindowDimensions();
  const archived = Boolean(row?.archived);
  // Keep the optimistic title while Rust is still creating/auto-titling the session so the header never flickers to "Chat".
  const named = row?.title || title || (row?.state === "starting" ? "" : CHAT_TAB_WORDS.untitled);
  const words = row ? statusWords(row) : null;
  const working = row?.mark === "working" && !archived;
  const icon = archived ? <Archive className="size-icon-md" /> : <ProjectBadge project={project} />;
  return (
    // A glass capsule between the bar's round buttons: its project's badge (or Archive), title, and trailing status mark (matching desktop chat-tab.tsx).
    <Glass style={{ maxWidth: Math.max(0, width - 2 * (touch + space(8))), borderRadius: 999, paddingHorizontal: 14, height: touch, flexDirection: "row", gap: space(2), alignItems: "center" }}>
      {down ?? <>
      {icon}
      <Text accessibilityRole="header" accessibilityLabel={archived ? `${named} (Archived)` : [named, working ? "Working…" : words].filter(Boolean).join(" · ")} style={{ fontSize: 15, fontWeight: "600", color: color.chatTitle, flexShrink: 1 }} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={BAR_SCALE}>
        {named}
      </Text>
      {!archived && row ? <SidebarMark row={row} label={words ?? ""} /> : null}
      </>}
    </Glass>
  );
}

/**
 * The thread's workspace button: Stack opens the Tabs sheet (tabs, quick tools, session sheets, Find in chat, Send feedback and
 * lost-rewind retries), keeping the open-tab count on its accessibility label.
 */
function useThreadMenu(id: string, mac: string, setOptions: (options: NativeStackNavigationOptions) => void) {
  const open = useSyncExternalStore(thread.subscribe, () => {
    const open = thread.get();
    return open?.id === id && (!mac || threadMacNow() === mac) ? (open.session?.tabs?.open.length ?? 0) : null;
  });
  // Closing the chat keeps its last count: a header updated as its screen leaves comes back over the list's own.
  const last = useRef(0);
  if (open !== null) last.current = open;
  const tabCount = last.current;
  useLayoutEffect(() => {
    setOptions({
      unstable_headerRightItems: () => [
        {
          type: "button",
          label: tabCount > 0 ? `Tabs (${tabCount})` : "Tabs",
          icon: barIcon("Stack"),
          onPress: () => (haptic.soft(), sheet.set({ kind: "tabs", id })),
        },
      ],
    });
  }, [id, tabCount]);
}
