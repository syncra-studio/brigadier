import { createDrawerNavigator } from "@react-navigation/drawer";
import { createNavigationContainerRef, DarkTheme, DrawerActions, NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator, type NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { statusWords } from "../../../app/shared/rows";
import { TERMINAL_WORDS } from "../../../app/shared/terminal";
import { CHAT_TAB_WORDS } from "../../../app/shared/words";
import { Archive, SidebarError } from "../../../app/ui/src/icons";
import { Spin } from "../compose/motion";
import { Sessions, showing } from "../lists/Sessions";
import { ProjectBadge } from "../lists/rows";
import { useNames } from "../macs/Macs";
import type { Mac } from "../../modules/link";
import { Feedback, openFeedback, recordFeedbackScreen } from "../feedback/Feedback";
import { Drawer, drawerWidth, type Paired, Pushed } from "./Drawer";
import { rewindsOf } from "../sheets/Sheets";
import { sheet } from "../sheets/open";
import { lostRewinds } from "../rewind/Rewind";
import { Start } from "../start/Start";
import { StateDot } from "../StateDot";
import { color, radius, space, text, touch } from "../theme";
import { Thread } from "../thread/Thread";
import { finding } from "../thread/Find";
import { type At as SettingsAt, Settings } from "../settings/Settings";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { barIcon } from "../desk";
import { focus, macNow } from "../link";
import { closeThread, computers, lists, openThread, thread } from "./mac";
import { hasCached } from "../cache";
import { onSessionOpen, type PushTarget } from "../push";
import { PrInbox } from "../prs/Inbox";
import { PrNavigation } from "../prs/Navigation";
import { goPrChat } from "../prs/open";

export type Screens = { main: undefined; page: undefined; sessions: undefined; thread: { id: string; title: string; mac?: string }; start: { project?: string; folder?: string; name: string }; settings: { at?: SettingsAt; inner?: boolean; mac?: string }; prs: undefined };
// The pages above the drawer [D136 D146]: `main` is React Navigation's drawer, its page the list (`Home`, a native stack
// of one, so the list keeps iOS's own bar and it moves with the page). Every other page pushes over both, so one opened
// from the open drawer slides in over it and back (button or edge swipe) shows it again, open, in one step.
const Stack = createNativeStackNavigator<Screens>();
const Side = createDrawerNavigator<Screens>();
const Home = createNativeStackNavigator<Screens>();
const navRef = createNavigationContainerRef<Screens>();

const screenNames: Record<keyof Screens, string> = { sessions: "Sessions", thread: "Chat", start: "New chat", settings: "Settings", prs: "Pull requests", main: "Home", page: "Home" };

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
    const matchedMac = target.mac && paired.macs.some((m) => m.pk === target.mac) ? target.mac : undefined;
    const owner = matchedMac
      ?? Object.entries(all).find(([, l]) => l.rows.some((r) => r.id === target.session))?.[0]
      ?? paired.macs.find((m) => hasCached(m.pk, `thread:${target.session}`))?.pk
      ?? macNow()
      ?? paired.macs[0]?.pk;
    if (!owner) return;
    const row = all[owner]?.rows.find((r) => r.id === target.session);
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
      <Stack.Navigator initialRouteName={open ?? "main"} screenOptions={{ headerShadowVisible: false, headerBackButtonDisplayMode: "minimal", orientation: "portrait_up" }}>
        <Stack.Screen name="main" options={{ headerShown: false }}>
          {() => (
    // Slides in beside the page, pushing it right, undimmed, as the hand-made one did [D30 D60].
    <Side.Navigator
      drawerContent={(props) => <Drawer {...props} paired={paired} onConnect={onConnect} onForget={onForget} onAdd={onAdd} />}
      screenOptions={{ headerShown: false, drawerType: "slide", overlayColor: "transparent", drawerStyle: { width: drawerWidth(width), backgroundColor: color.card }, sceneStyle: { backgroundColor: color.card } }}
    >
      <Side.Screen name="page">
        {() => (
    <Pushed>
      <Home.Navigator screenOptions={{ headerShadowVisible: false, headerBackButtonDisplayMode: "minimal" }}>
        <Home.Screen
          name="sessions"
          options={({ navigation }) => ({
            title: named,
            // Which computers the list shows, centred; the bar glass on iOS 26 (transparent, the list scrolling under it).
            headerTitle: () => <ListTitle named={named} />,
            headerTransparent: true,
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
            // Edgeless, as Settings: the rows scroll on under the floating pills and off the top, no band; the edge effects
            // go once the rows are there (thread/Thread.tsx) [D52 D66 D77 D91].
            headerTransparent: true,
            title: route.params?.title ?? "",
            headerTitle: () => (route.params?.id ? <ChatTitle id={route.params.id} title={route.params.title} setOptions={navigation.setOptions} /> : null) })} listeners={{ beforeRemove: closeThread }}>
          {(props) => <Thread {...props} paired={paired} onConnect={onConnect} />}
        </Stack.Screen>
        <Stack.Screen name="start" options={{ title: "New chat", headerTransparent: true }} initialParams={open === "start" ? { project: "p1", name: "brigadier" } : undefined}>
          {({ navigation, route }) => (
            <Start
              // Another project is another draft: the page is made again for it.
              key={route.params.project ?? route.params.folder ?? ""}
              project={route.params.project}
              folder={route.params.folder}
              name={route.params.name}
              paired={paired}
              onConnect={onConnect}
              onProject={(picked) => navigation.setParams({ project: picked?.id, folder: undefined, name: picked?.name ?? "" })}
              onStarted={(id, title) => {
                openThread(id);
                navigation.replace("thread", { id, title });
              }}
            />
          )}
        </Stack.Screen>
        {/* Edgeless: no band in the bar, the page's name its title beside the floating back [D52 D62]; its edge effects go
            with the title (settings/Settings.tsx), once the page's rows are there to take them [D87]. */}
        <Stack.Screen name="settings" options={{ title: "Settings", headerTransparent: true }}>
          {({ navigation, route }) => <Settings computers={names} at={route.params?.at} mac={route.params?.mac} inner={route.params?.inner} go={(at) => navigation.push("settings", { at, inner: true })} />}
        </Stack.Screen>
        <Stack.Screen name="prs" options={{ title: "Pull requests", headerTransparent: true, scrollEdgeEffects: { top: "hidden", bottom: "hidden" } }}>
          {() => <PrInbox onChat={goPrChat} />}
        </Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>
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
  return (
    // As the thread's: a glass capsule between the bar's round buttons, its words on one line [D76].
    <Glass style={{ maxWidth: Math.max(0, width - 2 * (touch + space(8))), borderRadius: 999, paddingHorizontal: 14, height: touch, justifyContent: "center" }}>
      <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: "600", color: color.chatTitle }} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={BAR_SCALE}>{named}</Text>
    </Glass>
  );
}

/**
 * The thread's header as the desktop's lone chat tab draws it (shell/chat-tab.tsx, plain): its project's badge, a chat's
 * bubble, the amber ring when it failed or Archive's box; its title, white; then its "…" just after it, the spinner in
 * its square while it works [D196 D200 D287]. iOS centres it, with the back button at the start.
 */
function ChatTitle({ id, title, setOptions }: { id: string; title: string; setOptions: (options: NativeStackNavigationOptions) => void }) {
  const { rows, projects } = useSyncExternalStore(lists.subscribe, lists.get);
  useThreadMenu(id, setOptions);
  const { width } = useWindowDimensions();
  const row = rows.find((each) => each.id === id);
  const archived = Boolean(row?.archived);
  // A start Rust hasn't titled yet shows no name for the moment until its title lands [D102].
  const named = (row ? row.title : title) || (row?.state === "starting" ? "" : CHAT_TAB_WORDS.untitled);
  const words = row ? statusWords(row) : null;
  const working = row?.mark === "working" && !archived;
  const icon = archived ? (
    <Archive className="size-icon-md" />
  ) : row?.mark === "amber" ? (
    <View style={{ transform: [{ rotate: "180deg" }] }}><SidebarError className="size-icon-md text-warning" /></View>
  ) : (
    <ProjectBadge project={projects.find((each) => each.id === row?.project)} />
  );
  return (
    // A glass capsule between the bar's round buttons: its project's badge (archived or stuck, that instead) and the title on one line [D76].
    <Glass style={{ maxWidth: Math.max(0, width - (touch + space(8)) - (2 * touch + space(11))), borderRadius: 999, paddingHorizontal: 14, height: touch, flexDirection: "row", gap: space(2), alignItems: "center" }}>
      {icon}
      <Text accessibilityRole="header" accessibilityLabel={archived ? `${named} (Archived)` : [named, working ? "Working…" : words].filter(Boolean).join(" · ")} style={{ fontSize: 15, fontWeight: "600", color: color.chatTitle, flexShrink: 1 }} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={BAR_SCALE}>
        {named}
      </Text>
    </Glass>
  );
}

/** What the ⋯ menu's sheets are, in its order, each with its symbol. */
const SHEETS = [
  ["Changes", "Compare", "changes"],
  ["Files", "Folder", "files"],
  ["Notes", "StickyNote", "notes"],
  [TERMINAL_WORDS.name, "Dock", "terminals"],
  ["Background", "Clock", "background"],
  ["Tabs", "Globe", "tabs"],
  ["Plan", "Tasks", "plan"],
  ["Pull requests", "PullRequestOpen", "prs"],
  ["Sources", "Link", "sources"],
  ["Workers", "Team", "workers"],
] as const;

/**
 * The thread's ⋯ as iOS's own menu, what the bottom one (Sheets.tsx SessionMenu) holds: the sheets. Fork and Edit are on
 * their messages, as the desktop's [D66]; a rewind whose answer was lost, its message maybe gone, is tried again here.
 */
function useThreadMenu(id: string, setOptions: (options: NativeStackNavigationOptions) => void) {
  const lost = useSyncExternalStore(lostRewinds.subscribe, () => JSON.stringify(lostOf(id).map((each) => [each.key, each.title])));
  const tabCount = useSyncExternalStore(thread.subscribe, () => {
    const open = thread.get();
    return open?.id === id ? (open.session?.tabs?.open.length ?? 0) : 0;
  });
  useLayoutEffect(() => {
    const again = lostOf(id);
    setOptions({
      unstable_headerRightItems: () => [
        {
          type: "button",
          label: tabCount > 0 ? `Tabs (${tabCount})` : "Tabs",
          icon: barIcon("Globe"),
          onPress: () => (haptic.soft(), sheet.set({ kind: "tabs", id })),
        },
        {
          type: "menu",
          label: CHAT_TAB_WORDS.actions,
          icon: barIcon("DotsHorizontal"),
          menu: {
            items: [
              ...SHEETS.map(([label, icon, kind]) => ({ type: "action" as const, label, onPress: () => sheet.set({ kind, id }), ...(icon ? { icon: barIcon(icon) } : {}) })),
              { type: "action", label: "Send feedback", icon: { type: "sfSymbol", name: "bubble.left" }, onPress: () => void openFeedback("Chat", id) },
              { type: "action", label: "Find in chat", icon: barIcon("Search"), onPress: () => finding.set(id) },
              ...(again.length
                ? [{ type: "submenu" as const, label: "", inline: true, items: again.map((each) => ({ type: "action" as const, label: each.title, icon: barIcon("EditPencil"), onPress: () => sheet.set({ ...each.open, id }) })) }]
                : []),
            ],
          },
        },
      ],
    });
  }, [id, lost, tabCount]);
}

/** Rewinds of session `id` whose answer was lost, to try again. */
const lostOf = (id: string) => rewindsOf(id).filter((each) => each.open.kind === "rewind" && each.open.lost);
