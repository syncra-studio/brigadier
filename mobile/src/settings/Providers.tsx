// Settings › Providers, as the desktop's accounts/providers.tsx and agent-page.tsx draw it: the fallback switches, the
// agents set up (each opens its page: on or off, its install, program and sign-in, its accounts with their usage, its
// models), and those not set up with Set up. Read again every two seconds while one of its runs goes on the Mac.
import { askText } from "../ask";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { type Agent as AgentRow, AT_LIMIT, type AtLimit, atLimit, atLimitArgs, inUseOf, OVERVIEW_ROWS, type SwitchAgent, standing, stateOf, SWITCH_ASKS, tightest, versionText } from "../../../app/shared/accounts";
import { store } from "../../../app/shared/store";
import { Reload } from "../../../app/ui/src/icons/review";
import { DialogButton } from "../Button";
import { ProviderMark } from "../compose/KindIcons";
import { cached as onDevice, keep as cache } from "../cache";
import { forMac } from "../compose/state";
import { macNow } from "../link";
import { computers } from "../mac/mac";
import { StateDot } from "../StateDot";
import { Live } from "../kit";
import { Skeleton } from "../Loader";
import { color, space } from "../theme";
import { Accounts } from "./Accounts";
import { Chevron, Choice, Page, Row, Section, shown, st, Toggle, UsageText, useChanges } from "./parts";
import { change, keepSettings, keptOf, onOff, readOrder, RECHECK_MS, settings } from "./state";
import { SetupBlock, setupArgs } from "./Setup";
import type { Go } from "./Settings";

type Read = { agents: AgentRow[] | null; accounts: SwitchAgent[]; atLimit: AtLimit; error: string | null };
const NONE: Read = { agents: null, accounts: [], atLimit: "wait", error: null };
const read = store<Read>(NONE);
/** Each computer's last read, on the device, so Providers opens on it at once and checks again in place [D87, D98]. */
const keep = (pk: string, next: Read) => {
  if (macNow() !== pk) return;
  cache(pk, "providers", { ...next, error: null });
  read.set(next);
};

/** Fallback's Switch shown at once, a read of the accounts asked before never putting it back, as `shown` [D98]. */
const showAtLimit = (value: AtLimit) => () => {
  const pk = macNow();
  readOrder(pk, "accounts")();
  return shown(pk, "atLimit", () => read.get().atLimit, (to) => read.set({ ...read.get(), atLimit: to }), value);
};
/** Agent `name`'s `field` shown at once, as `shown`. */
const showAgent = <K extends "enabled" | "models_off">(name: string, field: K, value: AgentRow[K]) => () => {
  const pk = macNow();
  readOrder(pk, "agents")();
  const agent = () => read.get().agents?.find((each) => each.name === name);
  return shown(pk, `agent:${name}:${field}`, () => agent()?.[field], (to) => read.set({ ...read.get(), agents: read.get().agents?.map((each) => (each.name === name ? { ...each, [field]: to } : each)) ?? null }), value);
};
/** The agents and accounts last read, as Settings' home shows how each stands [D122]. */
export const useProviders = () => useSyncExternalStore(read.subscribe, read.get);

/** As Settings opens, what the computer in front last said: nothing of one Mac is shown, or acted on, as another's. */
export function forget() {
  // A record from before the fallback's three choices kept `switchAgents` [session-design-research D100].
  const kept = onDevice<Read & { switchAgents?: boolean }>(macNow(), "providers");
  read.set(kept ? { ...kept, atLimit: kept.atLimit ?? atLimit(kept.switchAgents) } : NONE);
  settings.set(keptOf(macNow()));
}

/** The agents and their accounts from the Mac: `agents` (saved checks first, or one agent's), and `accounts`. */
export function reload(run: ReturnType<typeof forMac>["run"], name?: string, cached = false, pk = macNow()) {
  if (macNow() !== pk) return;
  const agentsCurrent = readOrder(pk, "agents");
  const accountsCurrent = readOrder(pk, "accounts");
  keep(pk, { ...read.get(), error: null });
  void run(cached ? ["agents", "--cached"] : name ? ["agents", name] : ["agents"]).then((reply) => {
    if (!agentsCurrent()) return;
    if (!reply.ok || !Array.isArray(reply.agents)) return keep(pk, { ...read.get(), error: reply.message ?? reply.error ?? "Couldn't read your agents" });
    const fresh = reply.agents as AgentRow[];
    const had = read.get().agents ?? [];
    keep(pk, { ...read.get(), agents: name ? [...had.map((each) => fresh.find((one) => one.name === each.name) ?? each), ...fresh.filter((one) => !had.some((each) => each.name === one.name))] : fresh });
  });
  void run(cached ? ["accounts", "--cached"] : ["accounts"]).then((reply) => cached && reply.error === "Not from the phone" ? run(["accounts"]) : reply).then((reply) => {
    if (!accountsCurrent()) return;
    if (!reply.ok || !Array.isArray(reply.agents)) return keep(pk, { ...read.get(), error: reply.message ?? reply.error ?? "Couldn't read your accounts" });
    keep(pk, { ...read.get(), accounts: reply.agents, atLimit: atLimit(reply.switch_agents, reply.switch_accounts) });
  });
}

/** The Mac's agents, read when a page opens and again while a run of theirs goes. */
function useAgents(name?: string) {
  const pk = macNow();
  const { run } = forMac(pk);
  const now = useSyncExternalStore(read.subscribe, read.get);
  // Opening shows what the Mac keeps current, read again each time it says it changed; only the page's refresh checks now [D213].
  const stamp = useSyncExternalStore(computers.subscribe, computers.get)[pk]?.usage;
  const again = (cached = false) => {
    reload(run, name, cached, pk);
    if (keptOf(pk)) return;
    const keepReply = keepSettings(pk);
    void run(["settings"]).then((reply) => keepReply(reply) && !reply.ok && keep(pk, { ...read.get(), error: reply.message ?? reply.error }));
  };
  // A Mac whose daemon sends no stamp keeps nothing current: checked on opening and every five minutes, as before.
  const kept = stamp !== undefined;
  useEffect(() => again(kept), [name, pk]);
  useEffect(() => {
    if (kept) return reload(run, name, true, pk);
    const every = setInterval(() => reload(run, name, false, pk), 5 * 60_000);
    return () => clearInterval(every);
  }, [stamp, name, pk]);
  const running = (now.agents ?? []).some((each) => each.setup?.running) || now.accounts.some((each) => each.accounts?.list.some((account) => account.sign_in?.running));
  useEffect(() => {
    if (!running) return;
    const again = setInterval(() => reload(run, name, false, pk), RECHECK_MS);
    return () => clearInterval(again);
  }, [running, name, pk]);
  return { ...now, reload: () => again() };
}

export function Providers({ go }: { go: Go }) {
  const { agents, accounts, atLimit: value, error, reload: again } = useAgents();
  const now = useSyncExternalStore(settings.subscribe, settings.get);
  const changes = useChanges();
  const { ask, failed, sheet } = changes;
  const list = agents ?? [];
  const setUp = list.filter((each) => stateOf(each) !== "install");
  const notSetUp = list.filter((each) => stateOf(each) === "install" && each.install);
  const others = (name?: string) => setUp.filter((each) => each.name !== name && each.enabled).map((each) => each.label);
  return (
    // Every agent's mark in the pairing stills' card, those not set up faint [D122].
    <Page title="Providers" line="The coding agents Brigadier runs, the accounts you use with them, and which models do what." hero={list.length ? { art: <View style={look.marks}>{list.map((each) => <View key={each.name} style={stateOf(each) === "install" && { opacity: 0.35 }}><ProviderMark mark={each.mark} size={40} /></View>)}</View> } : {}} actions={<DialogButton title="Check again" Icon={Reload} variant="soft" size="sm" onPress={again} />}>
      {error ? <Row label={error}><DialogButton title="Try again" variant="soft" size="sm" onPress={again} /></Row> : null}
      <Section title="Fallback">
        {/* The desktop's one choice for it [D53]: Switch asks first and leaves carry-on as it was. */}
        {!now ? <Checking /> : (
          <Row label={AT_LIMIT.label} line={AT_LIMIT.description} error={failed.agents}>
            <Choice
              label={AT_LIMIT.label}
              value={value}
              options={(["wait", "accounts", "switch"] as const).map((value) => ({ value, ...AT_LIMIT.options[value] }))}
              onChange={(next) => {
                if (next === "switch") return ask("agents", { title: SWITCH_ASKS.agentsTitle, body: SWITCH_ASKS.agents(others()), shown: `${AT_LIMIT.label}: ${AT_LIMIT.options.switch.label}`, args: atLimitArgs("switch"), confirm: "Turn on" }, again);
                ask("agents", change(AT_LIMIT.label, AT_LIMIT.options[next].label, atLimitArgs(next)), again, showAtLimit(next));
              }}
            />
          </Row>
        )}
      </Section>
      <Section title="Agents">
        {agents === null ? <Checking /> : setUp.length === 0 ? <Row label="No agent is installed yet." /> : null}
        {setUp.map((agent) => {
          const mine = accounts.find((each) => each.name === agent.name);
          const { tone, line } = standing(agent, mine);
          const inUse = inUseOf(mine);
          const limit = inUse?.check.signed_in ? tightest(inUse.check.usage ?? []) : null;
          // One row an agent: its mark, its name, how it stands, its usage; on or off is on its own page [D87].
          return (
            <Pressable key={agent.name} accessibilityRole="button" accessibilityLabel={`${agent.label}, ${agent.enabled ? line : "Off"}`} onPress={() => go({ page: "agent", name: agent.name })} style={({ pressed }) => pressed && st.pressed}>
              <Row
                label={agent.label}
                icon={<View style={[st.tile, { backgroundColor: color.fill }]}><ProviderMark mark={agent.mark} size={18} /></View>}
                error={failed[agent.name]}
                below={
                  <>
                    <View style={look.line}>
                      <StateDot tone={agent.enabled ? tone : "off"} />
                      <Text style={[st.rowLine, { flex: 1 }]}>{agent.enabled ? line : "Off"}</Text>
                    </View>
                    {agent.enabled && limit ? <UsageText limit={limit} suffix=" · in use" /> : null}
                  </>
                }
              >
                <Chevron />
              </Row>
            </Pressable>
          );
        })}
      </Section>
      {notSetUp.length > 0 && (
        <Section title="Not set up" aside={OVERVIEW_ROWS.notSetUp}>
          {notSetUp.map((agent) => (
            <Row key={agent.name} label={agent.label} line="Not installed" below={<SetupBlock agent={agent} run={agent.setup} changes={changes} onChanged={again} />}>
              <DialogButton title="Set up" variant="soft" size="sm" disabled={agent.setup?.running} onPress={() => ask(`setup:${agent.name}`, { title: `Install ${agent.label} on your computer?`, body: `Its own installer runs on your computer.`, shown: agent.label, args: setupArgs(agent.name, "install") }, again)} />
            </Row>
          ))}
        </Section>
      )}
      {sheet}
    </Page>
  );
}

/** An agent's page. */
export function Agent({ name }: { name: string }) {
  const { agents, accounts, error, reload: again } = useAgents(name);
  const changes = useChanges();
  const { ask, failed, sheet } = changes;
  const agent = agents?.find((each) => each.name === name);
  if (!agent) return <Page title={name} line={error ?? undefined}>{error ? <DialogButton title="Try again" variant="soft" size="sm" onPress={again} /> : <Skeleton words="Checking your computer…" />}</Page>;
  const mine = accounts.find((each) => each.name === name);
  const { tone, line } = standing(agent, mine, true);
  const run = agent.setup;
  const state = stateOf(agent);
  const action: { title: string; does: "install" | "sign-in" | "update" } | null =
    state === "install" ? { title: "Install", does: "install" } : (state === "signIn" || run?.action === "sign-in") && agent.sign_in ? { title: agent.sign_in, does: "sign-in" } : agent.update && agent.outdated ? { title: "Update", does: "update" } : null;
  const version = !agent.path ? "Not installed" : [versionText(agent), agent.outdated && agent.latest ? `v${agent.latest} is out` : "up to date"].filter(Boolean).join(" · ");
  const begin = (does: "install" | "sign-in" | "update", title: string) =>
    ask(`setup:${name}`, { title: `${title} on your computer?`, body: does === "sign-in" ? `${agent.label}'s sign-in opens on your computer; where it gives a code, it shows here.` : `${agent.label}'s own ${does === "install" ? "installer" : "updater"} runs on your computer.`, shown: agent.label, args: setupArgs(name, does) }, again);
  // A program the Mac will run for this agent: its whole path, as typed.
  const changePath = () =>
    askText(`Run ${agent.label} from another program`, agent.path ?? "", { message: "Its full path on your computer." }).then((path) => {
      if (path === null) return;
      if (path?.trim()) ask("path", { title: `Run ${agent.label} from this program?`, body: `Your computer runs it with --version to check it is ${agent.label}, then for every ${agent.label} session.`, shown: path.trim(), args: ["settings", "agent-path", name, path.trim()] }, again);
    });
  const models = (agent.models ?? []).filter((each) => !each.legacy);
  return (
    // Its mark, name and how it stands in the pairing stills' card, Check again under them [D122].
    <Page title={agent.label} line={error ?? undefined} hero={{ art: <ProviderMark mark={agent.mark} size={56} />, title: agent.label, live: <Live center tone={tone} words={line} /> }} actions={<DialogButton title="Check again" Icon={Reload} variant="soft" size="sm" onPress={again} />}>
      <Section>
        <Row label="Enabled" error={failed.enabled} below={<View style={look.line}><ProviderMark mark={agent.mark} /><StateDot tone={tone} /><Text style={st.rowLine}>{agent.label}</Text></View>}>
          <Toggle label={`Use ${agent.label}`} on={agent.enabled} onChange={(on) => ask("enabled", change(`Use ${agent.label}`, onOff(on), ["settings", "agent", name, on ? "on" : "off"]), again, showAgent(name, "enabled", on))} />
        </Row>
      </Section>
      <Section title="Installation">
        <Row label={agent.label} line={version} below={run?.action !== "sign-in" || mine?.accounts ? <SetupBlock agent={agent} run={run} changes={changes} onChanged={again} onRetry={run ? () => begin(run.action, "Try again") : undefined} /> : null}>
          {action && !run?.running ? <DialogButton title={action.title} variant="soft" size="sm" onPress={() => begin(action.does, action.title)} /> : null}
        </Row>
        {agent.path ? (
          <Row label="Location" error={failed.path} below={<Text selectable style={st.mono}>{agent.path}</Text>}>
            <DialogButton title="Change" variant="soft" size="sm" onPress={changePath} />
          </Row>
        ) : null}
      </Section>
      <Accounts agent={agent} mine={mine} changes={changes} onChanged={again} onSignIn={() => begin("sign-in", agent.sign_in ?? "Sign in")} />
      {agent.enabled && models.length > 0 && (
        <Section title="Models" aside={`${models.filter((each) => !agent.models_off.includes(each.id)).length} on`}>
          {models.map((model) => (
            <Row key={model.id} label={model.name ?? model.id} line={model.id} error={failed[`model:${model.id}`]}>
              <Toggle label={model.name ?? model.id} on={!agent.models_off.includes(model.id)} onChange={(on) => ask(`model:${model.id}`, change(`${agent.label} model ${model.name ?? model.id}`, onOff(on), ["settings", "model", name, model.id, on ? "on" : "off"]), again, showAgent(name, "models_off", on ? agent.models_off.filter((each) => each !== model.id) : [...agent.models_off, model.id]))} />
            </Row>
          ))}
        </Section>
      )}
      {sheet}
    </Page>
  );
}

/** A first read still on its way: soft bars, not an empty page [B10]. */
const Checking = () => <Skeleton rows={1} words="Checking your computer…" />;

const look = { line: { flexDirection: "row", alignItems: "center", gap: space(2) }, marks: { flexDirection: "row", gap: space(5) } } as const;
