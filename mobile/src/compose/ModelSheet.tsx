// Mobile-native model picker sheet: search + compact provider tabs + models front-and-center,
// followed by clean effort pills, conditional Fast toggle (only when supported), and compact account/usage rows.
import { useState, useSyncExternalStore } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { accountName, activeLimits, countdown, isBurned, limitsOf, primaryLimit, type SwitchAgent, usageTone, visibleAccounts } from "../../../app/shared/accounts";
import { effortOf, favorites, isOld as old, type Model, type ModelChoice, type ModelGroup, type Quota, star } from "../../../app/shared/session/model";
import { effortLabel, MODEL_WORDS, noMatch, notSetUp, showOlder } from "../../../app/shared/session/composer";
import { Bolt, Check, ChevronDown, ChevronUp, MagnifyingGlassSmSearch, Star, StarFilled } from "../../../app/ui/src/icons";
import { haptic } from "../haptics";
import { Card, Input, Switch } from "../kit";
import { InView, Sheet } from "../sheets/Sheet";
import { group as g } from "../sheets/group";
import { color, fontWeight, opacity, space, spacing, text, touch } from "../theme";
import { ProviderMark } from "./KindIcons";
import { fuzzyMatch, MatchedText } from "./Menus";

/** A login of an agent to switch to ("" the computer's own). */
export type Login = { value: string; label: string; disabled?: boolean; hint?: string };
type Row = { group: ModelGroup; model: Model };
const FAVORITES = "favorites";
const keyOf = ({ group, model }: Row) => `${group.provider}/${model.id}`;

function quotaOf(group: ModelGroup, accounts: readonly SwitchAgent[] | null): Quota[] {
  const found = accounts?.find((each) => each.name === group.provider);
  if (found?.accounts) {
    return visibleAccounts(found)
      .filter((each) => each.check.signed_in === true)
      .map((each) => ({ account: each.id, name: accountName(each), limits: [...(limitsOf(each) ?? [])] }));
  }
  if (found?.usage?.length) return [{ account: "", name: found.label, limits: found.usage }];
  return group.usage ?? [];
}

const TONE = { destructive: color.destructive, warning: color.warning, normal: color.foreground } as const;

/** Compact single-line meter for an account's tightest live limit ("Weekly 84% · 1d 19h" or "Full · 1d 16h"). */
function CompactLimit({ limits, burned }: { limits: Quota["limits"]; burned?: boolean }) {
  const now = Date.now();
  const live = activeLimits(limits.filter((each): each is { name: string; used: number; resets: number | null } => each.used !== null), now);
  const top = primaryLimit(live, now);
  if (!top) return <Text style={st.limitMuted}>No recent reading</Text>;
  const pct = Math.min(100, top.used);
  const tone = TONE[usageTone(top.used)];
  return (
    <View style={st.limitRow} accessible accessibilityLabel={`${top.name}: ${top.used}% used${top.resets ? `, resets in ${countdown(top.resets, now)}` : ""}`}>
      <View style={st.bar}><View style={[st.fill, { width: `${pct}%`, backgroundColor: tone }]} /></View>
      <Text style={[st.limitText, { color: tone }]} numberOfLines={1}>
        {burned || pct >= 100 ? "Full" : `${top.name} ${top.used}%`}
      </Text>
      {top.resets ? <Text style={st.limitMuted} numberOfLines={1}>· {countdown(top.resets, now)}</Text> : null}
    </View>
  );
}

export function ModelSheet({ groups, value: saved, accounts, logins = () => [], on, onLogin, onPick, onClose }: {
  groups: ModelGroup[];
  value: ModelChoice;
  accounts: readonly SwitchAgent[] | null;
  logins?: (provider: string) => Login[];
  on?: (provider: string) => string | undefined;
  onLogin?: (provider: string, account: string, choice?: ModelChoice) => void;
  onPick: (choice: ModelChoice) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ModelChoice | null>(null);
  const [login, setLogin] = useState<{ provider: string; account: string } | null>(null);
  const value = draft ?? saved;
  const stars = useSyncExternalStore(favorites.subscribe, favorites.get);
  const all: Row[] = groups.flatMap((each) => (each.unavailable ? [] : each.models.map((model) => ({ group: each, model }))));
  const inUseKey = login && login.provider !== value.provider ? null : `${value.provider}/${value.model}`;
  const used = all.find((row) => keyOf(row) === inUseKey);
  const [tab, setTab] = useState(() => (groups.find((each) => each.provider === value.provider) ?? groups[0])?.provider ?? FAVORITES);
  const [opened, setOpened] = useState<readonly string[]>(() => (used?.model.legacy ? [value.provider] : []));
  const [query, setQuery] = useState("");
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

  const pick = ({ group, model }: Row) => {
    haptic.select();
    Keyboard.dismiss();
    setQuery("");
    if (tab !== FAVORITES || needle) setTab(group.provider);
    if (login && login.provider !== group.provider) setLogin(null);
    if (keyOf({ group, model }) === inUseKey) return;
    if (group.provider === saved.provider && model.id === saved.model) return setDraft(null);
    const effort = effortOf(model, group.provider, value, false);
    setDraft({ provider: group.provider, model: model.id, effort, fast: Boolean(model.fast && value.fast) });
  };
  const close = () => {
    onClose();
    if (login && (login.provider !== saved.provider || login.account !== on?.(login.provider))) {
      return onLogin?.(login.provider, login.account, draft ?? undefined);
    }
    if (!draft) return;
    // An effort tapped is kept even where the one shown was the model's default, unnamed.
    const changed = draft.provider !== saved.provider || draft.model !== saved.model || draft.effort !== saved.effort || !!draft.fast !== !!saved.fast;
    if (changed) onPick(draft);
  };
  const browse = (next: string) => (haptic.select(), setTab(next), setQuery(""));

  const about = (!mixed && group) || used?.group;
  const aboutAgent = about ? accounts?.find((each) => each.name === about.provider) : undefined;
  const switchable = about ? logins(about.provider) : [];
  const current = about && (login?.provider === about.provider ? login.account : on?.(about.provider));
  const quota = about ? quotaOf(about, accounts) : [];
  const level = value.effort ?? used?.model.defaultEffort;
  const fastOn = Boolean(value.fast && used?.model.fast);
  const now = Date.now();

  const renderModel = (row: Row) => {
    const key = keyOf(row);
    const inUse = key === inUseKey;
    const starred = stars.includes(key);
    const line = (
      <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: inUse }} onPress={() => pick(row)} style={({ pressed }) => [st.item, pressed && st.pressed]}>
        <ProviderMark mark={row.group.mark} size={18} />
        <View style={st.grow}>
          <Text style={[st.name, inUse && st.nameOn]} numberOfLines={1}>{needle ? <MatchedText words={row.model.name} query={needle} /> : row.model.name}</Text>
          {mixed ? <Text style={st.sub} numberOfLines={1}>{row.group.short ?? row.group.label}{row.model.legacy ? ` · ${MODEL_WORDS.older}` : ""}</Text> : null}
        </View>
        {inUse ? <Check width={16} height={16} color={color.link} /> : null}
        <Pressable accessibilityRole="button" accessibilityLabel={starred ? MODEL_WORDS.unstar : MODEL_WORDS.star} accessibilityState={{ selected: starred }} onPress={() => (haptic.light(), star(key))} hitSlop={space(2.5)} style={st.star}>
          {starred ? <StarFilled width={17} height={17} color={color.glyph5} /> : <Star width={17} height={17} color={color.faintForeground} />}
        </Pressable>
      </Pressable>
    );
    return inUse && !mixed ? <InView key={key}>{line}</InView> : line;
  };

  return (
    <Sheet title={MODEL_WORDS.title} onClose={close}>
      {/* Compact search + provider tabs at the very top */}
      <Input label={MODEL_WORDS.search} icon={<MagnifyingGlassSmSearch width={15} height={15} color={color.mutedForeground} />} value={query} onChange={setQuery} autoCorrect={false} autoCapitalize="none" returnKeyType="search" clearButtonMode="while-editing" />
      {needle ? null : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={st.tabs} style={st.tabsRow}>
          {[{ provider: FAVORITES, label: MODEL_WORDS.favorites, short: null, mark: null, unavailable: null } as Pick<ModelGroup, "provider" | "label" | "short" | "mark" | "unavailable">, ...groups].map((each) => {
            const active = each.provider === tab;
            return (
              <Pressable key={each.provider} accessibilityRole="tab" accessibilityLabel={each.label} accessibilityState={{ selected: active }} onPress={() => browse(each.provider)} style={({ pressed }) => [st.tab, active && st.tabOn, pressed && !active && st.pressed]}>
                {each.provider === FAVORITES ? <StarFilled width={13} height={13} color={active ? color.glyph5 : color.mutedForeground} /> : <View style={each.unavailable ? { opacity: opacity.pickerDim } : undefined}><ProviderMark mark={each.mark} size={15} /></View>}
                <Text style={[st.tabText, active && st.tabTextOn]} numberOfLines={1}>{each.short ?? each.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {/* Models front-and-center */}
      {!needle && tab !== FAVORITES && (!group || group.unavailable || group.loading) ? (
        <View style={st.notSetUp}>
          {group ? <View style={{ opacity: group.unavailable ? opacity.pickerDim : 1 }}><ProviderMark mark={group.mark} size={spacing.iconMark} /></View> : null}
          <Text style={[g.detail, { textAlign: "center" }]}>
            {group?.loading ? MODEL_WORDS.checking : group ? notSetUp(group.label, group.unavailable) : MODEL_WORDS.noneListed}
          </Text>
          {group?.unavailable ? <Text style={[g.detail, { textAlign: "center" }]}>Set up in Settings › Agents on your computer.</Text> : null}
        </View>
      ) : (
        <Card inset={46}>
          {shown.length === 0 ? (
            <View style={st.emptyWrap}><Text style={g.empty}>{needle ? noMatch(needle) : tab === FAVORITES ? MODEL_WORDS.noFavorites : MODEL_WORDS.noneListed}</Text></View>
          ) : (
            <>
              {shown.map(renderModel)}
              {hidden > 0 ? (
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: older }} onPress={() => (haptic.soft(), setOpened(older ? opened.filter((each) => each !== tab) : [...opened, tab]))} style={({ pressed }) => [st.item, pressed && st.pressed]}>
                  <Text style={[st.olderText, st.grow]}>{showOlder(hidden)}</Text>
                  {older ? <ChevronUp width={13} height={13} color={color.mutedForeground} /> : <ChevronDown width={13} height={13} color={color.mutedForeground} />}
                </Pressable>
              ) : null}
            </>
          )}
        </Card>
      )}

      {/* Effort pills + Fast (only when supported) */}
      {used && !needle && about?.provider === value.provider && (used.model.efforts.length > 0 || used.model.fast) ? (
        <View style={st.section}>
          {used.model.efforts.length > 0 ? (
            <>
              <View style={st.sectionHead}>
                <Text style={st.sectionLabel}>{MODEL_WORDS.effort}</Text>
                <Text style={st.sectionMeta} numberOfLines={1}>{used.model.name}</Text>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={st.efforts}>
                {used.model.efforts.map((each) => {
                  const active = level === each;
                  return (
                    <Pressable key={each} accessibilityRole="radio" accessibilityState={{ checked: active }} onPress={() => !active && (haptic.select(), setDraft({ ...value, effort: each }))} style={({ pressed }) => [st.effortPill, active && st.effortPillOn, pressed && !active && st.pressed]}>
                      <Text style={[st.effortText, active && st.effortTextOn]} numberOfLines={1}>{effortLabel(each)}</Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            </>
          ) : null}
          {used.model.fast ? (
            <Card>
              <View style={st.fastRow}>
                <Bolt width={16} height={16} color={fastOn ? color.glyph5 : color.mutedForeground} />
                <View style={st.grow}>
                  <Text style={st.name}>{MODEL_WORDS.fast}</Text>
                  <Text style={st.sub} numberOfLines={1}>{used.model.fast}</Text>
                </View>
                <Switch label={MODEL_WORDS.fast} on={fastOn} onChange={(fast) => (haptic.select(), setDraft({ ...value, fast }))} />
              </View>
            </Card>
          ) : null}
        </View>
      ) : null}

      {/* Compact Account & Usage */}
      {about && (switchable.length > 1 || quota.length > 0) && !needle ? (
        <View style={st.section}>
          <View style={st.sectionHead}>
            <Text style={st.sectionLabel}>{switchable.length > 1 ? MODEL_WORDS.account : "Usage"}</Text>
            <Text style={st.sectionMeta}>{about.short ?? about.label}</Text>
          </View>
          <Card>
            {switchable.length > 1
              ? switchable.map((each) => {
                  const q = quota.find((item) => item.account === each.value);
                  const acc = aboutAgent?.accounts?.list.find((item) => item.id === each.value);
                  const burned = isBurned(acc, now);
                  const active = each.value === current;
                  return (
                    <Pressable key={each.value} accessibilityRole="radio" accessibilityState={{ checked: active, disabled: each.disabled }} disabled={each.disabled} onPress={() => {
                      haptic.select();
                      if (about.provider !== value.provider) setDraft(null);
                      setLogin({ provider: about.provider, account: each.value });
                    }} style={({ pressed }) => [st.accountRow, pressed && st.pressed]}>
                      <View style={[st.grow, { gap: 4 }]}>
                        <Text style={[st.name, (each.disabled || burned) && !active && { color: color.mutedForeground }]} numberOfLines={1}>{each.label}</Text>
                        {q ? <CompactLimit limits={q.limits} burned={burned} /> : each.hint ? <Text style={st.limitMuted}>{each.hint}</Text> : null}
                      </View>
                      {active ? <Check width={16} height={16} color={color.link} /> : null}
                    </Pressable>
                  );
                })
              : quota.map((each) => (
                  <View key={each.account} style={st.accountRow}>
                    <View style={[st.grow, { gap: 4 }]}>
                      <Text style={st.name} numberOfLines={1}>{each.name}</Text>
                      <CompactLimit limits={each.limits} />
                    </View>
                  </View>
                ))}
          </Card>
        </View>
      ) : null}
    </Sheet>
  );
}

const st = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  item: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 46, paddingHorizontal: 14 },
  pressed: { backgroundColor: color.fillHover },
  name: { fontSize: 15.5, color: color.foreground, flexShrink: 1 },
  nameOn: { fontWeight: fontWeight.semibold },
  sub: { fontSize: 12, color: color.mutedForeground, marginTop: 1 },
  olderText: { fontSize: 14.5, color: color.link, fontWeight: fontWeight.medium },
  star: { width: 40, height: 40, marginRight: -8, alignItems: "center", justifyContent: "center" },
  tabsRow: { flexGrow: 0, marginHorizontal: -space(4) },
  tabs: { gap: 6, paddingHorizontal: space(4) },
  tab: { height: 34, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, borderRadius: 999, backgroundColor: color.fill },
  tabOn: { backgroundColor: color.selection },
  tabText: { fontSize: 13.5, fontWeight: fontWeight.medium, color: color.mutedForeground },
  tabTextOn: { color: color.foreground, fontWeight: fontWeight.semibold },
  section: { gap: 8 },
  sectionHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", paddingHorizontal: 4 },
  sectionLabel: { fontSize: 12, fontWeight: fontWeight.semibold, letterSpacing: 0.5, textTransform: "uppercase", color: color.faintForeground },
  sectionMeta: { fontSize: 12, color: color.mutedForeground },
  efforts: { gap: 6, paddingVertical: 1 },
  effortPill: { height: 36, paddingHorizontal: 14, borderRadius: 999, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  effortPillOn: { backgroundColor: color.selection },
  effortText: { fontSize: 13.5, fontWeight: fontWeight.medium, color: color.mutedForeground },
  effortTextOn: { color: color.foreground, fontWeight: fontWeight.semibold },
  fastRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  accountRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10, minHeight: touch },
  limitRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  limitText: { ...text.xs, fontWeight: fontWeight.medium, flexShrink: 1 },
  limitMuted: { ...text.xs, color: color.mutedForeground, flexShrink: 1 },
  bar: { width: 44, height: 4, borderRadius: 2, backgroundColor: color.border, overflow: "hidden" },
  fill: { height: 4, borderRadius: 2 },
  emptyWrap: { paddingVertical: 18, paddingHorizontal: 14 },
  notSetUp: { alignItems: "center", gap: space(3), paddingVertical: space(4), paddingHorizontal: space(4) },
});
