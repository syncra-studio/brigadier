// The session's model pill and its sheet, as the desktop's session/model.tsx, model-picker.tsx and model-columns.tsx:
// the session's own agent's models, and the other agents set up on the Mac, whose model asks "Switch to X?" with Face
// ID first (switch-agent.tsx, rows.rs `set`); a worker's shown but fixed [D293].
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { asGroups, choiceOf, effortOf, favorites, isOld as old, loadModels, loginOf, type Model, type ModelChoice, type ModelGroup, type ModelRow, modelScope, setArgs, star } from "../../../app/shared/session/model";
import { failure } from "../../../app/shared/session/run";
import { Bolt, Check, ChevronDown, ChevronUp, MagnifyingGlassSmSearch, Star, StarFilled } from "../../../app/ui/src/icons";
import { haptic } from "../haptics";
import { Card, Input } from "../kit";
import { InView, Sheet as Frame } from "../sheets/Sheet";
import { group as g } from "../sheets/group";
import { color, opacity, space, spacing, text, touch } from "../theme";
import { cached, keep, readOrder } from "../cache";
import { macNow } from "../link";
import { Spinning } from "../Loader";
import { ProviderMark } from "./KindIcons";
import { fuzzyMatch, MatchedText } from "./Menus";
import { filled, Pill } from "./Pill";
import type { Runner } from "../../../app/shared/session/run";
import { forMac, newId } from "./state";
import { afterTurn, effortLabel, MODEL_WORDS, noFast, noMatch, notSetUp, showOlder, switchAsk } from "../../../app/shared/session/composer";
import { Confirm } from "../act/Confirm";
import { accountChoices, maskEmails, type SwitchAgent } from "../../../app/shared/accounts";
import type { Connections } from "../../../app/shared/words";
import { refusal } from "../powers/powers";
import { store } from "../../../app/shared/store";

/** Opens the open chat's model sheet: its /model, /effort and /fast [D54]. */
export const askModel = store(0);

// The Mac answers `models --fresh` at most once a minute for each phone.
let freshAt = 0;

/** A runner that fails on a refusal, as loadModels wants. */
const strict = (run: Runner) => (args: string[]) => run(args).then((reply) => (reply.ok ? reply : Promise.reject(failure(reply))));

/** The cached list is ready before a model picker opens after sign-in. */
export function warmModels(pk: string) {
  const { run, models } = forMac(pk);
  const current = readOrder(pk, "models", false);
  void run(["models"]).then((reply) => {
    if (!reply.ok || !current()) return;
    const groups = asGroups(reply.groups);
    models.keep(groups);
    keep(pk, "models", groups);
  });
}

/** The pill in the footer, and "‹Agent› after this turn" while another agent waits for the turn's end [D98]. */
export function ModelPill({ id, row, connected, open: opened = false }: { id: string; row: ModelRow | undefined; connected: boolean; /** Open at first (a sample screen). */ open?: boolean }) {
  const { models: lists, run } = forMac();
  const pk = macNow();
  const scope = modelScope(id, row);
  const [listed, setListed] = useState<{ scope: string; groups: ModelGroup[] } | null>(null);
  const ownGroups = listed?.scope === scope ? listed.groups : null;
  // The composer's image and Auto checks read this chat's own list.
  if (ownGroups) lists.keep(ownGroups, scope);
  const groups = ownGroups ?? lists.last() ?? cached<ModelGroup[]>(pk, "models");
  const [pending, setPending] = useState<{ op: string; choice: ModelChoice; account?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(opened);
  // Another agent's model, waiting on its confirm, as the desktop asks.
  const [switching, setSwitching] = useState<{ op: string; choice: ModelChoice; account?: string; connections?: Connections } | null>(null);
  // The chat's agent's logins on the Mac, read as the sheet opens [D226].
  const [accounts, setAccounts] = useState<SwitchAgent[] | null>(null);
  // A login's look on its way: said, so a slow one isn't a lost tap.
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!connected) return;
    let live = true;
    void run(["models", "--session", id]).then((reply) => {
      if (!live) return;
      if (reply.ok) setListed({ scope, groups: asGroups(reply.groups) });
      else setError(failure(reply));
    });
    return () => { live = false; };
  }, [scope, connected]);
  // Settled once Rust's row has taken it.
  if (pending && row?.setup_op === pending.op) setPending(null);
  const value = pending?.choice ?? choiceOf(row);
  // The chat's /model, /effort or /fast opens the sheet where it can open; registered before any return, as hooks must be.
  const opener = useRef<(() => void) | null>(null);
  // The newest pick's look; an older one's late reply is dropped.
  const looked = useRef(0);
  useEffect(() => {
    const off = askModel.subscribe(() => opener.current?.());
    return () => void off();
  }, []);
  opener.current = null;
  if (!value) return null;

  const show = () => {
    setOpen(true);
    void run(["accounts", "--cached"]).then((reply) => (reply.error === "Not from the phone" ? run(["accounts"]) : reply)).then((reply) => reply.ok && setAccounts(reply.agents ?? []));
    if (Date.now() - freshAt < 60_000) return;
    freshAt = Date.now();
    loadModels(strict(run), id, {
      list: (list, fresh) => {
        if (fresh) setListed((now) => now?.scope === scope ? { scope, groups: list } : now);
      },
      failed: (cause) => setError(String(cause)),
    });
  };
  /** Another login of the chat's agent: what its connections change, then "Switch to X?" signed, as another agent [D225, D226]. */
  const pickLogin = (account: string) => {
    const op = newId();
    const mine = ++looked.current;
    setOpen(false);
    setChecking(true);
    void run(setArgs(id, value, op, account, true)).then((reply) => {
      if (mine !== looked.current) return;
      setChecking(false);
      if (reply.ok) setSwitching({ op, choice: reply.choice ?? value, account, connections: reply.connections });
      else setError(failure(reply));
    });
  };
  const change = (choice: ModelChoice) => {
    looked.current++;
    setChecking(false);
    const op = newId();
    if (choice.provider !== row?.backend) return (setOpen(false), setSwitching({ op, choice }));
    setPending({ op, choice });
    setError(null);
    void run(setArgs(id, choice, op)).then((reply) => {
      if (reply.ok) return;
      // Only this pick's refusal undoes it; a newer pick stands.
      setPending((now) => (now?.op === op ? null : now));
      setError(failure(reply));
    });
  };
  if (connected && ownGroups && !row?.worker) opener.current = show;
  const picked = row?.picked;
  const group = groups?.find((each) => each.provider === value.provider);
  const model = group?.models.find((each) => each.id === value.model);
  // The chat's login, as its CLI reports it and half hidden, is in the sheet, never on the pill [D127, D129, D133].
  const login = row?.account_label ? maskEmails(row.account_label) : undefined;
  const own = accounts?.find((each) => each.name === row?.backend && each.accounts);
  // While no other agent is picked; one login, it's only named [D127, D133].
  const logins = own && !(picked && picked.backend !== row?.backend) ? accountChoices(own) : [];
  const loginName = (account: string) => `${logins.find((each) => each.value === account)?.label ?? login ?? ""} (${groups?.find((each) => each.provider === row?.backend)?.label ?? row?.backend})`;
  const modelName = model?.name ?? value.model;
  const effort = value.effort ? effortLabel(value.effort) : model && model.efforts.length > 0 ? MODEL_WORDS.defaultEffort : null;
  const fast = value.fast === true && Boolean(model?.fast);
  return (
    <>
      {connected && !ownGroups && !error ? <Spinning words="Loading models…" /> : null}
      {error ? <Text style={st.error} numberOfLines={2}>{error}</Text> : null}
      {checking ? <Text style={st.muted} numberOfLines={1}>{MODEL_WORDS.checking}</Text> : null}
      {picked && row?.running ? <Text style={st.muted} numberOfLines={1}>{afterTurn(picked.account != null && picked.backend === row.backend ? loginName(picked.account) : (groups?.find((group) => group.provider === picked.backend)?.label ?? picked.backend))}</Text> : null}
      <Pill label={`Model: ${modelName}${fast ? ", Fast" : ""}${effort ? `, ${effort}` : ""}`} open={open} disabled={!connected || !ownGroups || Boolean(row?.worker)} onPress={show} style={st.pill}>
        <ProviderMark mark={groups?.find((group) => group.provider === value.provider)?.mark} />
        <Text style={st.pillText} numberOfLines={1}>{modelName}</Text>
        {fast ? <Bolt width={13} height={13} color={color.glyph5} /> : null}
        {effort ? <Text style={st.effort} numberOfLines={1}>{effort}</Text> : null}
      </Pill>
      {open && ownGroups ? <Sheet groups={ownGroups} own={row?.backend} login={login} logins={logins.length > 1 ? logins : []} on={pending?.account ?? loginOf(row)} onLogin={pickLogin} value={value} onPick={change} onClose={() => setOpen(false)} /> : null}
      {switching ? (
        <SwitchAsk
          id={id}
          to={switching}
          groups={groups}
          name={switching.account !== undefined ? loginName(switching.account) : undefined}
          onDone={(reply) => {
            setSwitching(null);
            if (reply?.ok) setPending(switching);
            else if (reply) setError(refusal(reply));
          }}
        />
      ) : null}
    </>
  );
}

/** "Switch to X?" as the desktop asks it, the agent and model named whole, then signed. */
/** `name`: another login's, whose connections that differ it names [D225]. */
function SwitchAsk({ id, to, groups, name: login, onDone }: { id: string; to: { op: string; choice: ModelChoice; account?: string; connections?: Connections }; groups: ModelGroup[] | null; name?: string; onDone: (reply: Record<string, any> | null) => void }) {
  const group = groups?.find((each) => each.provider === to.choice.provider);
  const name = login ?? group?.label ?? to.choice.provider;
  const model = group?.models.find((each) => each.id === to.choice.model)?.name ?? to.choice.model;
  const ask = switchAsk(name, false, to.connections);
  const effort = to.choice.effort ? `, ${effortLabel(to.choice.effort)}` : "";
  return <Confirm title={ask.title} body={ask.description} confirm={ask.confirm} shown={`${name} · ${model}${to.choice.fast ? ", Fast" : ""}${effort}`} args={setArgs(id, to.choice, to.op, to.account)} onDone={onDone} />;
}


/**
 * The agent's models, as the desktop's model-columns.tsx stacked in a sheet: a search over them, the starred ones first,
 * older ones behind Show N more, a check on the one in use; its effort levels; Fast in the footer. A model or a level
 * picks and closes; Fast and a star keep it open. A new model keeps the effort when it has that level, else takes its
 * own default. The agents set up on the Mac above them, as the desktop's rail: one picked shows its models.
 */
function Sheet({ groups, own, login, logins, on, onLogin, value, onPick, onClose }: { groups: ModelGroup[]; own: string | undefined; login: string | undefined; /** The chat's agent's logins, where it has more than one [D226]. */ logins: { value: string; label: string; disabled: boolean; hint?: string }[]; on: string; onLogin: (account: string) => void; value: ModelChoice; onPick: (choice: ModelChoice) => void; onClose: () => void }) {
  const stars = useSyncExternalStore(favorites.subscribe, favorites.get);
  // It opens on the chat's agent and model, an older one with Older models open, its level checked [D134].
  const [browsed, setBrowsed] = useState(value.provider);
  const group = groups.find((each) => each.provider === browsed);
  const agents = groups.filter((each) => each.provider === own || !each.unavailable);
  const [older, setOlder] = useState(() => group?.models.find((model) => model.id === value.model)?.legacy === true);
  const [query, setQuery] = useState("");
  const [after, setAfter] = useState<(() => void) | null>(null);
  const needle = query.trim();
  const models = group?.models ?? [];
  const keyOf = (model: Model) => `${group?.provider}/${model.id}`;
  const inUse = (model: Model) => group?.provider === value.provider && model.id === value.model;
  const isOld = (model: Model) => old(model, inUse(model), stars.includes(keyOf(model)));
  const found = needle
    ? models
        .map((model) => ({ model, rank: fuzzyMatch(model.name, needle)?.rank }))
        .filter((each) => each.rank !== undefined)
        .sort((a, b) => a.rank! - b.rank!)
        .map((each) => each.model)
    : [];
  const starred = models.filter((model) => stars.includes(keyOf(model)));
  const listed = [...models].sort((a, b) => Number(a.legacy ?? false) - Number(b.legacy ?? false));
  const hidden = listed.filter(isOld).length;
  const shown = older ? listed : listed.filter((model) => !isOld(model));
  const used = models.find(inUse);
  // No level set runs at the model's default, so that one is checked.
  const level = value.effort ?? used?.defaultEffort;
  const pick = (model: Model, also: { effort?: string; fast?: boolean } = {}, stay = false) => {
    const effort = effortOf(model, group!.provider, value, inUse(model), also.effort);
    const choice = { provider: group!.provider, model: model.id, effort, ...(model.fast && (also.fast ?? value.fast) ? { fast: true } : {}) };
    if (stay) return onPick(choice);
    haptic.select();
    setAfter(() => () => onPick(choice));
  };
  const row = (model: Model, mixed: boolean) => {
    const on = stars.includes(keyOf(model));
    const item = (
      <Pressable key={model.id} accessibilityRole="radio" accessibilityState={{ checked: inUse(model) }} onPress={() => pick(model)} style={({ pressed }) => [st.item, pressed && st.pressed]}>
        <ProviderMark mark={group?.mark} size={20} />
        <View style={{ flex: 1 }}>
          <Text style={st.name} numberOfLines={2}>
            {needle ? <MatchedText words={model.name} query={needle} /> : model.name}
          </Text>
          {model.legacy && mixed ? <Text style={g.detail}>{MODEL_WORDS.older}</Text> : null}
        </View>
        {inUse(model) ? <View accessible accessibilityLabel={MODEL_WORDS.inUse}><Check width={17} height={17} color={color.link} /></View> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={on ? MODEL_WORDS.unstar : MODEL_WORDS.star} accessibilityState={{ selected: on }} onPress={() => (haptic.light(), star(keyOf(model)))} hitSlop={space(3)}>
          {on ? <StarFilled width={17} height={17} color={color.glyph5} /> : <Star width={17} height={17} color={color.mutedForeground} />}
        </Pressable>
      </Pressable>
    );
    // The model in use opens in view [D134].
    return inUse(model) && !mixed ? <InView key={model.id}>{item}</InView> : item;
  };
  const fastOn = Boolean(value.fast && used?.fast);
  return (
    <Frame title={MODEL_WORDS.title} shut={after !== null} onClose={() => (onClose(), after?.())}>
      {agents.length > 1 ? (
        <Card inset={48}>
          {agents.map((each) => (
            <Pressable key={each.provider} accessibilityRole="radio" accessibilityState={{ checked: each.provider === browsed }} onPress={() => (haptic.select(), setBrowsed(each.provider), setQuery(""))} style={({ pressed }) => [st.item, pressed && st.pressed]}>
              <ProviderMark mark={each.mark} size={20} />
              <Text style={[st.name, { flex: 1 }]} numberOfLines={1}>
                {each.label}
                {each.provider === own && login ? <Text style={g.detail}> · {login}</Text> : null}
              </Text>
              {each.provider === browsed ? <Check width={17} height={17} color={color.link} /> : null}
            </Pressable>
          ))}
        </Card>
      ) : null}
      {agents.length <= 1 && login ? <Text style={g.heading}>{group?.label ?? own} · {login}</Text> : null}
      {browsed === own && logins.length > 0 ? (
        <>
          <Text style={g.heading}>{MODEL_WORDS.account}</Text>
          <Card inset={16}>
            {logins.map((each) => (
              <Pressable key={each.value} accessibilityRole="radio" accessibilityState={{ checked: each.value === on, disabled: each.disabled }} disabled={each.disabled} onPress={() => each.value !== on && (haptic.select(), setAfter(() => () => onLogin(each.value)))} style={({ pressed }) => [st.item, pressed && st.pressed]}>
                <Text style={[st.name, { flex: 1 }, each.disabled && { color: color.placeholder }]} numberOfLines={1}>{each.label}</Text>
                {each.value === on ? <Check width={17} height={17} color={color.link} /> : each.hint ? <Text style={g.detail}>{each.hint}</Text> : null}
              </Pressable>
            ))}
          </Card>
        </>
      ) : null}
      {!group || group.unavailable ? (
        <View style={st.notSetUp}>
          {group ? <View style={{ opacity: opacity.pickerDim }}><ProviderMark mark={group.mark} size={spacing.iconMark} /></View> : null}
          <Text style={[g.detail, { textAlign: "center" }]}>{group ? notSetUp(group.label, group.unavailable) : MODEL_WORDS.noneListed}</Text>
        </View>
      ) : (
        <>
          <Input label={MODEL_WORDS.search} icon={<MagnifyingGlassSmSearch width={17} height={17} color={color.mutedForeground} />} value={query} onChange={setQuery} autoCorrect={false} autoCapitalize="none" />
          {needle ? (
            found.length === 0 ? <Text style={g.empty}>{noMatch(needle)}</Text> : <Card inset={48}>{found.map((model) => row(model, true))}</Card>
          ) : (
            <>
              {starred.length > 0 ? <Text style={g.heading}>{MODEL_WORDS.favorites}</Text> : null}
              {starred.length > 0 ? <Card inset={48}>{starred.map((model) => row(model, true))}</Card> : null}
              {starred.length > 0 ? <Text style={g.heading}>{group.label}</Text> : null}
              {models.length === 0 ? (
                <Text style={g.empty}>{MODEL_WORDS.noneListed}</Text>
              ) : (
                <Card inset={48}>
                  {shown.map((model) => row(model, false))}
                  {hidden > 0 ? (
                    <Pressable accessibilityRole="button" accessibilityState={{ expanded: older }} onPress={() => (haptic.soft(), setOlder(!older))} style={({ pressed }) => [st.item, pressed && st.pressed]}>
                      <Text style={[st.name, { flex: 1, color: color.link }]}>{showOlder(hidden)}</Text>
                      {older ? <ChevronUp width={13} height={13} color={color.mutedForeground} /> : <ChevronDown width={13} height={13} color={color.mutedForeground} />}
                    </Pressable>
                  ) : null}
                </Card>
              )}
            </>
          )}
          {used ? (
            <>
              <Text style={g.heading}>{MODEL_WORDS.effort} · {used.name}</Text>
              {used.efforts.length === 0 ? (
                <Text style={g.empty}>{MODEL_WORDS.noEfforts}</Text>
              ) : (
                <Card>
                  {used.efforts.map((each) => (
                    <Pressable key={each} accessibilityRole="radio" accessibilityState={{ checked: level === each }} onPress={() => pick(used, { effort: each })} style={({ pressed }) => [st.item, pressed && st.pressed]}>
                      <Text style={[st.name, { flex: 1 }]} numberOfLines={1}>{effortLabel(each)}</Text>
                      {level === each ? <Check width={17} height={17} color={color.link} /> : each === used.defaultEffort ? <Text style={g.detail}>{MODEL_WORDS.defaultEffort}</Text> : null}
                    </Pressable>
                  ))}
                </Card>
              )}
              <Card><View style={st.item}>
                <Bolt width={17} height={17} color={fastOn ? color.glyph5 : color.placeholder} />
                <View style={{ flex: 1, paddingVertical: 8 }}>
                  <Text style={[st.name, !used.fast && { color: color.placeholder }]}>{MODEL_WORDS.fast}</Text>
                  {/* The desktop's tip on Fast, which a phone has no hover for. */}
                  <Text style={g.detail}>{used.fast ?? noFast(used.name)}</Text>
                </View>
                <Switch accessibilityLabel={MODEL_WORDS.fast} value={fastOn} disabled={!used.fast} onValueChange={(fast) => pick(used, { fast }, true)} />
              </View></Card>
            </>
          ) : null}
        </>
      )}
    </Frame>
  );
}

// iOS's inset-grouped rows: 17 pt, a finger tall, no hairlines; the pill's words 15 pt.
const st = StyleSheet.create({
  pill: { maxWidth: 200, ...filled },
  pillText: { fontSize: 15, color: color.foreground, flexShrink: 1 },
  effort: { fontSize: 15, color: color.mutedForeground, flexShrink: 0 },
  muted: { ...text.sm, color: color.mutedForeground, flexShrink: 1 },
  error: { ...text.xs, color: color.destructive, flexShrink: 1 },
  item: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: touch, paddingHorizontal: 16 },
  pressed: { backgroundColor: color.fillHover },
  name: { fontSize: 17, color: color.foreground, flexShrink: 1, paddingVertical: 4 },
  notSetUp: { alignItems: "center", gap: space(3), paddingHorizontal: space(4) },
});
