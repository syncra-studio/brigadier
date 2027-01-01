import { useState } from "react";

import { Checkbox } from "../components/checkbox";
import { ConfirmDialog, LONG_CONFIRM } from "../components/confirm-dialog";
import { Dialog, DialogContent } from "../components/dialog";
import { showToast } from "../components/toast";
import { store } from "../onboarding/api";
import { DeleteForm } from "../sessions/archived";
import { deletes, type Held, runDay, timeWords } from "../../../shared/scheduled";
import { plural } from "../../../shared/words";
import { schedulePlace } from "./route";
import { type Brief, type Ran, useBriefs, useHeld } from "./state";
import { deleteSchedule, forgetRuns } from "./store";

/** What's asked about: a schedule, or one of its runs. */
type Asking = { schedule: string; run?: Ran };
const asking = store<Asking | null>(null);
export const askDelete = (what: Asking) => asking.set(what);
const close = () => asking.set(null);

/** Where Scheduled's deletes ask first, mounted once by the sidebar: what goes, and what stays. */
export function ScheduleDeleteAsk() {
  const ask = asking.use();
  return ask && <Ask key={ask.schedule} {...ask} />;
}

function Ask({ schedule, run }: Asking) {
  const brief = useBriefs()?.find((one) => one.each.id === schedule);
  if (!brief) return null;
  if (!run) return <DeleteBrief brief={brief} />;
  if (!run.row)
    return (
      <ConfirmDialog
        open
        onOpenChange={close}
        title={run.end === "missed" ? "Delete this missed time?" : "Delete this failed time?"}
        description={`${runDay(run.at)} ${timeWords(run.at)}. The schedule stays.`}
        confirm="Delete"
        destructive
        onConfirm={() => (close(), forgetRuns(schedule, [run.run.due]))}
      />
    );
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent showCloseButton={false}>
        <DeleteForm rows={[run.row]} about={`${brief.ran.filter((one) => one.row?.id === run.row!.id).length > 1 ? "Everything in this chat goes, with its files." : "Its chat and files go."} The schedule stays.`} onClose={close} />
      </DialogContent>
    </Dialog>
  );
}

function DeleteBrief({ brief: { each, name, ran } }: { brief: Brief }) {
  const onDelete = (unmerged: string[], words: string) => {
    if (schedulePlace.get().item === each.id) schedulePlace.set({});
    deleteSchedule(each.id, unmerged);
    showToast(words);
  };
  return <DeleteSchedule name={name} ran={ran} held={useHeld(each)} onClose={close} onDelete={onDelete} />;
}

type Props = { name: string; ran: Ran[]; /** What its chats hold; null till Rust says. */ held: Held[] | null; onClose: () => void; /** `unmerged`: the chats whose unmerged work goes too. */ onDelete: (unmerged: string[], words: string) => void };
/** Asks before a schedule goes, with what goes and what stays. */
export function DeleteSchedule({ name, ran, held, onClose, onDelete }: Props) {
  const [too, setToo] = useState<string[]>([]);
  const { kept, goes, size, chats, stops } = deletes(ran, held, too);
  const stays = kept.length > too.length;
  const confirm = () => {
    onClose();
    onDelete(too, `${name} deleted${goes.length ? `, ${size} freed` : ""}.${stays ? " Its unmerged work is in Recents." : ""}`);
  };
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      frame={LONG_CONFIRM}
      title={`Delete ${name}?`}
      description={`The schedule won't run again.${stops ? " The chat working now stops." : ""}`}
      confirm={goes.length ? `Delete and free ${size}` : "Delete"}
      destructive
      onConfirm={confirm}
    >
      {chats + kept.length > 0 && (
        <div className="flex max-h-96 flex-col gap-3 overflow-y-auto text-label">
          {chats > 0 && (
            <ul className="flex list-disc flex-col gap-1 ps-4.5 marker:text-faint-foreground">
              <li>
                {chats === 1 ? "Its chat goes" : `Its ${plural(chats, "chat")} go`}, with everything said in {chats === 1 ? "it" : "them"}.
              </li>
              <li>
                {chats === 1 ? "Its" : "Their"} files go, {held ? size : "being measured"}.
              </li>
            </ul>
          )}
          {kept.map(({ chat, unmerged }) => (
            <div key={chat} className="flex flex-col gap-2 rounded-control bg-fill-subtle px-3 py-2.5">
              <p>
                {too.includes(chat) ? "This unmerged work goes too" : "This unmerged work is kept, in Recents"}: <span className="font-medium break-words">{unmerged!.name}</span>
                {unmerged!.files > 0 && `, ${plural(unmerged!.files, "file")}`}.
              </p>
              <label className="flex w-fit cursor-pointer items-center gap-2">
                <Checkbox checked={too.includes(chat)} onCheckedChange={(next) => setToo(next ? [...too, chat] : too.filter((one) => one !== chat))} />
                Delete it too
              </label>
            </div>
          ))}
        </div>
      )}
    </ConfirmDialog>
  );
}
