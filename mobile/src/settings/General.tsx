// Settings › General and Configuration, as the desktop's settings/general.tsx and configuration.tsx draw them, cut to
// what means something away from the Mac (and Git's message writer, Computer use, and where Browser's links open): the notifications Brigadier sends, Keep awake and the
// lid; chat layout, the default level, how deep workers start workers and the agents' own memory. Not here: macOS's
// own notification settings, the tour, and the version.
import { useEffect, useState, useSyncExternalStore } from "react";
import { useIsFocused } from "@react-navigation/native";
import { FULL_ACCESS_WORDS, LEVEL_WORDS } from "../../../app/shared/session/composer";
import { asGroups, type ModelGroup } from "../../../app/shared/session/model";
import { refusal } from "../powers/powers";
import { CHAT_LAYOUTS, BROWSER_ROWS, COMPUTER_USE_ROWS, COMPUTER_USE_WORDS, CONFIGURATION_LINE, CONFIGURATION_WORDS, GENERAL_WORDS, GIT_ROWS, LINK_TARGETS, KEEP_AWAKE, type LidState, lidHint, NOTIFY_FINISHED, NOTICE_SOUNDS, type Settings } from "../../../app/shared/settings";
import { DialogButton } from "../Button";
import { Skeleton } from "../Loader";
import { SettingsSlider } from "../../../app/ui/src/icons/sidebar";
import { Cursor } from "../../../app/ui/src/icons";
import { FULL_ACCESS } from "../powers/Level";
import { Live } from "../kit";
import { color } from "../theme";
import { macNow } from "../link";
import { computers } from "../mac/mac";
import { forMac } from "../compose/state";
import { Choice, Page, Row, Section, settingsPending, showSetting, shown, Toggle, TextSetting, useChanges } from "./parts";
import { change, keepSettings, onOff, readOrder, RECHECK_MS, settings } from "./state";

const SOUND = { label: "Play a sound", description: "macOS's notification sound with each notification" };
const labelOf = (options: readonly { value: string; label: string }[], value: string) => options.find((each) => each.value === value)?.label ?? value;

/** Read on open and, while General is visible and connected, watch for changes from another device. */
function useSettings(live = false) {
  const pk = macNow();
  const { run } = forMac(pk);
  const [error, setError] = useState<string | null>(null);
  const reload = () => {
    if (settingsPending(pk)) return;
    const keep = keepSettings(pk);
    setError(null);
    void run(["settings"]).then((reply) => keep(reply) && setError(reply.ok ? null : refusal(reply)));
  };
  useEffect(reload, [pk]);
  useEffect(() => {
    if (!live) return;
    let closed = false;
    let reading = false;
    const timer = setInterval(async () => {
      if (reading || settingsPending(pk)) return;
      const keep = keepSettings(pk);
      reading = true;
      const reply = await run(["settings"]);
      reading = false;
      if (!closed && reply.ok && keep(reply)) setError(null);
    }, RECHECK_MS);
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [live, pk, run]);
  const now = useSyncExternalStore(settings.subscribe, settings.get);
  const retry = error ? <Section><Row label={error}><DialogButton title="Try again" variant="soft" size="sm" onPress={reload} /></Row></Section> : null;
  return { now, error, reload, retry };
}

/** One key's change, as `settings KEY VALUE` takes it: its words, its row's key. */
function useSet() {
  const changes = useChanges();
  // Shown at once in the value's own type, as Settings holds it [D98].
  const typed = (was: unknown, value: string) => (typeof was === "boolean" ? value === "true" : typeof was === "number" ? Number(value) : value);
  const set = <K extends keyof Settings>(key: K, what: string, value: string, shown: string, body?: string) =>
    changes.ask(key, change(what, shown, ["settings", key, value], body), keepSettings(macNow(), true), showSetting(key, typed(settings.get()?.[key], value) as Settings[K]));
  return { ...changes, set };
}

export function General() {
  const focused = useIsFocused();
  const connected = useSyncExternalStore(computers.subscribe, () => Boolean(computers.get()[macNow()]?.ready));
  const { now, retry } = useSettings(focused && connected);
  const { run } = forMac();
  const { ask, set, failed, sheet } = useSet();
  const [profile, setProfile] = useState<{ name: string } | null>(null);
  useEffect(() => void run(["profile"]).then((r) => r.ok && setProfile({name: r.name ?? ""})), []);
  const [lid, setLid] = useState<LidState | undefined>(undefined);
  useEffect(() => void run(["awake", "lid"]).then((reply) => reply.ok && setLid(reply.lid)), [now?.awake, now?.awake_lid]);
  if (!now) return <Page title="General">{retry ?? <Skeleton words="Reading your computer's settings…" />}</Page>;
  const W = GENERAL_WORDS;
  const setAwake = (value: string) => {
    const keep = keepSettings(macNow(), true);
    ask("awake", change(W.keepAwake.label, labelOf(KEEP_AWAKE, value), ["awake", value]), (reply) => keep({ ...now, ...reply }), showSetting("awake", value as Settings["awake"]));
  };
  return (
    <Page title="General">
      {retry}
      <Section title="You">
        {profile ? <TextSetting label="Your name" value={profile.name ?? ""} error={failed.name} onSave={(name) => ask("name", change("Your name", name, ["profile", "--name", name]), (r) => setProfile(r as { name: string }))} /> : null}
      </Section>
      <Section title={W.chatLayout.section}>
        <Row label={W.chatLayout.label} line={W.chatLayout.description} error={failed["chat-layout"]}>
          <Choice label={W.chatLayout.label} value={now.message_layout} options={CHAT_LAYOUTS} onChange={(mode) => {
            const width = mode === "bubbles" ? "centered" : "full";
            ask("chat-layout", change(W.chatLayout.label, labelOf(CHAT_LAYOUTS, mode), ["settings", "chat-layout", mode]), keepSettings(macNow(), true), () => {
              const layout = showSetting("message_layout", mode)();
              const column = showSetting("thread_width", width)();
              return (ok) => { layout(ok); column(ok); };
            });
          }} />
        </Row>
        <Row label={W.a2ui.label} line={W.a2ui.description} error={failed.a2ui}>
          <Toggle label={W.a2ui.label} on={now.a2ui !== false} onChange={(on) => {
            ask("a2ui", change(W.a2ui.label, onOff(on), ["settings", "a2ui", String(on)]), keepSettings(macNow(), true), showSetting("a2ui", on));
          }} />
        </Row>
      </Section>
      <Section title="Notifications">
        <Row label={W.notifyFinished.label} line={W.notifyFinished.description} error={failed.notify_finished}>
          <Choice label={W.notifyFinished.label} value={now.notify_finished} options={NOTIFY_FINISHED} onChange={(v) => set("notify_finished", W.notifyFinished.label, v, labelOf(NOTIFY_FINISHED, v))} />
        </Row>
        <Row label={W.needsYou.label} line={W.needsYou.description} error={failed.notify_needs_you}>
          <Toggle label={W.needsYou.label} on={now.notify_needs_you} onChange={(on) => set("notify_needs_you", W.needsYou.label, String(on), onOff(on))} />
        </Row>
        <Row label={SOUND.label} line={SOUND.description} error={failed.sound}>
          <Toggle label={SOUND.label} on={now.sound} onChange={(on) => set("sound", SOUND.label, String(on), onOff(on))} />
        </Row>
        <Row label="Notice sound" error={failed.notice_sound}><Choice label="Notice sound" value={now.notice_sound} options={[...NOTICE_SOUNDS.map((value) => ({ value, label: value })), ...(now.notice_sound === "file" ? [{ value: "file" as const, label: "Your file" }] : [])]} onChange={(v) => set("notice_sound", "Notice sound", v, v)} /></Row>
      </Section>
      <Section title="Power">
        <Row label={W.keepAwake.label} line={W.keepAwake.description} error={failed.awake}>
          <Choice label={W.keepAwake.label} value={now.awake} options={KEEP_AWAKE} onChange={setAwake} />
        </Row>
        {lid !== undefined && lid !== "unsupported" && (
          // Its first time on asks for the Mac's administrator password, there: so it's set up on the Mac.
          <Row label={W.lidClosed.label} line={lid === "setup" ? `Turn it on on your computer first: it asks for your administrator password there once` : lidHint(now, { state: lid })} error={failed.awake_lid}>
            {lid !== "setup" && <Toggle label={W.lidClosed.label} on={now.awake_lid} onChange={(on) => set("awake_lid", W.lidClosed.label, String(on), onOff(on))} />}
          </Row>
        )}
      </Section>
      {sheet}
    </Page>
  );
}

export function Configuration() {
  const { now, retry } = useSettings();
  const { ask, set, failed, sheet } = useSet();
  if (!now) return <Page title="Configuration">{retry ?? <Skeleton words="Reading your computer's settings…" />}</Page>;
  const W = CONFIGURATION_WORDS;
  const levels = LEVEL_WORDS.map((each) => ({ value: each.level, label: each.label, hint: each.detail }));
  return (
    <Page title="Configuration" line={CONFIGURATION_LINE} hero={{ art: <SettingsSlider width={44} height={44} color={color.foreground} /> }}>
      {retry}
      <Section>
        <Row label={W.permission.label} line={W.permission.description} error={failed.default_level}>
          {/* Full access says what it reaches first and is confirmed, as the desktop's picker does [D21]. */}
          <Choice label={W.permission.label} value={now.default_level} options={levels} onChange={(v) => (v === "full" ? ask("default_level", { ...change(W.permission.label, labelOf(levels, v), ["settings", "default_level", v], FULL_ACCESS_WORDS.body), ...FULL_ACCESS, shown: "", note: "New chats start at Full access. Change it back here any time." }, keepSettings(macNow(), true)) : set("default_level", W.permission.label, v, labelOf(levels, v)))} />
        </Row>
      </Section>
      <Section title={W.memory.section}>
        <Row label={W.memory.label} line={W.memory.description} error={failed.memory}>
          <Toggle label={W.memory.label} on={now.memory} onChange={(on) => set("memory", W.memory.label, String(on), onOff(on))} />
        </Row>
        <Row label={W.user_hooks.label} line={W.user_hooks.description} error={failed.user_hooks}>
          <Toggle label={W.user_hooks.label} on={now.user_hooks} onChange={(on) => set("user_hooks", W.user_hooks.label, String(on), onOff(on))} />
        </Row>
      </Section>
      {sheet}
    </Page>
  );
}

/** Git: the model that writes a pull request's and a commit's words left empty, from every agent's models [D1224]. */
export function Git() {
  const { now, retry } = useSettings();
  const git = useSet();
  const { run } = forMac();
  const [writer, setWriter] = useState<{ backend: string; model: string } | null | undefined>(undefined);
  const [groups, setGroups] = useState<ModelGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { ask, failed, sheet } = useChanges();
  useEffect(() => {
    void run(["profile"]).then((reply) => (reply.ok ? setWriter(reply.git_writer ?? null) : setError(refusal(reply))));
    void run(["models"]).then((reply) => reply.ok && setGroups(asGroups(reply.groups)));
  }, []);
  const models = (groups ?? []).filter((group) => !group.unavailable).flatMap((group) => group.models.map((model) => ({ value: `${group.provider}/${model.id}`, label: `${model.name} · ${group.short ?? group.label}` })));
  const value = writer ? `${writer.backend}/${writer.model}` : "";
  return (
    <Page title="Git" line={error ?? undefined}>
      {retry}
      <Section title="Writing">
        <Row label={GIT_ROWS.writer.label} line={GIT_ROWS.writer.description} error={failed.writer}>
          {writer !== undefined && groups ? (
            <Choice
              label={GIT_ROWS.writer.label}
              value={value}
              options={models.some((each) => each.value === value) ? models : [{ value, label: writer?.model ?? "No models yet" }, ...models]}
              onChange={(key) => {
                const at = key.indexOf("/");
                const next = { backend: key.slice(0, at), model: key.slice(at + 1) };
                ask("writer", change(GIT_ROWS.writer.label, models.find((each) => each.value === key)?.label ?? key, ["profile", "--git-writer", JSON.stringify(next)]), (reply) => setWriter(reply.git_writer ?? next), () => shown(macNow(), "writer", () => writer, setWriter, next));
              }}
            />
          ) : null}
        </Row>
      </Section>
      {now ? <>
        {(["commit", "pr"] as const).map((kind) => <Section key={kind} title={kind === "commit" ? "Commits" : "Pull requests"}>
          <Row label="Style" error={git.failed[`${kind}_style`]}><Choice label={`${kind} style`} value={now[`${kind}_style`]} options={[{value: "repository", label: "Match repository"}, {value: "conventional", label: "Conventional commits"}, {value: "custom", label: "Custom"}]} onChange={(v) => git.set(`${kind}_style`, "Style", v, v)} /></Row>
          {now[`${kind}_style`] === "custom" ? <TextSetting label="Instructions" multiline value={now[`${kind}_instructions`]} error={git.failed[`${kind}_instructions`]} onSave={(v) => git.set(`${kind}_instructions`, "Instructions", v, v)} /> : null}
        </Section>)}
        <Section title="Branches"><TextSetting label="Branch prefix" value={now.branch_prefix} error={git.failed.branch_prefix} onSave={(v) => git.set("branch_prefix", "Branch prefix", v, v)} /></Section>
        <Section><Row label="Omit AI co-authors" error={git.failed.omit_ai_coauthors}><Toggle label="Omit AI co-authors" on={now.omit_ai_coauthors} onChange={(v) => git.set("omit_ai_coauthors", "Omit AI co-authors", String(v), onOff(v))} /></Row></Section>
      </> : retry ? null : <Skeleton words="Reading your computer's settings…" />}
      {sheet}{git.sheet}
    </Page>
  );
}

/** Computer use: on or off (macOS asks its permissions on the Mac, and only there), the cursor, Brigadier's browser for web pages, and
 * how its permissions stand. Not here: granting them, System Settings, and the screen test (all the Mac's). */
export function ComputerUse() {
  const { now, retry, reload } = useSettings();
  const { run } = forMac();
  const pk = macNow();
  const { ask, set, failed, sheet } = useSet();
  const [statusError, setStatusError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ on: boolean; accessibility: string; screenRecording: string } | null>(null);
  const read = () => {
    const current = readOrder(pk, "computer-status");
    setStatusError(null);
    void run(["computer", "status"]).then((reply) => {
      if (!current()) return;
      if (reply.ok === false) setStatusError(refusal(reply));
      else setStatus(reply as never);
    });
  };
  const statusRetry = statusError ? <Section><Row label={statusError}><DialogButton title="Try again" variant="soft" size="sm" onPress={() => (reload(), read())} /></Row></Section> : null;
  useEffect(read, []);
  if (!now || !status) return <Page title="Computer use">{retry}{statusRetry}{retry || statusRetry ? null : <Skeleton words="Reading your computer's settings…" />}</Page>;
  const W = COMPUTER_USE_ROWS;
  const state = (s: string) => (s === "granted" ? "Granted" : s === "notGranted" ? "Not granted: grant it on your computer" : "Unknown");
  const tone = (s: string): "ready" | "needs" | "off" => (s === "granted" ? "ready" : s === "notGranted" ? "needs" : "off");
  return (
    // Its cursor and whether it's on in the pairing stills' card; each permission's state a live line [D122].
    <Page title="Computer use" hero={{ art: <Cursor width={44} height={44} color={color.foreground} />, live: <Live center tone={status.on ? "ready" : "off"} words={status.on ? "On" : "Off"} /> }}>
      {retry}{statusRetry}
      <Section title={W.enable.section}>
        <Row label={W.enable.label} line={W.enable.description} error={failed.computer}>
          <Toggle label={W.enable.label} on={status.on} onChange={(on) => ask("computer", change(W.enable.label, on ? "On" : "Off", ["computer", on ? "on" : "off"], on ? "macOS asks for its permissions on your Mac, where you answer." : undefined), read)} />
        </Row>
        <Row label={W.cursor.label} line={W.cursor.description} error={failed.computer_cursor}>
          <Toggle label={W.cursor.label} on={now.computer_cursor} onChange={(on) => set("computer_cursor", W.cursor.label, String(on), on ? "On" : "Off")} />
        </Row>
        {/* Importing sign-ins is the Mac's. */}
        <Row label={W.browser.label} line={COMPUTER_USE_WORDS.importOnMac} />
      </Section>
      <Section title={W.accessibility.section}>
        <Row label={W.accessibility.label} line={W.accessibility.description} below={<Live tone={tone(status.accessibility)} words={state(status.accessibility)} />} />
        <Row label={W.screenRecording.label} line={W.screenRecording.description} below={<Live tone={tone(status.screenRecording)} words={state(status.screenRecording)} />} />
      </Section>
      {sheet}
    </Page>
  );
}

/** Browser: where web links and local dev URLs open. Not here: its profiles and browsing data (the Mac's browser's). */
export function Browser() {
  const { now, retry } = useSettings();
  const { set, failed, sheet } = useSet();
  if (!now) return <Page title="Browser">{retry ?? <Skeleton words="Reading your computer's settings…" />}</Page>;
  const row = (key: "web_links_in" | "local_links_in", words: { label: string; description: string }) => (
    <Row label={words.label} line={words.description} error={failed[key]}>
      <Choice label={words.label} value={now[key]} options={LINK_TARGETS} onChange={(v) => set(key, words.label, v, labelOf(LINK_TARGETS, v))} />
    </Row>
  );
  return (
    <Page title="Browser">
      {retry}
      <Section title={BROWSER_ROWS.webLinks.section}>
        {row("web_links_in", BROWSER_ROWS.webLinks)}
        {row("local_links_in", BROWSER_ROWS.localLinks)}
      </Section>
      {sheet}
    </Page>
  );
}
