// Mockup B, "By project": what can go said in one line with its button, then the space by project, each opening
// to its chats; Largest chats becomes this.
import { useState } from "react";

import { Button } from "../../src/components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../../src/components/collapsible";
import { cx } from "../../src/components/cx";
import { SettingsCard } from "../../src/components/settings-card";
import { ChevronRight, Folder, Sparkle } from "../../src/icons";
import { SettingsPage, SettingsSection } from "../../src/settings/parts";
import { type Chat, KINDS, PER_CHAT, gb } from "../../src/settings/storage-data";
import { Marks, Recount, ShareBar, Size, TotalBar, titleOf } from "../../src/settings/storage-parts";
import { chats, show, storage } from "./fake";

const projects = Object.entries(Object.groupBy(chats, (chat) => chat.project ?? "Chats"))
  .map(([name, list]) => ({ name, chats: list!.sort((a, b) => storage.chatSize(b) - storage.chatSize(a)), size: list!.reduce((sum, chat) => sum + storage.chatSize(chat), 0) }))
  .sort((a, b) => b.size - a.size);
const largest = projects[0].size;

function Project({ name, chats, size }: (typeof projects)[number]) {
  const [open, setOpen] = useState(false);
  const can = chats.reduce((sum, chat) => sum + storage.freeableIn(chat), 0);
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-start hover:bg-fill-faint focus-visible:focus-ring">
        <ChevronRight className={cx("size-icon-sm shrink-0 text-quiet-foreground transition-transform", open && "rotate-90")} />
        <Folder aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
        <span className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="flex items-baseline gap-2">
            <span className="truncate text-label font-medium">{name}</span>
            <span className="text-xs text-quiet-foreground">
              {chats.length} {chats.length === 1 ? "chat" : "chats"}
              {can > 0 && ` · ${gb(can)} can go`}
            </span>
          </span>
          <ShareBar thin label={name} parts={PER_CHAT.map((kind) => ({ kind, size: chats.reduce((sum, chat) => sum + storage.chatSize(chat, kind), 0) }))} rest={largest - size} />
        </span>
        <Size value={size} />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="flex flex-col pb-2">
          {chats.map((chat: Chat) => (
            <li key={chat.id} className="flex items-center gap-3 py-1.5 ps-16 pe-4">
              <span className="min-w-0 truncate text-label">{titleOf(chat)}</span>
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <Marks holder={chat} />
              </span>
              <Size value={storage.chatSize(chat)} className="text-quiet-foreground" />
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function B() {
  const can = storage.freeable();
  return (
    <SettingsPage title="Storage" description={`Brigadier uses ${gb(storage.total)}. ${Math.round((storage.disk ?? 0) / 1e9)} GB is free on this computer.`} actions={<Recount storage={storage} online />}>
      <SettingsCard>
          <div className="flex flex-col gap-3 px-4 py-3.5">
            <TotalBar storage={storage} />
            <ul className="flex flex-wrap gap-x-5 gap-y-1.5">
              {KINDS.map(({ kind, label, fill }) => (
                <li key={kind} className="flex items-center gap-1.5 text-xs text-quiet-foreground">
                  <span aria-hidden className={cx("size-2 rounded-capsule", fill)} />
                  {label} <span className="text-foreground tabular-nums">{gb(storage.kindSize(kind))}</span>
                </li>
              ))}
            </ul>
          </div>
        <div className="flex items-center gap-3 px-4 py-3.5">
          <Sparkle aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-label font-medium">{gb(can)} can go</span>
            <span className="text-xs text-quiet-foreground">Finished workers' build files and archived chats' leftovers. Chats and unmerged work stay.</span>
          </span>
          <Button size="sm">Free up {gb(can)}</Button>
        </div>
      </SettingsCard>
      <SettingsSection title="By project">
        <SettingsCard>
          {projects.map((project) => (
            <Project key={project.name} {...project} />
          ))}
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  );
}

show(<B />);
