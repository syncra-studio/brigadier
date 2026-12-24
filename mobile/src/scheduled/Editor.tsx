// One schedule, changed right on its page as the desktop's (scheduled/editor.tsx): each change is saved as it's made; a
// new one once it's scheduled.
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { nameOf, nextLine, projectOf, type Ran, SCHEDULE_STARTERS, SCHEDULE_WORDS as W, stateOf, takes, textOf, toSend, type Unsent, withProject, withText } from "../../../app/shared/scheduled";
import type { Given, Schedule } from "../../../app/shared/schedules";
import { Clock } from "../../../app/ui/src/icons/source";
import { pick } from "../ask";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { Heading, Input, Switch } from "../kit";
import { say } from "../lists/actions";
import { Card, group, icon, ListRow } from "../sheets/group";
import { scratch } from "../start/tint";
import { color, fontWeight } from "../theme";
import { Options, optionsOf, useForm } from "./Options";
import { Failed, Mark, PickRow } from "./parts";
import { DeleteSheet, RunList, useHeld } from "./Runs";
import { blank, setDraft, type useScheduled } from "./store";
import { WhenCard } from "./When";

type Change = Partial<Given & Pick<Schedule, "on">>;
type Row = { id: string; title: string };
type Props = { pc: string; all: ReturnType<typeof useScheduled>; saved: Schedule; fresh: boolean; ran: (Ran & { row?: Row })[]; onOpen: (id: string) => void; onChat: (id: string, title: string) => void; onBack: () => void };

const EXAMPLES = SCHEDULE_STARTERS.filter((each) => each.when);
const DASHES = "A message can't start with --";

/** When a schedule not saved yet would first run, as Rust says; asked again once that passes. */
function useFirstRun(pc: string, ready: boolean, when: string | null): number | null {
  const [said, setSaid] = useState<{ when: string; next: number } | null>(null);
  useEffect(() => {
    if (!when || !ready) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const read = () =>
      void forMac(pc).run(["schedule", "next", when]).then((reply) => {
        if (!live || !reply.ok || typeof reply.next !== "number") return;
        setSaid({ when, next: reply.next });
        timer = setTimeout(read, Math.min(Math.max(reply.next - Date.now(), 1000), 2 ** 31 - 1));
      });
    read();
    return () => ((live = false), clearTimeout(timer));
  }, [pc, ready, when]);
  return said && said.when === when ? said.next : null;
}

export function Editor({ pc, all, saved, fresh, ran, onOpen, onChat, onBack }: Props) {
  const { kept, ready, saving, failed, rows, projects } = all;
  // What Rust wouldn't take yet, and the name as it's typed, are kept here till they can go.
  const [local, setLocal] = useState<Unsent>({});
  const [more, setMore] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const each = { ...saved, ...local };
  const form = useForm(pc, ready, each.start, { rows, projects });
  const held = useHeld(pc, saved, fresh || !ready);

  const change = ({ on, ...given }: Change, typed = false) => {
    if (fresh) return setDraft(pc, { ...saved, ...given });
    if (on !== undefined) kept.setOn(saved.id, on);
    const { kept: stays, goes } = toSend(local, given, typed);
    // The computer reads words that start with `--` as a flag.
    if (goes.start && textOf(goes.start).startsWith("--")) (stays.start = goes.start), delete goes.start;
    setLocal(stays);
    if (Object.keys(goes).length) kept.edit(saved.id, goes, typed);
  };

  const text = textOf(each.start);
  const empty = !text.trim();
  const dashes = text.startsWith("--");
  const named = each.name.trim() || nameOf(text);
  const name = named || "this schedule";
  const timed = takes.when(each.when);
  const first = useFirstRun(pc, ready, fresh && timed ? JSON.stringify(each.when) : null);
  const next = fresh ? first : each.next;
  const running = ran.some((run) => run.end === "working");
  const asking = ran.find((run) => run.end === "needs");
  const state = stateOf(saved, ran, Date.now());
  const args = empty || dashes ? null : form.args;

  const pickProject = async () => {
    const byName = [...projects].sort((a, b) => a.name.localeCompare(b.name));
    const at = await pick({ title: W.project, options: [...byName.map((one) => one.name), W.noProject], selected: form.project ? byName.findIndex((one) => one.id === form.project!.id) : byName.length });
    if (at === null || byName[at]?.id === form.project?.id) return;
    change({ start: withProject(each.start, byName[at]?.id ?? null, scratch()[2]) });
  };
  const add = (on: boolean) => {
    if (!args) return;
    kept.add({ ...each, on, next, name: named, start: args });
    if (!on) kept.run(each.id);
  };
  const copy = () => {
    const { id } = blank();
    kept.add({ ...saved, id, name: `${name} copy`, on: false }, saved.id);
    onOpen(id);
  };
  const wrong = dashes ? DASHES : fresh && !empty ? (form.blocked ?? (form.groups && !form.value ? "No models yet" : undefined)) : undefined;

  return (
    <>
      {failed ? <Failed error={W.failed(failed)} action={W.dismiss} onAction={kept.dismiss} /> : null}
      {!ready ? <Text accessibilityLiveRegion="polite" style={group.detail}>{W.offline}</Text> : null}
      <View style={{ gap: 4 }}>
        <Input bare label={W.name} placeholder={nameOf(text) || W.new} value={each.name} returnKeyType="done" textStyle={s.name} onChange={(name) => change({ name }, true)} onBlur={() => local.name !== undefined && (local.name.trim() ? setLocal(({ name: _, ...rest }) => rest) : change({ name: nameOf(text) }))} />
        <Input bare multiline label="Task" placeholder="What should an agent do each time?" value={text} textStyle={s.task} onChange={(words) => change({ start: withText(each.start, words) }, true)} />
      </View>
      {wrong ? <Text accessibilityRole="alert" style={s.wrong}>{wrong}</Text> : null}
      {asking?.row ? <DialogButton title={W.waits} variant="secondary" size="lg" onPress={() => onChat(asking.row!.id, asking.row!.title)} /> : null}
      {fresh && empty ? (
        <Card>
          {EXAMPLES.map((example) => (
            <ListRow key={example.name} icon={icon(Clock)} title={example.name} line={example.line} onPress={() => change({ start: withText(each.start, example.prompt), when: example.when! })} />
          ))}
        </Card>
      ) : null}
      <WhenCard when={each.when} onWhen={(when, typed) => change({ when }, typed)} />
      <Text accessibilityLiveRegion="polite" style={[group.detail, s.next]}>{nextLine(each, next)}</Text>
      <Card>
        {!fresh ? <ListRow key="on" icon={<Mark kind={state.kind} />} title={W.on} line={saving ? "Saving…" : state.words || undefined} end={<Switch label={W.on} on={each.on && !each.archived} onChange={(on) => change({ on })} />} /> : null}
        <PickRow key="project" label={W.project} shown={form.project?.name ?? W.noProject} onPress={() => void pickProject()} />
        <PickRow key="more" label="More options" line={!more && optionsOf(form, each)} shown={more ? "Hide" : "Show"} onPress={() => setMore(!more)} />
      </Card>
      {more ? <Options pc={pc} ready={ready} form={form} start={each.start} same={each.same} limit={each.limit} decide={each.decide} onChange={change} /> : null}
      {fresh ? (
        <View style={{ gap: 10 }}>
          <DialogButton title="Schedule" size="lg" disabled={!args || !timed || !ready} onPress={() => (haptic.success(), add(true))} />
          <DialogButton title="Try it once now" variant="secondary" size="lg" disabled={!args || !timed || !ready} onPress={() => add(false)} />
          <Text style={[group.detail, s.next]}>Try it once now saves it paused and runs it.</Text>
          {!empty || each.name ? <DialogButton title="Discard" variant="ghost" size="lg" onPress={() => (setDraft(pc, blank(projectOf(each))), onBack())} /> : null}
        </View>
      ) : (
        <>
          <DialogButton title={W.runNow} variant="secondary" size="lg" disabled={!ready || running || Boolean(asking) || empty} onPress={() => kept.run(saved.id)} />
          <Heading title={W.runs} />
          <RunList ran={ran} held={held} onChat={onChat} />
          <Card>
            <ListRow key="copy" title="Duplicate" onPress={copy} />
            <ListRow key="delete" title={W.delete} tone={color.destructive} onPress={() => setDeleting(true)} />
          </Card>
        </>
      )}
      {deleting ? <DeleteSheet name={name} ran={ran} held={held} onClose={() => setDeleting(false)} onDelete={(unmerged, said) => (setDeleting(false), kept.remove(saved.id, unmerged), onBack(), say(said))} /> : null}
    </>
  );
}

const s = StyleSheet.create({
  name: { fontSize: 22, fontWeight: fontWeight.semibold },
  task: { fontSize: 17, minHeight: 72 },
  wrong: { fontSize: 15, color: color.destructive },
  next: { paddingHorizontal: 4 },
});
