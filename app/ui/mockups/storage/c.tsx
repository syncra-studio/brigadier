// Mockup C, "Kind by kind": each kind a row saying what it is, its size and what can be done with it, then one
// button for all that can go; Largest chats becomes the three that archiving would free most.
import { Button } from "../../src/components/button";
import { cx } from "../../src/components/cx";
import { SettingsCard } from "../../src/components/settings-card";
import { Archive } from "../../src/icons";
import { SettingsPage, SettingsSection } from "../../src/settings/parts";
import { type Kind, KINDS, gb } from "../../src/settings/storage-data";
import { Recount, Size, Stays, TotalBar, titleOf } from "../../src/settings/storage-parts";
import { chats, counted, show, storage } from "./fake";

const holders = chats.flatMap((chat) => [chat, ...chat.workers]);
const canGo = (kind: Kind) => holders.reduce((sum, holder) => sum + (holder.goes[kind as "build"] ? (counted.sizes[kind as "build"]?.[holder.id] ?? 0) : 0), 0);

const WHAT: Record<Kind, string> = {
  build: "Made by builds in workers' worktrees. The next build makes them again.",
  worktrees: "Each chat's and worker's copy of its project.",
  temp: "Scratch files agents leave while they work.",
  history: "Every chat's messages. They go only with the chat.",
  browser: "Brigadier's browser: sign-ins, cookies and its cache.",
  programs: "The agents' command line tools Brigadier set up.",
};

function Action({ kind }: { kind: Kind }) {
  if (kind === "browser")
    return (
      <Button variant="link-blue" size="inline">
        Clear in Browser
      </Button>
    );
  const can = canGo(kind);
  return <span className={cx("text-xs", can > 0 ? "text-foreground" : "text-quiet-foreground")}>{can > 0 ? `${gb(can)} can go` : "Kept"}</span>;
}

// Chats not at work whose archiving lets their leftovers go: shortcut: guessed as their build, temp and worktrees.
const archivable = chats
  .filter((chat) => !chat.archived && !chat.working && !chat.workers.some((each) => each.working || each.unmerged))
  .map((chat) => ({ chat, size: storage.chatSize(chat) - storage.chatSize(chat, "history") }))
  .sort((a, b) => b.size - a.size)
  .slice(0, 3);

function C() {
  const can = storage.freeable();
  return (
    <SettingsPage title="Storage" description={`Brigadier uses ${gb(storage.total)}. ${Math.round((storage.disk ?? 0) / 1e9)} GB is free on this computer.`} actions={<Recount storage={storage} online />}>
      <SettingsSection title="What it is">
        <SettingsCard>
          <div className="px-4 py-3.5">
            <TotalBar storage={storage} />
          </div>
          {KINDS.map(({ kind, label, fill }) => (
            <div key={kind} className="flex items-center gap-3 px-4 py-3">
              <span aria-hidden className={cx("size-3 shrink-0 rounded-sm", fill)} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-label font-medium">{label}</span>
                <span className="truncate text-xs text-quiet-foreground">{WHAT[kind]}</span>
              </span>
              <span className="w-28 shrink-0 text-end">
                <Action kind={kind} />
              </span>
              <Size value={storage.kindSize(kind)} className="w-16 text-end" />
            </div>
          ))}
          <div className="flex items-center gap-6 px-4 py-3">
            <span className="min-w-0 flex-1">
              <Stays />
            </span>
            <Button size="sm">Free up {gb(can)}</Button>
          </div>
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Archive to free more" description="Chats nothing is working in. Archiving lets their worktree and build files go; unarchive brings them back.">
        <SettingsCard>
          {archivable.map(({ chat, size }) => (
            <div key={chat.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-label font-medium">{titleOf(chat)}</span>
                <span className="text-xs text-quiet-foreground">{chat.project ?? "Chats"}</span>
              </span>
              <span className="text-xs text-quiet-foreground">{gb(size)} would go</span>
              <Button variant="soft" size="sm">
                <Archive aria-hidden />
                Archive
              </Button>
            </div>
          ))}
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  );
}

show(<C />);
