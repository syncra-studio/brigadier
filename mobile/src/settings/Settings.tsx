// The computer's Settings on the phone, from the sessions list's foot as the desktop's sidebar has it: the desktop's
// pages (settings/pages.ts) that mean something away from the computer, each a native page over the last, Back to it,
// Done to leave; and each project's settings. Not here: Plugins (phone pairing & plugins stay on the computer),
// Keyboard shortcuts (no keyboard), Archived (the sessions list's own dock), Routing and Storage (set up on the computer).
import { pick } from "../ask";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Branch, ChevronUpDown, Cursor, Folder, Globe, Key, Link, MagnifyingGlassSmSearch, RobotHead, SettingsCog } from "../../../app/ui/src/icons";
import { Bell, Phone } from "../../../app/ui/src/icons/settings";
import { Lock } from "../../../app/ui/src/icons/browser";
import { SettingsSlider } from "../../../app/ui/src/icons/sidebar";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { useDown } from "../compose/Live";
import { forMac } from "../compose/state";
import { refusal } from "../powers/powers";
import { color } from "../theme";
import { Behavior, Browser, ComputerUse, General, Git, Notifications, Vault } from "./General";
import { Project, Projects } from "./Projects";
import { Chevron, Found, Page, PageTitle, Pushed, Row, Section, st, Toggle } from "./parts";
import { faceId, requireFaceId, requireWords } from "../Lock";
import { Agent, forget, Providers, reload, useProviders } from "./Providers";
import { NOTICE_ROW, NoticeRow } from "./Notices";
import { findSettings, Results } from "./Search";
import { Unlimited } from "./Unlimited";
import { paidLine, plan } from "../plan";
import { keptOf, keepSettings, settings } from "./state";
import { lists, showing } from "../mac/mac";
import { GIT_STYLES, KEEP_AWAKE, LINK_TARGETS, NOTIFY_FINISHED, VAULT_AGENT_ACCESS } from "../../../app/shared/settings";
import { stateOf, standing } from "../../../app/shared/accounts";
import { REACH_WORDS } from "../../../app/shared/away";
import { SEARCH_WORDS, settingMatches } from "../../../app/shared/settings-search";
import { CONNECTION_WORDS } from "../../../app/shared/words";
import { LEVEL_WORDS } from "../../../app/shared/session/composer";
import { isLinux } from "../pair/pair";
import { focus, macNow, ways } from "../link";
import { Input, Live } from "../kit";
import { Skeleton } from "../Loader";
import { ComputerArt } from "../mac/Computer";
import type { Paired } from "../mac/Drawer";
import type { Mac } from "../../modules/link";
import { liveActivitiesEnabled, setLiveActivitiesEnabled } from "../liveActivity";

export type At =
  /** `row`: the row, by its label, the page opens at. */
  | { page: "home" | "general" | "notifications" | "behavior" | "providers" | "git" | "computerUse" | "browser" | "vault" | "projects" | "unlimited"; row?: string }
  | { page: "agent"; name: string }
  | { page: "project"; id: string };
export type Go = (at: At) => void;
type Connection = { paired: Paired; onConnect: (mac: Mac) => void };

/** iOS Settings' order [D52]: the most used first, the rarely used lower, each group under a small heading [D122]. */
const HEADINGS = ["Everyday", "How agents work", "On this computer"];
const GROUPS = [
  [
    { page: "general", label: "General", Icon: SettingsCog },
    { page: "notifications", label: "Notifications", Icon: Bell },
    { page: "providers", label: "Providers", Icon: RobotHead },
    { page: "projects", label: "Projects", Icon: Folder },
  ],
  [
    { page: "behavior", label: "Behavior", Icon: SettingsSlider },
    { page: "git", label: "Git", Icon: Branch },
  ],
  [
    { page: "computerUse", label: "Computer use", Icon: Cursor },
    { page: "browser", label: "Browser", Icon: Globe },
    { page: "vault", label: "Brigadier Vault", Icon: Key },
  ],
] as const;
/** The pages the computer signed in to has: computer use is macOS and Windows only (not Linux). */
const shown = (group: (typeof GROUPS)[number]) => group.filter((each) => each.page !== "computerUse" || !isLinux());
/** The desktop's icon as its Settings nav has it, plain and quiet, no iOS tile under it [D92]. */
const tile = (Icon: (props: { width: number; height: number; color: string }) => ReactNode) => (
  <View style={st.tile}>
    <Icon width={20} height={20} color={color.quietForeground} />
  </View>
);

// The sides too, which have no effect to hide: the same edges as the screen's own options would be no change, and not looked for again.
const EDGELESS = { top: "hidden", bottom: "hidden", left: "hidden", right: "hidden" } as const;

/** One page of Settings, pushed on the list's stack with iOS's own back, its title in the bar [phone-polish D44]. */
export function Settings({ computers, at = { page: "home" }, mac, inner, go, ...connection }: Connection & { computers: Record<string, string>; at?: At; mac?: string; inner?: boolean; go: Go }) {
  const [ready, setReady] = useState(Boolean(inner));
  // Before the first paint, so the page slides in with its rows, not empty and then filled [D91].
  useLayoutEffect(() => {
    if (inner) return;
    // A row's project settings are its computer's, whichever is shown [D82].
    const computer = mac ?? showing.get();
    if (computer !== "all") focus(computer);
    forget();
    // Providers' agents asked now, so its page opens on them [D87].
    reload(forMac().run, undefined, true);
    setReady(true);
  }, [inner]);
  const navigation = useNavigation();
  // iOS's band under the bar goes once the page's rows are on screen: react-native-screens hides a screen's edge effects
  // only on the scroll view it finds when they change, and in the commit that mounts the rows it doesn't find it yet [D87 D91].
  const setTitle = useCallback((title: string) => void (navigation.setOptions({ title }), requestAnimationFrame(() => navigation.setOptions({ scrollEdgeEffects: { ...EDGELESS } } as object))), [navigation]);
  // Mount pages after initialization so they read only the selected computer's settings [D61].
  if (!ready) return null;
  return (
      <View style={{ flex: 1 }}>
        <Pushed.Provider value>
        <PageTitle.Provider value={setTitle}>
        <Found.Provider value={"row" in at ? at.row : undefined}>
        {at.page === "home" ? <Home computers={computers} go={go} {...connection} /> : null}
        {at.page === "general" ? <General /> : null}
        {at.page === "notifications" ? <Notifications /> : null}
        {at.page === "behavior" ? <Behavior go={go} /> : null}
        {at.page === "providers" ? <Providers go={go} /> : null}
        {at.page === "agent" ? <Agent name={at.name} /> : null}
        {at.page === "git" ? <Git /> : null}
        {at.page === "computerUse" ? <ComputerUse /> : null}
        {at.page === "browser" ? <Browser /> : null}
        {at.page === "vault" ? <Vault /> : null}
        {at.page === "projects" ? <Projects go={go} /> : null}
        {at.page === "project" ? <Project id={at.id} /> : null}
        {at.page === "unlimited" ? <Unlimited computers={computers} /> : null}
        </Found.Provider>
        </PageTitle.Provider>
        </Pushed.Provider>
      </View>
  );
}

/** iOS's action sheet of the computers, as the new-chat page's pickers, the one shown checked. */
const choose = (label: string, value: string, options: { value: string; label: string }[], onChange: (value: string) => void) => () =>
  pick({ title: label, options: options.map((each) => each.label), selected: options.findIndex((each) => each.value === value) }).then((index) => {
    if (index === null) return;
    const picked = options[index];
    if (picked && picked.value !== value) onChange(picked.value);
  });

/** The pages, once the Mac has read its settings; else its words alone. */
function Home({ computers, go, paired, onConnect }: Connection & { computers: Record<string, string>; go: Go }) {
  const [pk, setPk] = useState(macNow);
  const { run } = forMac(pk);
  const [off, setOff] = useState<string | null | undefined>(() => keptOf(pk) ? null : undefined);
  const read = () => {
    const keep = keepSettings(pk);
    void run(["settings"]).then((reply) => keep(reply) && setOff(reply.ok ? null : refusal(reply)));
  };
  useEffect(read, [pk]);
  // Another computer's settings: it comes in front, and nothing of the last one's stays shown [D61].
  const pick = (next: string) => (focus(next), forget(), reload(forMac(next).run, undefined, true), setOff(keptOf(next) ? null : undefined), setPk(next));
  const several = Object.keys(computers).length > 1;
  const now = useSyncExternalStore(settings.subscribe, settings.get);
  const { projects } = useSyncExternalStore(lists.subscribe, lists.get);
  const via = useSyncExternalStore(ways.subscribe, ways.get)[pk]?.via;
  const down = useDown("settings", pk, paired, onConnect);
  const { agents, accounts } = useProviders();
  // Each page's line: how it stands now, from what the phone already has; none where it would need its own read [D122].
  const awake = KEEP_AWAKE.find((each) => each.value === now?.awake)?.label;
  const level = LEVEL_WORDS.find((each) => each.level === now?.default_level)?.label;
  const commitStyle = GIT_STYLES("commits").find((each) => each.value === now?.commit_style)?.label;
  const notifyFinished = NOTIFY_FINISHED.find((each) => each.value === now?.notify_finished)?.label;
  const vaultAccess = VAULT_AGENT_ACCESS.find((each) => each.value === now?.vault_agent_access)?.label;
  const lineOf = (page: string) =>
    page === "general" ? [level, awake && `Awake: ${awake}`].filter(Boolean).join(" · ")
    : page === "notifications" ? now && [notifyFinished, now.sound ? "Sound on" : "Sound off"].filter(Boolean).join(" · ")
    : page === "projects" ? projects.length > 0 && `${projects.length} ${projects.length === 1 ? "project" : "projects"}`
    : page === "git" ? now && [commitStyle, now.branch_prefix].filter(Boolean).join(" · ")
    : page === "browser" ? now && `Links open in ${LINK_TARGETS.find((each) => each.value === now.web_links_in)?.label ?? "Brigadier's browser"}`
    : page === "vault" ? now && (now.vault_enabled ? (vaultAccess ?? "On") : "Off")
    : undefined;
  const set = (agents ?? []).filter((each) => each.enabled && stateOf(each) !== "install");
  const providers = set.length > 0 ? (
    <View style={home.lives}>
      {set.map((agent) => {
        const { tone, line } = standing(agent, accounts.find((each) => each.name === agent.name));
        return <Live key={agent.name} tone={tone} words={tone === "ready" ? `${agent.label} ready` : `${agent.label} · ${line}`} />;
      })}
    </View>
  ) : null;
  const locks = useSyncExternalStore(faceId.subscribe, faceId.get);
  const live = useSyncExternalStore(liveActivitiesEnabled.subscribe, liveActivitiesEnabled.get);
  const { receipt } = useSyncExternalStore(plan.subscribe, plan.get);
  const name = computers[pk] ?? "";
  const [query, setQuery] = useState("");
  const searching = query.trim() !== "";
  const found = findSettings(GROUPS.flatMap((group) => shown(group)), query);
  // This phone's rows are on this page already, so the search leaves the ones it finds, controls and all.
  const own = [
    { label: NOTICE_ROW, row: <NoticeRow key="notices" computers={computers} /> },
    {
      label: requireWords,
      row: (
        <Row key="lock" label={requireWords} line="Asks when Brigadier opens and when you come back to it." icon={tile(Lock)}>
          <Toggle label={requireWords} on={locks} onChange={requireFaceId} />
        </Row>
      ),
    },
    ...(Platform.OS === "ios"
      ? [{
          label: "Live Activities",
          row: (
            <Row key="live" label="Live Activities" line="Shows active chats on your Lock Screen and Dynamic Island." icon={tile(Phone)}>
              <Toggle label="Live Activities" on={live} onChange={setLiveActivitiesEnabled} />
            </Row>
          ),
        }]
      : []),
    {
      label: REACH_WORDS.unlimited,
      row: (
        <Pressable key="unlimited" accessibilityRole="button" onPress={() => (haptic.soft(), go({ page: "unlimited" }))} style={({ pressed }) => pressed && st.pressed}>
          <Row label={REACH_WORDS.unlimited} line={receipt ? paidLine(receipt) : "No monthly limit on Brigadier's relay."} icon={tile(Link)}>
            <Chevron />
          </Row>
        </Pressable>
      ),
    },
  ].filter((each) => settingMatches(query, each.label));
  return (
    <Page
      title="Settings"
      line={several ? undefined : "The computer these settings are on."}
      // Whose settings these are, as the pairing stills draw a computer; with several, Change computer picks [D61 D122].
      hero={{ art: <ComputerArt name={name} size={110} />, title: name, live: down ?? (via ? <Live center tone="ready" words={`${CONNECTION_WORDS.ready} · ${REACH_WORDS.routeNames[via]}`} /> : undefined) }}
      actions={several ? <DialogButton title="Change computer" Icon={ChevronUpDown} variant="soft" size="sm" onPress={choose("Computer", pk, Object.entries(computers).map(([value, label]) => ({ value, label })), pick)} /> : undefined}
    >
      {/* No `value`: handed back a beat late, it swaps letters typed fast. */}
      <Input label={SEARCH_WORDS.label} placeholder={SEARCH_WORDS.placeholder} icon={<MagnifyingGlassSmSearch width={17} height={17} color={color.mutedForeground} />} onChange={setQuery} autoCapitalize="none" autoCorrect={false} />
      {searching ? (found.length > 0 ? <Results found={found} go={go} /> : own.length > 0 ? null : <Text style={home.none}>{SEARCH_WORDS.none}</Text>) : off ? (
        <Section>
          <Row label={off}>
            <DialogButton title="Try again" variant="soft" size="sm" onPress={read} />
          </Row>
        </Section>
      ) : off === null ? (
        GROUPS.map((group, at) => (
          <Section key={at} title={HEADINGS[at]}>
            {shown(group).map((each) => (
              <Pressable key={each.page} accessibilityRole="button" onPress={() => (haptic.soft(), go({ page: each.page }))} style={({ pressed }) => pressed && st.pressed}>
                <Row label={each.label} line={lineOf(each.page) || undefined} icon={tile(each.Icon)} below={each.page === "providers" ? providers : undefined}>
                  <Chevron />
                </Row>
              </Pressable>
            ))}
          </Section>
        ))
      ) : <Skeleton words="Reading your computer's settings…" />}
      {/* This phone's own, there even when the computer's Settings can't be read. */}
      {own.length > 0 ? <Section title={Platform.OS === "ios" && Platform.isPad ? "This iPad" : "This iPhone"}>{own.map((each) => each.row)}</Section> : null}
    </Page>
  );
}


const home = StyleSheet.create({
  lives: { flexDirection: "row", flexWrap: "wrap", columnGap: 12, rowGap: 2, paddingLeft: 41 },
  none: { fontSize: 15, color: color.mutedForeground, textAlign: "center" },
});
