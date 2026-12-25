// The open thread's sheets, one at a time: from the header's ⋯ (changes, files, notes, terminal, background, plan, pull
// requests, actions, sources, tabs), a message's Edit (rewind to it) or an answer's Fork [D66], a `!` command's row (its output), a reply's file
// (it, read only) or a Mockups board's card (the board). A held message selects its
// text, so nothing hangs on that.
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { Alert } from "react-native";
import type { Frame } from "../../../app/shared/client";
import type { Draft } from "../../../app/shared/draft";
import { failure } from "../../../app/shared/session/run";
import { Clock, Compare, Dock, EditPencil, Folder, Globe, Link, PlayCircle, PullRequestOpen, StickyNote, Tasks } from "../../../app/ui/src/icons";
import { TAB_NAMES } from "../../../app/shared/tabs";
import { TERMINAL_WORDS } from "../../../app/shared/terminal";
import { forcePushWords } from "../../../app/shared/update";
import { signed } from "../act/act";
import { Confirm } from "../act/Confirm";
import { newId } from "../compose/state";
import { Fork } from "../fork/Fork";
import { lists, thread } from "../mac/mac";
import { macNow } from "../link";
import { type Power, refusal } from "../powers/powers";
import { lostRewinds, Rewind } from "../rewind/Rewind";
import { Actions } from "./Actions";
import { Background } from "./Background";
import { Changes, FileSheet } from "./Changes";
import { Files } from "./Files";
import { BoardSheet } from "./Board";
import { Notes } from "./Notes";
import { Plan } from "./Plan";
import { openTerminal, Tabs } from "./Tabs";
import { AttachPr, CreatePr, prCreated, Prs, PrView } from "./Prs";
import { MenuItem, MenuLabel, MenuSheet, SheetFlow } from "./Sheet";
import { ShellOutput } from "./Shell";
import { Servers } from "./Servers";
import { Sources } from "./Sources";
import { Workers } from "../workers/Workers";
import { TeamGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { Search } from "../../../app/ui/src/icons/tab";
import { finding } from "../thread/Find";
import { AttachmentSheet } from "../thread/Attachment";
import { TerminalScreen, Terminals } from "./Terminal";

import { type Open, sheet } from "./open";
import { Live } from "../browser/Live";
import { DeviceScreen } from "../device/DeviceScreen";

/** Create PR's `asked` again as a force push of the branch and remote a rebased refusal named, only while origin still has its lease. */
function forcePower(asked: Power, reply: Frame): Power {
  const [remote, branch] = [String(reply.remote), String(reply.branch)];
  const { title, body } = forcePushWords(branch, remote);
  return {
    title,
    body: `${String(reply.why)} ${body}`,
    shown: `git push --force-with-lease ${remote} ${branch}\n\n${asked.shown}`,
    args: [...asked.args, "--force-remote", remote, "--force-branch", branch, "--force-lease", String(reply.lease)],
    confirm: "Force push",
    destructive: true,
  };
}

/** The ⋯ menu from the bottom: the sheets (the `-screen menu` sample; the header's ⋯ is iOS's own menu). */
export function sessionMenu(id: string) {
  sheet.set({ kind: "menu", id });
}

const ICON = "size-icon-md text-muted-foreground";

/**
 * The ⋯ menu's Rewind: the rewinds whose answer was lost first (their message may be gone already), to try again; then
 * the user's messages Rust says a rewind can go back to, newest first.
 */
export function rewindsOf(id: string): { key: string; title: string; open: Open }[] {
  const session = thread.get()?.id === id ? thread.get()?.session : null;
  const can = new Set(session?.rewind ?? []);
  const messages = (session?.items ?? []).flatMap((item) => (item.kind === "message" && item.role === "user" && item.cid && can.has(item.cid) ? [{ ...item, cid: item.cid }] : [])).reverse().slice(0, 8);
  const label = (text: string, draft?: Draft | null) => (draft?.shell ? `!${draft.shell}` : text).replace(/\s+/g, " ").slice(0, 60) || "Message";
  const lost = lostRewinds.get().filter((each) => each.mac === macNow() && each.id === id);
  return [
    ...lost.map((each) => ({ key: each.op, title: `Try again: ${label(each.text, each.draft)}`, open: { kind: "rewind", cid: each.cid, text: each.text, draft: each.draft, lost: each } as const })),
    ...messages.map((item) => ({ key: item.cid, title: label(item.text, item.draft), open: { kind: "rewind", cid: item.cid, text: item.text, draft: item.draft } as const })),
  ];
}

/** The ⋯ menu as the desktop's DropdownMenu, from the bottom. A pick opens its sheet once the menu has gone: iOS shows one at a time. */
function SessionMenu({ id, rewinds }: { id: string; rewinds: boolean }) {
  const [next, setNext] = useState<Open | null | undefined>(undefined);
  const go = (each: Open | null) => setNext(each);
  const back = rewinds ? rewindsOf(id) : [];
  return (
    <MenuSheet visible={next === undefined} onClose={() => go(null)} onDismiss={() => sheet.set(next ? { ...next, id } : null)}>
      {rewinds ? (
        <>
          <MenuLabel>Rewind to this message</MenuLabel>
          {back.length === 0 ? <MenuLabel>No message to rewind to yet.</MenuLabel> : null}
          {back.map((each) => <MenuItem key={each.key} icon={<EditPencil className={ICON} />} title={each.title} onPress={() => go(each.open)} />)}
        </>
      ) : (
        <>
          <MenuItem icon={<Compare className={ICON} />} title="Changes" onPress={() => go({ kind: "changes" })} />
          <MenuItem icon={<Folder className={ICON} />} title="Files" onPress={() => go({ kind: "files" })} />
          <MenuItem icon={<StickyNote className={ICON} />} title="Notes" onPress={() => go({ kind: "notes" })} />
          <MenuItem icon={<Dock className={ICON} />} title={TERMINAL_WORDS.name} onPress={() => go({ kind: "terminals" })} />
          <MenuItem icon={<Clock className={ICON} />} title="Background" onPress={() => go({ kind: "background" })} />
          <MenuItem icon={<Globe className={ICON} />} title="Tabs" onPress={() => go({ kind: "tabs" })} />
          <MenuItem icon={<Tasks className={ICON} />} title="Plan" onPress={() => go({ kind: "plan" })} />
          <MenuItem icon={<PullRequestOpen className={ICON} />} title="Pull requests" onPress={() => go({ kind: "prs" })} />
          <MenuItem icon={<PlayCircle className={ICON} />} title={TAB_NAMES.actions} onPress={() => go({ kind: "actions" })} />
          <MenuItem icon={<Link className={ICON} />} title="Sources" onPress={() => go({ kind: "sources" })} />
          <MenuItem icon={<TeamGlyph className="size-icon-md" />} title="Workers" onPress={() => go({ kind: "workers" })} />
          <MenuItem icon={<Search className={ICON} />} title="Find in chat" onPress={() => (finding.set(id), go(null))} />
        </>
      )}
    </MenuSheet>
  );
}

/** Whether session `id` is `lead` or one of its workers, theirs too. */
function under(id: string, lead: string): boolean {
  const rows = lists.get().rows;
  for (let at: string | undefined = id, hops = 0; at && hops < 32; at = rows.find((row) => row.id === at)?.worker?.parent, hops++) if (at === lead) return true;
  return false;
}

/** Session `id`'s sheet, under its thread; `onOpen` opens another session in its place (a fork). */
export function Sheets({ id: lead, onOpen }: { id: string; onOpen: (id: string, title: string) => void }) {
  const open = useSyncExternalStore(sheet.subscribe, sheet.get);
  if (!open || !under(open.id, lead)) return null;
  // A worker's page opens its own files and links under its id: they show here, and closing goes back to its page.
  const id = open.id;
  const close = () => sheet.set(id === lead || open.kind === "workers" ? null : { id: lead, kind: "workers", worker: id });
  const backToTabs = () => sheet.set({ id, kind: "tabs" });
  const inTabs = (fromTabs: boolean | undefined, child: ReactNode) => (fromTabs ? <SheetFlow key="tabs" onBack={backToTabs}>{child}</SheetFlow> : child);
  switch (open.kind) {
    case "changes":
      return inTabs(open.fromTabs, <Changes id={id} file={open.file} scope={open.scope} onClose={close} />);
    case "file":
      return inTabs(open.fromTabs, <FileSheet key={`${open.path}:${open.line ?? ""}`} id={id} path={open.path} line={open.line} shut={open.shut} onClose={close} />);
    case "notes":
      // A note's chat it has opens at once; a new one starts an agent, signed with no prompt.
      return inTabs(
        open.fromTabs,
        <Notes
          id={id}
          note={open.note}
          onClose={close}
          onChat={(note, name, chat) =>
            chat
              ? (close(), onOpen(chat, name))
              : void signed(["note", id, "chat", note, newId()]).then((reply) => {
                  if (!reply.ok) return Alert.alert("Couldn't start the chat", failure(reply));
                  close();
                  onOpen(String(reply.chat), name);
                })
          }
        />,
      );
    case "files":
      return inTabs(open.fromTabs, <Files id={id} file={open.file} at={open.at} mac={open.mac} onClose={close} />);
    // A flow's pages share one sheet: moving between them doesn't drop it [D86 D114].
    case "terminals":
      return (
        <SheetFlow key={open.fromTabs ? "tabs" : "terminals"} onBack={open.fromTabs ? backToTabs : undefined}>
          <Terminals
            id={id}
            onClose={close}
            onOpen={(tab) => openTerminal(id, { ...tab, fromTabs: open.fromTabs })}
          />
        </SheetFlow>
      );
    case "terminal":
      return (
        <TerminalScreen
          key={open.tab}
          id={id}
          tab={open.tab}
          name={open.name}
          start={open.start}
          onBack={open.fromTabs ? backToTabs : () => sheet.set({ id, kind: "terminals" })}
          onClose={close}
          onClosed={() => sheet.set({ id, kind: open.fromTabs ? "tabs" : "terminals" })}
        />
      );
    case "background":
      return inTabs(open.fromTabs, <Background id={id} onClose={close} />);
    case "plan":
      return inTabs(open.fromTabs, <Plan id={id} onClose={close} />);
    case "tabs":
      return <SheetFlow key="tabs"><Tabs id={id} onClose={close} /></SheetFlow>;
    case "screen":
      return <Live key={open.tab} id={id} tab={open.tab} onBack={backToTabs} onClose={close} />;
    case "device":
      return <DeviceScreen id={id} initialDevice={open.device} onBack={open.fromTabs ? backToTabs : undefined} onClose={close} onOpenChat={(chat, title) => (close(), onOpen(chat, title))} />;
    case "shell":
      return <ShellOutput key={open.cmd} id={id} cmd={open.cmd} command={open.command} onClose={close} />;
    case "rewind":
      return <Rewind key={open.lost?.op ?? open.cid} id={id} cid={open.cid} text={open.text} draft={open.draft} lost={open.lost} onBack={open.fromTabs ? backToTabs : undefined} onClose={close} />;
    case "fork":
      return <Fork id={id} at={open.at} onForked={onOpen} onClose={close} />;
    case "prs":
      return (
        <SheetFlow key={open.fromTabs ? "tabs" : "prs"} onBack={open.fromTabs ? backToTabs : undefined}>
          <Prs
            id={id}
            onClose={close}
            onOpen={(pr) => sheet.set({ id, kind: "pr", pr, fromTabs: open.fromTabs, fromPrs: true })}
            onAttach={() => sheet.set({ id, kind: "pr-attach", fromTabs: open.fromTabs })}
            onCreate={() => sheet.set({ id, kind: "pr-create", fromTabs: open.fromTabs })}
          />
        </SheetFlow>
      );
    case "actions":
      return <SheetFlow key={open.fromTabs ? "tabs" : "actions"} onBack={open.fromTabs ? backToTabs : undefined}><Actions id={id} onClose={close} /></SheetFlow>;
    case "pr": {
      const backPr = open.fromPrs ? () => sheet.set({ id, kind: "prs", fromTabs: open.fromTabs }) : open.fromTabs ? backToTabs : () => sheet.set({ id, kind: "prs" });
      return <SheetFlow key={open.fromTabs ? "tabs" : "prs"} onBack={backPr}><PrView id={id} pr={open.pr} onClose={close} /></SheetFlow>;
    }
    case "pr-attach":
      return <SheetFlow key={open.fromTabs ? "tabs" : "prs"} onBack={() => sheet.set({ id, kind: "prs", fromTabs: open.fromTabs })}><AttachPr id={id} onClose={() => sheet.set({ id, kind: "prs", fromTabs: open.fromTabs })} /></SheetFlow>;
    case "pr-create":
      return <SheetFlow key={open.fromTabs ? "tabs" : "prs"} onBack={() => sheet.set({ id, kind: "prs", fromTabs: open.fromTabs })}><CreatePr id={id} onClose={() => sheet.set({ id, kind: "prs", fromTabs: open.fromTabs })} onAsk={(power) => sheet.set({ id, kind: "pr-sign", power, fromTabs: open.fromTabs })} /></SheetFlow>;
    case "pr-sign":
    case "pr-force":
      return (
        <Confirm
          key={open.kind}
          {...open.power}
          onDone={(reply) => {
            const back = () => sheet.set({ id, kind: "prs", fromTabs: open.fromTabs });
            // Cancelled or refused: the form again as it was written, why under it.
            const form = () => sheet.set({ id, kind: "pr-create", fromTabs: open.fromTabs });
            if (!reply) return form();
            if (!reply.ok) return (prCreated(id, refusal(reply)), form());
            // Refused as after a rebase: Force push with lease, pinned to the branch and remote named, behind its own confirm [D13].
            if (reply.rebased) return sheet.set({ id, kind: "pr-force", power: forcePower(open.power, reply), fromTabs: open.fromTabs });
            if (reply.existing) return Alert.alert("A pull request already exists for this branch", String(reply.url ?? ""), [{ text: "OK", onPress: back }]);
            prCreated(id, null);
            Alert.alert(`Created PR #${reply.number}`, String(reply.url ?? ""), [{ text: "OK", onPress: back }]);
          }}
        />
      );
    case "sources":
      return inTabs(open.fromTabs, <Sources id={id} reply={open.reply} onClose={close} />);
    case "servers":
      return <Servers id={id} onClose={close} />;
    case "workers":
      return <SheetFlow key={open.fromTabs ? "tabs" : "workers"} onBack={open.fromTabs ? backToTabs : undefined}><Workers id={id} agent={open.agent} worker={open.worker} onClose={close} /></SheetFlow>;
    case "attachment":
      return inTabs(open.fromTabs, <AttachmentSheet owner={id} file={open.file} onClose={close} />);
    case "board":
      return inTabs(open.fromTabs, <BoardSheet id={id} feature={open.feature} round={open.round} onClose={close} />);
    case "menu":
    case "rewinds":
      return <SessionMenu key={open.kind} id={id} rewinds={open.kind === "rewinds"} />;
  }
}
