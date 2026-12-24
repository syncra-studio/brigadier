import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { Checkbox } from "../components/checkbox";
import type { Schedule } from "../../../shared/schedules";
import { deletes } from "../../../shared/scheduled";
import type { Held, Ran } from "./state";

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** Asked right on the page: what goes, how much room it frees, and what stays. `held`: null till Rust says what its chats hold. */
export function DeleteAsk({ schedule, name, ran, held, onCancel, onDelete }: { schedule: Schedule; name: string; ran: Ran[]; held: Held[] | null; onCancel: () => void; /** `unmerged`: the chats whose unmerged work goes too. */ onDelete: (unmerged: string[], said: string) => void }) {
  const [too, setToo] = useState<string[]>([]);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => void cancel.current?.focus(), []);
  const { kept, goes, size, chats, runs: started, stops } = deletes(ran, held, too);
  const stays = kept.length - too.length;
  const said = `${name} deleted${goes.length ? `, ${size} freed` : ""}.${stays ? ` Its unmerged work is in Recents.` : ""}`;
  return (
    <div role="group" aria-label={`Delete ${name}?`} onKeyDown={(event) => event.key === "Escape" && (event.stopPropagation(), onCancel())} className="mt-2 mb-6 flex shrink-0 flex-col gap-3 rounded-settings border border-divider bg-destructive-wash p-4 text-label">
      <h2 className="text-sm font-semibold">Delete {name}?</h2>
      <ul className="flex list-disc flex-col gap-1 ps-4.5 marker:text-faint-foreground">
        <li>
          The schedule. It won't run again.
          {stops && " The run going on now stops."}
        </li>
        {chats > 0 && (
          <li>
            {chats === 1 ? "Its chat" : `Its ${plural(chats, "chat")}`}, with what {started === 1 ? "its run" : `all ${started} runs`} said.
          </li>
        )}
        {chats > 0 && (
          <li>
            {chats === 1 ? "Its" : "Their"} files, {held ? size : "being measured"}.
          </li>
        )}
      </ul>
      {kept.map(({ chat, unmerged }) => {
        const goesToo = too.includes(chat);
        return (
          <div key={chat} className="flex flex-col gap-2 rounded-control bg-fill-subtle px-3 py-2.5">
            <p>
              {goesToo ? "This unmerged work goes too" : "This unmerged work is kept, in Recents"}: <span className="font-medium">{unmerged!.name}</span>
              {unmerged!.files > 0 && `, ${plural(unmerged!.files, "file")}`}.
            </p>
            <label className="flex w-fit cursor-pointer items-center gap-2">
              <Checkbox checked={goesToo} onCheckedChange={(next) => setToo(next ? [...too, chat] : too.filter((each) => each !== chat))} />
              Delete it too
            </label>
          </div>
        );
      })}
      <div className="flex justify-end gap-2">
        <Button ref={cancel} size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="destructive" onClick={() => onDelete(too, said)}>
          {goes.length ? `Delete and free ${size}` : "Delete"}
        </Button>
      </div>
    </div>
  );
}
