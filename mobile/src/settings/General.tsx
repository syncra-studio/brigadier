// Settings › General, Notifications, Permissions, Git, Computer use, Browser and Brigadier Vault, matching the
// desktop's settings/{general,notifications,configuration,git,computer-use,browser,vault}.tsx.
import { useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { FULL_ACCESS_WORDS, LEVEL_WORDS } from "../../../app/shared/session/composer";
import { asGroups, type ModelGroup } from "../../../app/shared/session/model";
import { refusal } from "../powers/powers";
import {
  AGENT_TAB_CLEANUP,
  AGENTS_START_LINE,
  BROWSER_ROWS,
  CHAT_LAYOUTS,
  COMPUTER_USE_ROWS,
  COMPUTER_USE_WORDS,
  CONFIGURATION_LINE,
  CONFIGURATION_WORDS,
  GENERAL_WORDS,
  GIT_ROWS,
  GIT_STYLES,
  KEEP_AWAKE,
  type LidState,
  lidHint,
  LINK_TARGETS,
  NOTICE_SOUNDS,
  NOTIFY_FINISHED,
  type Settings,
  VAULT_AGENT_ACCESS,
  VAULT_ROWS,
  WINDOWS_COMPUTER_USE_ROWS,
} from "../../../app/shared/settings";
import { DialogButton } from "../Button";
import { Skeleton } from "../Loader";
import { Cursor, Key, ShieldTerminal } from "../../../app/ui/src/icons";
import { FULL_ACCESS } from "../powers/Level";
import { Live } from "../kit";
import { color } from "../theme";
import { macNow } from "../link";
import { computers } from "../mac/mac";
import { forMac } from "../compose/state";
import { isMac } from "../pair/pair";
import { Choice, Page, Row, Section, settingsPending, showSetting, shown, Toggle, TextSetting, useChanges } from "./parts";
import { change, keepSettings, onOff, readOrder, RECHECK_MS, settings } from "./state";

const labelOf = (options: readonly { value: string; label: string }[], value: string) => options.find((each) => each.value === value)?.label ?? value;

/** Read on open and, while visible and connected, watch for changes from another device. */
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
  const set = <K extends keyof Settings>(key: K, what: string, value: string, shownLabel: string, body?: string) =>
    changes.ask(key, change(what, shownLabel, ["settings", key, value], body), keepSettings(macNow(), true), showSetting(key, typed(settings.get()?.[key], value) as Settings[K]));
  return { ...changes, set };
}

export function General() {
  const focused = useIsFocused();
  const connected = useSyncExternalStore(computers.subscribe, () => Boolean(computers.get()[macNow()]?.ready));
  const { now, retry } = useSettings(focused && connected);
  const { run } = forMac();
  const { ask, set, failed, sheet } = useSet();
  const [profile, setProfile] = useState<{ name: string } | null>(null);
  useEffect(() => void run(["profile"]).then((r) => r.ok && setProfile({ name: r.name ?? "" })), []);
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
      <Section title={W.chatLayout.section}>
        {profile ? (
          <TextSetting
            label="Your name"
            line="What Brigadier calls you"
            maxLength={80}
            value={profile.name ?? ""}
            error={failed.name}
            onSave={(raw) => {
              const name = raw.trim();
              if (!name || name === profile.name) return;
              ask("name", change("Your name", name, ["profile", "--name", name]), (r) => setProfile(r as { name: string }));
            }}
          />
        ) : null}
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
      <Section title="Power">
        <Row label={W.keepAwake.label} line={W.keepAwake.description} error={failed.awake}>
          <Choice label={W.keepAwake.label} value={now.awake} options={KEEP_AWAKE} onChange={setAwake} />
        </Row>
        {lid !== undefined && lid !== "unsupported" && (
          <Row label={W.lidClosed.label} line={lid === "setup" ? `Turn it on on your computer first: it asks for your administrator password there once` : lidHint(now, { state: lid })} error={failed.awake_lid}>
            {lid !== "setup" && <Toggle label={W.lidClosed.label} on={now.awake_lid} onChange={(on) => set("awake_lid", W.lidClosed.label, String(on), onOff(on))} />}
          </Row>
        )}
      </Section>
      {sheet}
    </Page>
  );
}

/** Notifications: Alerts and Sound, matching desktop's settings/notifications.tsx. */
export function Notifications() {
  const { now, retry } = useSettings();
  const { set, failed, sheet } = useSet();
  if (!now) return <Page title="Notifications">{retry ?? <Skeleton words="Reading your computer's settings…" />}</Page>;
  const W = GENERAL_WORDS;
  const mac = isMac();
  return (
    <Page title="Notifications" line="When your computer notifies you, and the sound it plays.">
      {retry}
      <Section title="Alerts">
        <Row label={W.notifyFinished.label} line={W.notifyFinished.description} error={failed.notify_finished}>
          <Choice label={W.notifyFinished.label} value={now.notify_finished} options={NOTIFY_FINISHED} onChange={(v) => set("notify_finished", W.notifyFinished.label, v, labelOf(NOTIFY_FINISHED, v))} />
        </Row>
        <Row label={W.needsYou.label} line={W.needsYou.description} error={failed.notify_needs_you}>
          <Toggle label={W.needsYou.label} on={now.notify_needs_you} onChange={(on) => set("notify_needs_you", W.needsYou.label, String(on), onOff(on))} />
        </Row>
      </Section>
      <Section title="Sound">
        <Row label="Play a sound" line={mac ? "The sound below with each notification" : "The system's notification sound with each notification"} error={failed.sound}>
          <Toggle label="Play a sound" on={now.sound} onChange={(on) => set("sound", "Play a sound", String(on), onOff(on))} />
        </Row>
        {mac ? (
          <Row label="Sound" line="One of macOS's own, or a sound file of yours" error={failed.notice_sound}>
            <Choice
              label="Sound"
              value={now.notice_sound}
              disabled={!now.sound}
              options={[...NOTICE_SOUNDS.map((value) => ({ value, label: value })), ...(now.notice_sound === "file" ? [{ value: "file" as const, label: "Your file" }] : [])]}
              onChange={(v) => set("notice_sound", "Sound", v, v)}
            />
          </Row>
        ) : null}
      </Section>
      {sheet}
    </Page>
  );
}

/** Permissions (formerly Configuration), matching desktop's settings/configuration.tsx. */
export function Permissions() {
  const { now, retry } = useSettings();
  const { ask, set, failed, sheet } = useSet();
  if (!now) return <Page title="Permissions">{retry ?? <Skeleton words="Reading your computer's settings…" />}</Page>;
  const W = CONFIGURATION_WORDS;
  const levels = LEVEL_WORDS.map((each) => ({ value: each.level, label: each.label, hint: each.detail }));
  return (
    <Page title="Permissions" line={CONFIGURATION_LINE} hero={{ art: <ShieldTerminal width={44} height={44} color={color.foreground} /> }}>
      {retry}
      <Section>
        <Row label={W.permission.label} line={W.permission.description} error={failed.default_level}>
          <Choice label={W.permission.label} value={now.default_level} options={levels} onChange={(v) => (v === "full" ? ask("default_level", { ...change(W.permission.label, labelOf(levels, v), ["settings", "default_level", v], FULL_ACCESS_WORDS.body), ...FULL_ACCESS, shown: "", note: "New chats start at Full access. Change it back here any time." }, keepSettings(macNow(), true)) : set("default_level", W.permission.label, v, labelOf(levels, v)))} />
        </Row>
        <Row label={W.account_connectors.label} line={W.account_connectors.description} error={failed.account_connectors}>
          <Toggle label={W.account_connectors.label} on={now.account_connectors} onChange={(on) => set("account_connectors", W.account_connectors.label, String(on), onOff(on))} />
        </Row>
      </Section>
      <Section title={W.memory.section} aside={AGENTS_START_LINE}>
        {(["global_rules", "project_rules", "memory", "user_hooks"] as const).map((key) => (
          <Row key={key} label={W[key].label} line={W[key].description} error={failed[key]}>
            <Toggle label={W[key].label} on={now[key]} onChange={(on) => set(key, W[key].label, String(on), onOff(on))} />
          </Row>
        ))}
      </Section>
      {sheet}
    </Page>
  );
}

/** Git: how Brigadier and its agents write commit messages and pull requests, and name new branches. */
export function Git() {
  const { now, retry } = useSettings();
  const git = useSet();
  const { run } = forMac();
  const [writer, setWriter] = useState<{ backend: string; model: string } | null | undefined>(undefined);
  const [groups, setGroups] = useState<ModelGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { ask, failed, sheet } = useChanges();
  const readWriter = () => {
    setError(null);
    void run(["profile"]).then((reply) => (reply.ok ? setWriter(reply.git_writer ?? null) : setError(refusal(reply))));
    void run(["models"]).then((reply) => (reply.ok ? setGroups(asGroups(reply.groups)) : setError(refusal(reply))));
  };
  useEffect(readWriter, []);
  const models = (groups ?? []).filter((group) => !group.unavailable).flatMap((group) => group.models.filter((m) => !m.legacy).map((model) => ({ value: `${group.provider}/${model.id}`, label: `${model.name} · ${group.short ?? group.label}` })));
  const value = writer ? `${writer.backend}/${writer.model}` : "";
  const writerAvailable = !writer || models.some((each) => each.value === value);
  const writerLine = writer && !writerAvailable && groups ? "Not available now, so the chat's own agent writes them on its light model" : GIT_ROWS.writer.description;
  const commitStyles = GIT_STYLES("commits");
  const prStyles = GIT_STYLES("pull requests");
  return (
    <Page title="Git" line="How Brigadier and its agents write commit messages and pull requests, and name new branches.">
      {retry}
      <Section title="Messages">
        <Row
          label={GIT_ROWS.writer.label}
          line={writerLine}
          error={failed.writer ?? error}
          below={error ? <View style={{ alignSelf: "flex-start" }}><DialogButton title="Try again" variant="soft" size="sm" onPress={readWriter} /></View> : undefined}
        >
          {(writer !== undefined && groups) || error ? (
            <Choice
              label={GIT_ROWS.writer.label}
              value={value}
              disabled={writer === undefined || models.length === 0}
              options={models.some((each) => each.value === value) ? models : [{ value, label: writer?.model ?? (writer === undefined || !groups ? "Not read" : models.length ? "Automatic" : "No models yet") }, ...models]}
              onChange={(key) => {
                const at = key.indexOf("/");
                if (at < 0) return;
                const next = { backend: key.slice(0, at), model: key.slice(at + 1) };
                ask("writer", change(GIT_ROWS.writer.label, models.find((each) => each.value === key)?.label ?? key, ["profile", "--git-writer", JSON.stringify(next)]), (reply) => setWriter(reply.git_writer ?? next), () => shown(macNow(), "writer", () => writer, setWriter, next));
              }}
            />
          ) : null}
        </Row>
        {now ? (
          <>
            <Row label={GIT_ROWS.commitRules.label} line={GIT_ROWS.commitRules.description} error={git.failed.commit_rules}>
              <Toggle label={GIT_ROWS.commitRules.label} on={now.commit_rules} onChange={(v) => git.set("commit_rules", GIT_ROWS.commitRules.label, String(v), onOff(v))} />
            </Row>
            <Row label={GIT_ROWS.commitStyle.label} line={GIT_ROWS.commitStyle.description} error={git.failed.commit_style}>
              <Choice label={GIT_ROWS.commitStyle.label} value={now.commit_style} options={commitStyles} onChange={(v) => git.set("commit_style", GIT_ROWS.commitStyle.label, v, labelOf(commitStyles, v))} />
            </Row>
            {now.commit_style === "custom" ? (
              <TextSetting label={GIT_ROWS.commitInstructions.label} line={GIT_ROWS.commitInstructions.description} multiline value={now.commit_instructions} error={git.failed.commit_instructions} onSave={(v) => git.set("commit_instructions", GIT_ROWS.commitInstructions.label, v, v)} />
            ) : null}
            <Row label={GIT_ROWS.omitAiCoauthors.label} line={GIT_ROWS.omitAiCoauthors.description} error={git.failed.omit_ai_coauthors}>
              <Toggle label={GIT_ROWS.omitAiCoauthors.label} on={now.omit_ai_coauthors} onChange={(v) => git.set("omit_ai_coauthors", GIT_ROWS.omitAiCoauthors.label, String(v), onOff(v))} />
            </Row>
            <Row label={GIT_ROWS.prStyle.label} line={GIT_ROWS.prStyle.description} error={git.failed.pr_style}>
              <Choice label={GIT_ROWS.prStyle.label} value={now.pr_style} options={prStyles} onChange={(v) => git.set("pr_style", GIT_ROWS.prStyle.label, v, labelOf(prStyles, v))} />
            </Row>
            {now.pr_style === "custom" ? (
              <TextSetting label={GIT_ROWS.prInstructions.label} line={GIT_ROWS.prInstructions.description} multiline value={now.pr_instructions} error={git.failed.pr_instructions} onSave={(v) => git.set("pr_instructions", GIT_ROWS.prInstructions.label, v, v)} />
            ) : null}
          </>
        ) : null}
      </Section>
      {now ? (
        <Section title={GIT_ROWS.branchPrefix.section}>
          <TextSetting label={GIT_ROWS.branchPrefix.label} line={GIT_ROWS.branchPrefix.description} placeholder="No prefix" value={now.branch_prefix} error={git.failed.branch_prefix} onSave={(v) => git.set("branch_prefix", GIT_ROWS.branchPrefix.label, v.trim(), v.trim() || "No prefix")} />
        </Section>
      ) : retry ? null : <Skeleton words="Reading your computer's settings…" />}
      {sheet}{git.sheet}
    </Page>
  );
}

/** Computer use: on or off, macOS permissions (on macOS), and Options (cursor & browser). */
export function ComputerUse() {
  const { now, retry, reload } = useSettings();
  const { run } = forMac();
  const pk = macNow();
  const { ask, set, failed, sheet } = useSet();
  const [statusError, setStatusError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ on: boolean; accessibility: string; screenRecording: string; helper?: string; error?: string } | null>(null);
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
  const mac = isMac();
  const W = mac ? COMPUTER_USE_ROWS : WINDOWS_COMPUTER_USE_ROWS;
  const state = (s: string) => (s === "granted" ? COMPUTER_USE_WORDS.allowed : s === "notGranted" ? "Not allowed: allow it on your computer" : "Unknown");
  const tone = (s: string): "ready" | "needs" | "off" => (s === "granted" ? "ready" : s === "notGranted" ? "needs" : "off");
  const helperWords = !status.on ? "Off" : status.helper === "downloading" ? COMPUTER_USE_WORDS.downloading : status.helper === "starting" ? COMPUTER_USE_WORDS.starting : status.helper === "absent" ? COMPUTER_USE_WORDS.absent : status.helper === "failed" ? (status.error || "Failed to start") : "On";
  const helperTone: "ready" | "needs" | "off" = !status.on ? "off" : status.helper === "failed" || status.helper === "absent" ? "needs" : "ready";
  return (
    <Page title="Computer use" hero={{ art: <Cursor width={44} height={44} color={color.foreground} />, live: <Live center tone={helperTone} words={helperWords} /> }}>
      {retry}{statusRetry}
      <Section title={W.enable.section}>
        <Row label={W.enable.label} line={W.enable.description} error={failed.computer}>
          <Toggle label={W.enable.label} on={status.on} onChange={(on) => ask("computer", change(W.enable.label, on ? "On" : "Off", ["computer", on ? "on" : "off"], on && mac ? "macOS asks for its permissions on your Mac, where you answer." : undefined), read)} />
        </Row>
        {mac ? (
          <>
            <Row label={COMPUTER_USE_ROWS.accessibility.label} line={COMPUTER_USE_ROWS.accessibility.description} below={<Live tone={tone(status.accessibility)} words={state(status.accessibility)} />} />
            <Row label={COMPUTER_USE_ROWS.screenRecording.label} line={COMPUTER_USE_ROWS.screenRecording.description} below={<Live tone={tone(status.screenRecording)} words={state(status.screenRecording)} />} />
          </>
        ) : null}
      </Section>
      <Section title={W.cursor.section}>
        <Row label={W.cursor.label} line={W.cursor.description} error={failed.computer_cursor}>
          <Toggle label={W.cursor.label} on={now.computer_cursor} onChange={(on) => set("computer_cursor", W.cursor.label, String(on), on ? "On" : "Off")} />
        </Row>
        <Row label={W.browser.label} line={mac ? COMPUTER_USE_WORDS.importOnMac : "Import your sign-ins on your computer, in Settings › Browser."} />
      </Section>
      {sheet}
    </Page>
  );
}

/** Browser: where links open and idle agent tab cleanup. Profiles and browsing data stay on the computer. */
export function Browser() {
  const { now, retry } = useSettings();
  const { set, failed, sheet } = useSet();
  if (!now) return <Page title="Browser">{retry ?? <Skeleton words="Reading your computer's settings…" />}</Page>;
  const row = (key: "web_links_in" | "local_links_in" | "agent_browser", words: { label: string; description: string }) => (
    <Row label={words.label} line={words.description} error={failed[key]}>
      <Choice label={words.label} value={now[key]} options={LINK_TARGETS} onChange={(v) => set(key, words.label, v, labelOf(LINK_TARGETS, v))} />
    </Row>
  );
  return (
    <Page title="Browser" line="The built-in browser, where links open, and what it keeps.">
      {retry}
      <Section title={BROWSER_ROWS.webLinks.section}>
        {row("web_links_in", BROWSER_ROWS.webLinks)}
        {row("local_links_in", BROWSER_ROWS.localLinks)}
        {row("agent_browser", BROWSER_ROWS.agentBrowser)}
        <Row label={BROWSER_ROWS.agentTabCleanup.label} line={BROWSER_ROWS.agentTabCleanup.description} error={failed.agent_tab_cleanup_mins}>
          <Choice label={BROWSER_ROWS.agentTabCleanup.label} value={now.agent_tab_cleanup_mins ?? "0"} options={AGENT_TAB_CLEANUP} onChange={(v) => set("agent_tab_cleanup_mins", BROWSER_ROWS.agentTabCleanup.label, v, labelOf(AGENT_TAB_CLEANUP, v))} />
        </Row>
      </Section>
      {sheet}
    </Page>
  );
}

/** Brigadier Vault: remote controls for Vault enablement and agent sign-in policy. */
export function Vault() {
  const { now, retry } = useSettings();
  const { set, failed, sheet } = useSet();
  if (!now) return <Page title="Brigadier Vault">{retry ?? <Skeleton words="Reading your computer's settings…" />}</Page>;
  return (
    <Page title="Brigadier Vault" line={VAULT_ROWS.use.description} hero={{ art: <Key width={44} height={44} color={color.foreground} /> }}>
      {retry}
      <Section title={VAULT_ROWS.use.section} aside="Saved logins, import/export, and active site grants stay on your computer.">
        <Row label={VAULT_ROWS.use.label} line={VAULT_ROWS.use.description} error={failed.vault_enabled}>
          <Toggle label={VAULT_ROWS.use.label} on={now.vault_enabled} onChange={(on) => set("vault_enabled", VAULT_ROWS.use.label, String(on), onOff(on))} />
        </Row>
      </Section>
      {now.vault_enabled ? (
        <Section title={VAULT_ROWS.agentAccess.section}>
          <Row label={VAULT_ROWS.agentAccess.label} line={VAULT_ROWS.agentAccess.description} error={failed.vault_agent_access}>
            <Choice label={VAULT_ROWS.agentAccess.label} value={now.vault_agent_access} options={VAULT_AGENT_ACCESS} onChange={(v) => set("vault_agent_access", VAULT_ROWS.agentAccess.label, v, labelOf(VAULT_AGENT_ACCESS, v))} />
          </Row>
        </Section>
      ) : null}
      {sheet}
    </Page>
  );
}
