// A schedule's past runs, newest first, and what deleting it takes: the desktop's scheduled/runs.tsx and delete.tsx.
import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { deletes, endName, type Held, type Ran, runKey, runTime, SCHEDULE_WORDS as W, tookWords, unmergedIn } from "../../../app/shared/scheduled";
import type { Schedule } from "../../../app/shared/schedules";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { Card as Plain, Switch } from "../kit";
import { Card, chevron, group, ListRow } from "../sheets/group";
import { Sheet } from "../sheets/Sheet";
import { color } from "../theme";
import { Mark } from "./parts";

const LATEST = 5;

/** What its chats hold on the computer, asked again as a run comes or ends; null till it says. */
export function useHeld(pc: string, schedule: Schedule, off: boolean): Held[] | null {
  const [held, setHeld] = useState<Held[] | null>(null);
  const moved = schedule.runs.map((run) => `${run.session}:${run.how}`).join(" ");
  useEffect(() => {
    if (!schedule.runs.some((run) => run.session)) return setHeld([]);
    if (off) return;
    let gone = false;
    void forMac(pc).run(["schedule", "holds", schedule.id]).then((reply) => !gone && reply.ok && setHeld(reply.chats ?? []));
    return () => void (gone = true);
  }, [pc, schedule.id, moved, off]);
  return held;
}

export function RunList<R extends Ran & { row?: { id: string; title: string } }>({ ran, held, onChat }: { ran: R[]; held: Held[] | null; onChat: (id: string, title: string) => void }) {
  const [all, setAll] = useState(false);
  if (!ran.length) return <Text style={group.detail}>{W.noRuns}</Text>;
  return (
    <Card>
      {(all ? ran : ran.slice(0, LATEST)).map((each) => {
        const { run, at, end, said, row } = each;
        const line = [runTime(at), run.took !== undefined && `took ${tookWords(run.took)}`, unmergedIn(held, ran, each) && "unmerged work", run.session && !row && W.chatGone.toLowerCase()].filter(Boolean).join(" · ");
        return <ListRow key={runKey(each)} icon={<Mark kind={end} />} title={said} line={line} label={`${endName(end)}. ${said}. ${line}`} end={row ? chevron : null} onPress={row ? () => onChat(row.id, row.title) : undefined} />;
      })}
      {!all && ran.length > LATEST ? <ListRow key="all" icon={null} title={`Show all ${ran.length}`} tone={color.link} onPress={() => setAll(true)} /> : null}
    </Card>
  );
}

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** What goes, how much room it frees, and what stays. `onDelete`: the chats whose unmerged work goes too, and what to say of it. */
export function DeleteSheet({ name, ran, held, onClose, onDelete }: { name: string; ran: Ran[]; held: Held[] | null; onClose: () => void; onDelete: (unmerged: string[], said: string) => void }) {
  const [too, setToo] = useState<string[]>([]);
  const { kept, goes, size, chats, runs, stops } = deletes(ran, held, too);
  const said = `${name} deleted${goes.length ? `, ${size} freed` : ""}.${kept.length > too.length ? " Its unmerged work is in Recents." : ""}`;
  return (
    <Sheet fit title={`Delete ${name}?`} onClose={onClose} footer={<DialogButton title={goes.length ? `Delete and free ${size}` : "Delete"} variant="destructive" size="lg" onPress={() => onDelete(too, said)} />}>
      <View style={{ gap: 8 }}>
        <Text style={s.line}>The schedule. It won't run again.{stops ? " The run going on now stops." : ""}</Text>
        {chats > 0 ? <Text style={s.line}>{chats === 1 ? "Its chat" : `Its ${plural(chats, "chat")}`}, with what {runs === 1 ? "its run" : `all ${runs} runs`} said.</Text> : null}
        {chats > 0 ? <Text style={s.line}>{chats === 1 ? "Its" : "Their"} files, {held ? size : "being measured"}.</Text> : null}
      </View>
      {kept.map(({ chat, unmerged }) => {
        const goesToo = too.includes(chat);
        return (
          <Plain key={chat}>
            <Text style={[s.line, s.kept]}>
              {goesToo ? "This unmerged work goes too" : "This unmerged work is kept, in Recents"}: {unmerged!.name}{unmerged!.files > 0 ? `, ${plural(unmerged!.files, "file")}` : ""}.
            </Text>
            <ListRow title="Delete it too" end={<Switch label={`Delete ${unmerged!.name} too`} on={goesToo} onChange={(on) => setToo(on ? [...too, chat] : too.filter((each) => each !== chat))} />} />
          </Plain>
        );
      })}
    </Sheet>
  );
}

const s = StyleSheet.create({
  line: { fontSize: 15, color: color.foreground },
  kept: { paddingHorizontal: 16, paddingVertical: 12 },
});
