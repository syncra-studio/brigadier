// The model picker, both the session's and New chat's: the desktop's model-columns.tsx as an iOS sheet [D84, D89, D134].
// Its search over every agent's models; the agents as pills with Favorites first; the model in use's effort as a
// segmented control and Fast as a switch, at hand on top; the agent's logins to switch between, each with what it has
// used of its limits; then its models, starred ones marked, older ones folded. A model or a login picks and closes;
// a level, Fast and a star keep it open.
import { useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { accountName, activeLimits, countdown, type SwitchAgent, usageTone, visibleAccounts } from "../../../app/shared/accounts";
import { effortOf, favorites, isOld as old, type Model, type ModelChoice, type ModelGroup, type Quota, star } from "../../../app/shared/session/model";
import { effortLabel, MODEL_WORDS, noFast, noMatch, notSetUp, showOlder } from "../../../app/shared/session/composer";
import { Bolt, Check, ChevronDown, ChevronUp, MagnifyingGlassSmSearch, Star, StarFilled } from "../../../app/ui/src/icons";
import { haptic } from "../haptics";
import { Card, Input, Switch } from "../kit";
import { InView, Sheet } from "../sheets/Sheet";
import { group as g } from "../sheets/group";
import { color, opacity, space, spacing, text, touch } from "../theme";
import { ProviderMark } from "./KindIcons";
import { fuzzyMatch, MatchedText } from "./Menus";

/** A login of an agent to switch to ("" the computer's own). */
export type Login = { value: string; label: string; disabled?: boolean; hint?: string };
type Row = { group: ModelGroup; model: Model };
const FAVORITES = "favorites";
const keyOf = ({ group, model }: Row) => `${group.provider}/${model.id}`;

/** What each signed-in login of `group`'s agent has used, as the desktop's picker strip reads it; else the list's own. */
function quotaOf(group: ModelGroup, accounts: readonly SwitchAgent[] | null): Quota[] {
  const found = accounts?.find((each) => each.name === group.provider);
  if (found?.accounts) return visibleAccounts(found).filter((each) => each.check.signed_in === true).map((each) => ({ account: each.id, name: accountName(each), limits: each.usage ?? each.check.usage ?? [] }));
  if (found?.usage?.length) return [{ account: "", name: found.label, limits: found.usage }];
  return group.usage ?? [];
}

const TONE = { destructive: color.destructive, warning: color.warning, normal: color.foreground } as const;
/** Each live limit: its name, a short bar, the share used and the time to its reset ("5-hour 37% · 2h 14m"). */
function Limits({ limits }: { limits: Quota["limits"] }) {
  const now = Date.now();
  const live = activeLimits(limits.filter((each): each is { name: string; used: number; resets: number | null } => each.used !== null), now);
  if (live.length === 0) return <Text style={g.detail}>No recent reading</Text>;
  return (
    <View style={st.limits}>
      {live.map((limit) => (
        <View key={limit.name} style={st.limit} accessible accessibilityLabel={`${limit.name}: ${limit.used}% used${limit.resets ? `, resets in ${countdown(limit.resets, now)}` : ""}`}>
          <Text style={st.limitName} numberOfLines={1}>{limit.name}</Text>
          <View style={st.bar}><View style={[st.fill, { width: `${Math.min(100, limit.used)}%`, backgroundColor: TONE[usageTone(limit.used)] }]} /></View>
          <Text style={[st.limitName, { color: TONE[usageTone(limit.used)] }]}>{limit.used}%</Text>
          {limit.resets ? <Text style={st.limitName} numberOfLines={1}>· {countdown(limit.resets, now)}</Text> : null}
        </View>
      ))}
    </View>
  );
}

export function ModelSheet({ groups, value, accounts, logins = () => [], on, onLogin, onPick, onClose }: {
  groups: ModelGroup[];
  value: ModelChoice;
  /** The Mac's agents and their logins, for what each has used; null till read. */
  accounts: readonly SwitchAgent[] | null;
  /** An agent's logins to switch between, where it can switch. */
  logins?: (provider: string) => Login[];
  /** The login the chat is on, for its agent. */
  on?: (provider: string) => string | undefined;
  onLogin?: (provider: string, account: string) => void;
  onPick: (choice: ModelChoice) => void;
  onClose: () => void;
}) {
  const stars = useSyncExternalStore(favorites.subscribe, favorites.get);
  const all: Row[] = groups.flatMap((each) => (each.unavailable ? [] : each.models.map((model) => ({ group: each, model }))));
  const inUseKey = `${value.provider}/${value.model}`;
  const used = all.find((row) => keyOf(row) === inUseKey);
  // It opens on the chat's agent, an older model in use with Older models open [D134].
  const [tab, setTab] = useState(() => (groups.find((each) => each.provider === value.provider) ?? groups[0])?.provider ?? FAVORITES);
  const [opened, setOpened] = useState<readonly string[]>(() => (used?.model.legacy ? [value.provider] : []));
  const [query, setQuery] = useState("");
  const [after, setAfter] = useState<(() => void) | null>(null);
  const needle = query.trim();
  const group = groups.find((each) => each.provider === tab);
  const mixed = Boolean(needle) || tab === FAVORITES;
  const rows = needle
    ? all.map((row) => ({ row, rank: fuzzyMatch(row.model.name, needle)?.rank })).filter((each) => each.rank !== undefined).sort((a, b) => a.rank! - b.rank!).map((each) => each.row)
    : tab === FAVORITES
      ? all.filter((row) => stars.includes(keyOf(row)))
      : all.filter((row) => row.group.provider === tab).sort((a, b) => Number(a.model.legacy ?? false) - Number(b.model.legacy ?? false));
  const isOld = (row: Row) => !mixed && old(row.model, keyOf(row) === inUseKey, stars.includes(keyOf(row)));
  const hidden = rows.filter(isOld).length;
  const older = opened.includes(tab);
  const shown = older ? rows : rows.filter((row) => !isOld(row));
  /** A model, with a level or Fast where one was set: a model closes the sheet first, a level or Fast (`stay`) keeps it. */
  const pick = ({ group, model }: Row, also: { effort?: string; fast?: boolean } = {}, stay = false) => {
    const inUse = keyOf({ group, model }) === inUseKey;
    const effort = effortOf(model, group.provider, value, inUse, also.effort);
    const choice = { provider: group.provider, model: model.id, effort, ...(model.fast && (also.fast ?? value.fast) ? { fast: true } : {}) };
    haptic.select();
    if (stay) return onPick(choice);
    setAfter(() => () => onPick(choice));
  };
  const browse = (next: string) => (haptic.select(), setTab(next), setQuery(""));
  // The logins of the agent browsed (or the one in use, over Favorites), and what each has used.
  const about = (!mixed && group) || used?.group;
  const switchable = about ? logins(about.provider) : [];
  const current = about ? on?.(about.provider) : undefined;
  const quota = about ? quotaOf(about, accounts) : [];
  const level = value.effort ?? used?.model.defaultEffort;
  const fastOn = Boolean(value.fast && used?.model.fast);

  const item = (row: Row) => {
    const key = keyOf(row);
    const inUse = key === inUseKey;
    const starred = stars.includes(key);
    const line = (
      <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: inUse }} onPress={() => pick(row)} style={({ pressed }) => [st.item, pressed && st.pressed]}>
        <ProviderMark mark={row.group.mark} size={20} />
        <View style={st.grow}>
          <Text style={st.name} numberOfLines={2}>{needle ? <MatchedText words={row.model.name} query={needle} /> : row.model.name}</Text>
          {mixed ? <Text style={g.detail} numberOfLines={1}>{row.group.short ?? row.group.label}{row.model.legacy ? ` · ${MODEL_WORDS.older}` : ""}</Text> : null}
        </View>
        {inUse ? <View accessible accessibilityLabel={MODEL_WORDS.inUse}><Check width={17} height={17} color={color.link} /></View> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={starred ? MODEL_WORDS.unstar : MODEL_WORDS.star} accessibilityState={{ selected: starred }} onPress={() => (haptic.light(), star(key))} hitSlop={space(3)} style={st.star}>
          {starred ? <StarFilled width={19} height={19} color={color.glyph5} /> : <Star width={19} height={19} color={color.mutedForeground} />}
        </Pressable>
      </Pressable>
    );
    // The model in use opens in view [D134].
    return inUse && !mixed ? <InView key={key}>{line}</InView> : line;
  };

  return (
    <Sheet title={MODEL_WORDS.title} shut={after !== null} onClose={() => (onClose(), after?.())}>
      <Input label={MODEL_WORDS.search} icon={<MagnifyingGlassSmSearch width={17} height={17} color={color.mutedForeground} />} value={query} onChange={setQuery} autoCorrect={false} autoCapitalize="none" returnKeyType="search" clearButtonMode="while-editing" />
      {needle ? null : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={st.tabs} style={st.tabsRow}>
          {[{ provider: FAVORITES, label: MODEL_WORDS.favorites, short: null, mark: null, unavailable: null } as Pick<ModelGroup, "provider" | "label" | "short" | "mark" | "unavailable">, ...groups].map((each) => {
            const on = each.provider === tab;
            return (
              <Pressable key={each.provider} accessibilityRole="tab" accessibilityLabel={each.label} accessibilityState={{ selected: on }} onPress={() => browse(each.provider)} style={({ pressed }) => [st.tab, on && st.tabOn, pressed && !on && st.pressed]}>
                {each.provider === FAVORITES ? <StarFilled width={15} height={15} color={on ? color.glyph5 : color.mutedForeground} /> : <View style={each.unavailable ? { opacity: opacity.pickerDim } : undefined}><ProviderMark mark={each.mark} size={16} /></View>}
                <Text style={[st.tabText, on && { color: color.foreground }]} numberOfLines={1}>{each.short ?? each.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
      {used && !needle ? (
        // The model in use's level and Fast, at hand on top: each goes at once and keeps the sheet open.
        <>
          <Text style={g.heading}>{MODEL_WORDS.effort} · {used.model.name}</Text>
          {used.model.efforts.length === 0 ? (
            <Text style={g.empty}>{MODEL_WORDS.noEfforts}</Text>
          ) : (
            <View style={st.segments} accessibilityRole="radiogroup" accessibilityLabel={MODEL_WORDS.effort}>
              {used.model.efforts.map((each) => (
                <Pressable key={each} accessibilityRole="radio" accessibilityState={{ checked: level === each }} onPress={() => level !== each && pick(used, { effort: each }, true)} style={[st.segment, level === each && st.segmentOn]}>
                  <Text style={[st.segmentText, level === each && { color: color.foreground, fontWeight: "600" }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>{effortLabel(each)}</Text>
                  {each === used.model.defaultEffort ? <Text style={st.segmentNote} numberOfLines={1}>{MODEL_WORDS.defaultEffort}</Text> : null}
                </Pressable>
              ))}
            </View>
          )}
          <Card>
            <View style={st.item}>
              <Bolt width={17} height={17} color={fastOn ? color.glyph5 : color.placeholder} />
              <View style={[st.grow, { paddingVertical: space(2) }]}>
                <Text style={[st.name, !used.model.fast && { color: color.placeholder }]}>{MODEL_WORDS.fast}</Text>
                {/* The desktop's tip on Fast, which a phone has no hover for. */}
                <Text style={g.detail}>{used.model.fast ?? noFast(used.model.name)}</Text>
              </View>
              <Switch label={MODEL_WORDS.fast} on={fastOn} disabled={!used.model.fast} onChange={(fast) => pick(used, { fast }, true)} />
            </View>
          </Card>
        </>
      ) : null}
      {about && (switchable.length > 1 || quota.length > 0) && !needle ? (
        // The agent's logins, the one in use checked, each with what it has used; one login only says what it has used.
        <>
          <Text style={g.heading}>{switchable.length > 1 ? MODEL_WORDS.account : "Usage"} · {about.short ?? about.label}</Text>
          <Card>
            {switchable.length > 1
              ? switchable.map((each) => (
                  <Pressable key={each.value} accessibilityRole="radio" accessibilityState={{ checked: each.value === current, disabled: each.disabled }} disabled={each.disabled} onPress={() => (each.value !== current || about.provider !== value.provider) && (haptic.select(), setAfter(() => () => onLogin?.(about.provider, each.value)))} style={({ pressed }) => [st.item, pressed && st.pressed]}>
                    <View style={[st.grow, { paddingVertical: space(2), gap: space(1) }]}>
                      <Text style={[st.name, each.disabled && { color: color.placeholder }]} numberOfLines={1}>{each.label}</Text>
                      {quota.find((q) => q.account === each.value) ? <Limits limits={quota.find((q) => q.account === each.value)!.limits} /> : each.hint ? <Text style={g.detail}>{each.hint}</Text> : null}
                    </View>
                    {each.value === current ? <Check width={17} height={17} color={color.link} /> : null}
                  </Pressable>
                ))
              : quota.map((each) => (
                  <View key={each.account} style={[st.grow, st.item, { paddingVertical: space(2) }]}>
                    <View style={[st.grow, { gap: space(1) }]}>
                      <Text style={st.name} numberOfLines={1}>{each.name}</Text>
                      <Limits limits={each.limits} />
                    </View>
                  </View>
                ))}
          </Card>
        </>
      ) : null}
      {!needle && tab !== FAVORITES && (!group || group.unavailable) ? (
        <View style={st.notSetUp}>
          {group ? <View style={{ opacity: opacity.pickerDim }}><ProviderMark mark={group.mark} size={spacing.iconMark} /></View> : null}
          <Text style={[g.detail, { textAlign: "center" }]}>{group ? notSetUp(group.label, group.unavailable) : MODEL_WORDS.noneListed}</Text>
        </View>
      ) : (
        <>
          <Text style={g.heading}>{needle ? "All agents" : tab === FAVORITES ? MODEL_WORDS.favorites : group?.label}</Text>
          {shown.length === 0 ? (
            <Text style={g.empty}>{needle ? noMatch(needle) : tab === FAVORITES ? MODEL_WORDS.noFavorites : MODEL_WORDS.noneListed}</Text>
          ) : (
            <Card inset={48}>
              {shown.map(item)}
              {hidden > 0 ? (
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: older }} onPress={() => (haptic.soft(), setOpened(older ? opened.filter((each) => each !== tab) : [...opened, tab]))} style={({ pressed }) => [st.item, pressed && st.pressed]}>
                  <Text style={[st.name, st.grow, { color: color.link }]}>{showOlder(hidden)}</Text>
                  {older ? <ChevronUp width={13} height={13} color={color.mutedForeground} /> : <ChevronDown width={13} height={13} color={color.mutedForeground} />}
                </Pressable>
              ) : null}
            </Card>
          )}
        </>
      )}
    </Sheet>
  );
}

// iOS's inset-grouped rows: 17 pt, a finger tall; the agents as capsules and the levels as a segmented control.
const st = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  item: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: touch, paddingHorizontal: 16 },
  pressed: { backgroundColor: color.fillHover },
  name: { fontSize: 17, color: color.foreground, flexShrink: 1, paddingVertical: 4 },
  star: { width: touch, height: touch, marginRight: -space(3), alignItems: "center", justifyContent: "center" },
  tabsRow: { flexGrow: 0, marginHorizontal: -space(4) },
  tabs: { gap: space(2), paddingHorizontal: space(4) },
  tab: { height: spacing.controlLg, flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(3.5), borderRadius: 999, backgroundColor: color.fill },
  tabOn: { backgroundColor: color.selection },
  tabText: { ...text.sm, color: color.mutedForeground },
  segments: { flexDirection: "row", padding: 2, borderRadius: 10, backgroundColor: color.fill },
  segment: { flex: 1, minHeight: touch - 4, alignItems: "center", justifyContent: "center", borderRadius: 8, paddingHorizontal: 2 },
  segmentOn: { backgroundColor: color.control },
  segmentText: { ...text.sm, color: color.mutedForeground },
  segmentNote: { fontSize: 10, color: color.placeholder },
  limits: { gap: 2 },
  limit: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  limitName: { ...text.xs, color: color.mutedForeground, flexShrink: 1 },
  bar: { width: 40, height: 4, borderRadius: 2, backgroundColor: color.border, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2 },
  notSetUp: { alignItems: "center", gap: space(3), paddingHorizontal: space(4) },
});
