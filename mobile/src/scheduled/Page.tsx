// Scheduled on the phone, the desktop's page (app/ui/src/scheduled/page.tsx) one level at a time: a computer's schedules,
// then one of them, changed right there; a run opens its chat.
import { useHeaderHeight } from "@react-navigation/elements";
import { useIsFocused } from "@react-navigation/native";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { RefreshControl, ScrollView, Text } from "react-native";
import { nameOf, ranOf, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, stateOf, textOf, whenWords, withText } from "../../../app/shared/scheduled";
import type { Schedule } from "../../../app/shared/schedules";
import { closed } from "../../../app/shared/session/actions";
import { Clock } from "../../../app/ui/src/icons/source";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { Heading, Input, Select } from "../kit";
import { focus, macNow } from "../link";
import { Skeleton } from "../Loader";
import { computers } from "../mac/mac";
import { Card, chevron, group, icon, ListRow } from "../sheets/group";
import { color } from "../theme";
import { Editor } from "./Editor";
import { Beside, Failed, Mark } from "./parts";
import { blank, drafts, OLD, setDraft, useScheduled } from "./store";

const nameIn = (each: Schedule) => each.name || nameOf(textOf(each.start));
type Go = { onOpen: (id: string, mac: string) => void; onChat: (id: string, title: string) => void };

export function Scheduled({ id, mac, onOpen, onChat, onBack }: Go & { id?: string; mac?: string; onBack: () => void }) {
  const [pc, setPc] = useState(() => mac ?? macNow());
  // What the page asks of the front computer (its spaces, its models) is this one's.
  const front = useIsFocused();
  useEffect(() => {
    if (front && pc) focus(pc);
  }, [front, pc]);
  if (id) return <Item key={id} id={id} pc={pc} onOpen={(next) => onOpen(next, pc)} onChat={onChat} onBack={onBack} />;
  return <List key={pc} pc={pc} onPc={setPc} onOpen={onOpen} onChat={onChat} />;
}

function Page({ children, refresh }: { children: ReactNode; refresh?: () => void }) {
  return (
    <ScrollView
      contentContainerStyle={{ padding: 20, paddingTop: useHeaderHeight() + 20, paddingBottom: 40, gap: 16 }}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      refreshControl={refresh && <RefreshControl refreshing={false} onRefresh={() => (haptic.soft(), refresh())} tintColor={color.mutedForeground} />}
    >
      {children}
    </ScrollView>
  );
}

const useDraft = (pc: string) => useSyncExternalStore(drafts.subscribe, () => drafts.get()[pc]);

function Item({ id, pc, onOpen, onChat, onBack }: { id: string; pc: string; onOpen: (id: string) => void; onChat: Go["onChat"]; onBack: () => void }) {
  const all = useScheduled(pc);
  const draft = useDraft(pc);
  const saved = all.schedules?.find((each) => each.id === id);
  const each = saved ?? (draft?.id === id ? draft : undefined);
  // A copy the computer refused was never there: its reason, not that it was deleted.
  return (
    <Page refresh={saved && all.kept.reread}>
      {each ? <Editor pc={pc} all={all} saved={each} fresh={!saved} ran={ranOf(each, all.rows)} onOpen={onOpen} onChat={onChat} onBack={onBack} /> : all.failed ? <Failed error={W.failed(all.failed)} action={W.dismiss} onAction={() => (all.kept.dismiss(), onBack())} /> : all.schedules ? <Text style={group.empty}>This schedule was deleted.</Text> : <Loading all={all} />}
    </Page>
  );
}

function Loading({ all: { error, kept, ready } }: { all: ReturnType<typeof useScheduled> }) {
  if (error === OLD) return <Text style={group.empty}>{OLD}</Text>;
  if (error) return <Failed error={`${W.loadFailed} ${error}`} action={W.retry} onAction={kept.read} />;
  return <Skeleton words={ready ? "Loading schedules" : W.offline} />;
}

function List({ pc, onPc, onOpen, onChat }: Go & { pc: string; onPc: (pc: string) => void }) {
  const pcs = useSyncExternalStore(computers.subscribe, computers.get);
  const all = useScheduled(pc);
  const { schedules, error, failed, kept, ready, rows } = all;
  const written = useDraft(pc);
  const draft = schedules?.some((each) => each.id === written?.id) ? undefined : written;
  const unsaved = Boolean(draft && (textOf(draft.start).trim() || draft.name));
  const [query, setQuery] = useState("");
  const now = Date.now();
  const open = (id: string) => onOpen(id, pc);
  const create = (change?: Partial<Schedule>) => {
    const next = { ...(draft ?? blank()), ...change };
    setDraft(pc, next);
    setQuery("");
    open(next.id);
  };

  const has = (...words: string[]) => words.join(" ").toLowerCase().includes(query.trim().toLowerCase());
  const found = schedules?.filter((each) => has(each.name, textOf(each.start))) ?? [];
  const live = found.filter((each) => !each.archived);
  const archived = found.filter((each) => each.archived);
  const settingUp = rows.filter((row) => row.scheduling && !row.worker && !row.archived && !closed(row) && has(row.title || "New chat")).sort((a, b) => b.sent - a.sent);

  const rowOf = (each: Schedule) => {
    const ran = ranOf(each, rows);
    const state = stateOf(each, ran, now);
    const asking = ran.find((run) => run.end === "needs")?.row;
    const act = each.archived ? { name: "Restore", run: () => kept.archive(each.id, false) } : {
      needs: { name: "Answer", run: () => (asking ? onChat(asking.id, asking.title) : open(each.id)) },
      failed: { name: W.retry, run: () => kept.run(each.id) },
      missed: { name: W.runNow, run: () => kept.run(each.id) },
      paused: { name: W.resume, run: () => kept.setOn(each.id, true) },
      working: undefined,
      next: undefined,
    }[state.kind];
    return (
      <Beside key={each.id} end={act ? <DialogButton title={act.name} size="sm" variant="secondary" onPress={act.run} /> : null}>
        <ListRow icon={<Mark kind={state.kind} />} title={nameIn(each)} line={[whenWords(each.when, now), state.words].filter(Boolean).join(" · ")} label={`${nameIn(each)}. ${whenWords(each.when, now)}. ${state.words}`} end={act ? null : chevron} onPress={() => open(each.id)} />
      </Beside>
    );
  };

  return (
    <Page refresh={kept.read}>
      {Object.keys(pcs).length > 1 ? <Select label="Computer" value={pc} options={Object.entries(pcs).map(([value, each]) => ({ value, label: each.name }))} onChange={onPc} /> : null}
      {error === OLD ? null : <DialogButton title={W.new} size="lg" onPress={() => create()} />}
      {failed ? <Failed error={W.failed(failed)} action={W.dismiss} onAction={kept.dismiss} /> : null}
      {!ready ? <Text accessibilityLiveRegion="polite" style={group.detail}>{W.offline}</Text> : null}
      {schedules?.length ? <Input label={W.search} value={query} onChange={setQuery} autoCorrect={false} returnKeyType="search" /> : null}
      {draft && unsaved ? <Card><ListRow icon={icon(Clock)} title={nameIn(draft) || W.new} line={W.notSaved} end={chevron} onPress={() => open(draft.id)} /></Card> : null}
      {live.length ? <Card>{live.map(rowOf)}</Card> : null}
      {settingUp.length ? (
        <>
          <Heading title={W.settingUp} />
          <Card>
            {settingUp.map((row) => (
              <ListRow key={row.id} icon={<Mark kind={row.mark === "needs" ? "needs" : row.mark === "working" ? "working" : "next"} />} title={row.title || "New chat"} line={`${row.mark === "needs" ? W.waiting : row.mark === "working" ? W.setupWorking : W.notSaved} · ${W.setupLine}`} end={chevron} onPress={() => onChat(row.id, row.title)} />
            ))}
          </Card>
        </>
      ) : null}
      {archived.length ? <><Heading title="Archived" /><Card>{archived.map(rowOf)}</Card></> : null}
      {query.trim() && !found.length && !settingUp.length ? <Text style={group.empty}>{W.noMatch}</Text> : null}
      {!schedules ? <Loading all={all} /> : !schedules.length && !unsaved ? (
        <Card>
          {SCHEDULE_STARTERS.map((each) => (
            <ListRow key={each.name} icon={icon(Clock)} title={each.name} line={each.line} onPress={() => create({ start: withText((draft ?? blank()).start, each.prompt), ...(each.when && { when: each.when }) })} />
          ))}
        </Card>
      ) : null}
    </Page>
  );
}
