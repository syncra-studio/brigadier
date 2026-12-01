// The open thread's sheets, one at a time: from the header's ⋯ (changes, files, notes, terminal, background, plan, pull
// requests, sources, fork from the latest answer, rewind to a message), a `!` command's row (its output), a reply's file
// (it, read only) or a mockup's row (its tab, read only). A held message selects its
// text, so nothing hangs on that.
import { useState, useSyncExternalStore } from "react";
import { Alert, Dimensions } from "react-native";
import type { Frame } from "../../../app/shared/client";
import type { Draft } from "../../../app/shared/draft";
import { store } from "../../../app/shared/store";
import { NOTE_WORDS } from "../../../app/shared/notes";
import { failure } from "../../../app/shared/session/run";
import type { Pr } from "../../../app/shared/rows";
import { BranchAlt, Compare, Dock, EditPencil, Folder, Link, PullRequestOpen, StickyNote, Tasks } from "../../../app/ui/src/icons";
import { TERMINAL_WORDS } from "../../../app/shared/terminal";
import { forcePushWords } from "../../../app/shared/update";
import { Confirm } from "../act/Confirm";
import { newId } from "../compose/state";
import { Clock } from "../../../app/ui/src/landing/icons";
import { Fork } from "../fork/Fork";
import { lists, thread } from "../mac/mac";
import { macNow } from "../link";
import { type Power, refusal, terminalPower, terminalStart } from "../powers/powers";
import { type Lost, lostRewinds, Rewind } from "../rewind/Rewind";
import { Background } from "./Background";
import { Changes, type File, FileSheet } from "./Changes";
import { Files } from "./Files";
import { Mockup } from "./Mockup";
import { Notes } from "./Notes";
import { Plan } from "./Plan";
import { AttachPr, CreatePr, Prs, PrView } from "./Prs";
import { MenuItem, MenuLabel, MenuSeparator, MenuSheet } from "./Sheet";
import { ShellOutput } from "./Shell";
import { Sources } from "./Sources";
import { phoneSize, TerminalScreen, Terminals } from "./Terminal";
import { isMac } from "../pair/pair";
import { macWord } from "../../../app/shared/files";

type Open =
  | { kind: "changes"; file?: File }
  | { kind: "file"; path: string; shut?: boolean }
  | { kind: "notes"; note?: string }
  | { kind: "note-chat"; note: string; name: string; chat: string }
  | { kind: "files"; file?: string; mac?: string }
  | { kind: "background" | "plan" }
  | { kind: "shell"; cmd: string; command: string }
  | { kind: "terminals" }
  | { kind: "terminal-sign"; tab: string; name: string; fresh?: boolean }
  | { kind: "terminal"; tab: string; name: string; start?: string[] }
  | { kind: "rewind"; cid: string; text: string; draft?: Draft | null; lost?: Lost }
  | { kind: "fork" }
  | { kind: "prs" | "pr-attach" | "pr-create" | "sources" }
  | { kind: "pr"; pr: Pr }
  | { kind: "pr-sign" | "pr-force"; power: Power }
  | { kind: "mockup"; worker: string }
  | { kind: "menu" | "rewinds" };
/** The sheet open over session `id`'s thread. */
export const sheet = store<(Open & { id: string }) | null>(null);

/** Create PR's `asked` again as a force push of the branch and remote a rebased refusal named, only while origin still has its lease. */
function forcePower(asked: Power, reply: Frame): Power {
  const [remote, branch] = [String(reply.remote), String(reply.branch)];
  const { title, body } = forcePushWords(branch, remote);
  return {
    title,
    body: `${String(reply.why)} ${body}`,
    shown: `git push --force-with-lease ${remote} ${branch}\n\n${asked.shown}`,
    args: [...asked.args, "--force-remote", remote, "--force-branch", branch, "--force-lease", String(reply.lease)],
  };
}

/** The thread header's ⋯ menu: the sheets, Fork and Rewind. */
export function sessionMenu(id: string) {
  sheet.set({ kind: "menu", id });
}

const ICON = "size-icon-md text-muted-foreground";

/**
 * The ⋯ menu as the desktop's DropdownMenu, from the bottom; Rewind lists the user's messages Rust says a rewind can go
 * back to, newest first. A pick opens its sheet once the menu has gone: iOS shows one at a time.
 */
function SessionMenu({ id, rewinds }: { id: string; rewinds: boolean }) {
  const [next, setNext] = useState<Open | null | undefined>(undefined);
  const go = (each: Open | null) => setNext(each);
  const session = thread.get()?.id === id ? thread.get()?.session : null;
  const can = new Set(session?.rewind ?? []);
  const messages = (session?.items ?? []).flatMap((item) => (item.kind === "message" && item.role === "user" && item.cid && can.has(item.cid) ? [{ ...item, cid: item.cid }] : [])).reverse().slice(0, 8);
  const label = (text: string, draft?: Draft | null) => (draft?.shell ? `!${draft.shell}` : text).replace(/\s+/g, " ").slice(0, 60) || "Message";
  // A rewind whose answer was lost first: its message may be gone already.
  const lost = lostRewinds.get().filter((each) => each.mac === macNow() && each.id === id);
  return (
    <MenuSheet visible={next === undefined} onClose={() => go(null)} onDismiss={() => sheet.set(next ? { ...next, id } : null)}>
      {rewinds ? (
        <>
          <MenuLabel>Rewind to this message</MenuLabel>
          {messages.length + lost.length === 0 ? <MenuLabel>No message to rewind to yet.</MenuLabel> : null}
          {lost.map((each) => <MenuItem key={each.op} icon={<EditPencil className={ICON} />} title={`Try again: ${label(each.text, each.draft)}`} onPress={() => go({ kind: "rewind", cid: each.cid, text: each.text, draft: each.draft, lost: each })} />)}
          {messages.map((item) => <MenuItem key={item.cid} icon={<EditPencil className={ICON} />} title={label(item.text, item.draft)} onPress={() => go({ kind: "rewind", cid: item.cid, text: item.text, draft: item.draft })} />)}
        </>
      ) : (
        <>
          <MenuItem icon={<Compare className={ICON} />} title="Changes" onPress={() => go({ kind: "changes" })} />
          <MenuItem icon={<Folder className={ICON} />} title="Files" onPress={() => go({ kind: "files" })} />
          <MenuItem icon={<StickyNote className={ICON} />} title="Notes" onPress={() => go({ kind: "notes" })} />
          <MenuItem icon={<Dock className={ICON} />} title={TERMINAL_WORDS.name} onPress={() => go({ kind: "terminals" })} />
          <MenuItem icon={<Clock className={ICON} />} title="Background" onPress={() => go({ kind: "background" })} />
          <MenuItem icon={<Tasks className={ICON} />} title="Plan" onPress={() => go({ kind: "plan" })} />
          <MenuItem icon={<PullRequestOpen className={ICON} />} title="Pull requests" onPress={() => go({ kind: "prs" })} />
          <MenuItem icon={<Link className={ICON} />} title="Sources" onPress={() => go({ kind: "sources" })} />
          <MenuSeparator />
          <MenuItem icon={<BranchAlt className={ICON} />} title="Fork" onPress={() => go({ kind: "fork" })} />
          <MenuItem icon={<EditPencil className={ICON} />} title="Rewind" onPress={() => go({ kind: "rewinds" })} />
        </>
      )}
    </MenuSheet>
  );
}

/** Session `id`'s sheet, under its thread; `onOpen` opens another session in its place (a fork). */
export function Sheets({ id, onOpen }: { id: string; onOpen: (id: string, title: string) => void }) {
  const open = useSyncExternalStore(sheet.subscribe, sheet.get);
  if (open?.id !== id) return null;
  const close = () => sheet.set(null);
  switch (open.kind) {
    case "changes":
      return <Changes id={id} file={open.file} onClose={close} />;
    case "file":
      return <FileSheet key={open.path} id={id} path={open.path} shut={open.shut} onClose={close} />;
    case "notes":
      // A note's chat it has opens at once; a new one starts an agent, so Face ID first.
      return <Notes id={id} note={open.note} onClose={close} onChat={(note, name, chat) => (chat ? (close(), onOpen(chat, name)) : sheet.set({ id, kind: "note-chat", note, name, chat: newId() }))} />;
    case "note-chat":
      return (
        <Confirm
          title={`${NOTE_WORDS.chat}?`}
          body={`A chat of its own starts on your ${macWord(isMac())} at Auto, working in this project's notes: it reads the project and can write this note.`}
          shown={open.name}
          args={["note", id, "chat", open.note, open.chat]}
          onDone={(reply) => {
            const back = () => sheet.set({ id, kind: "notes", note: open.note });
            // Told over the sheet, which goes with it: an alert can't show over a sheet going away.
            if (reply && !reply.ok) return Alert.alert("Couldn't start the chat", failure(reply), [{ text: "OK", onPress: back }]);
            if (!reply) return back();
            close();
            onOpen(String(reply.chat), open.name);
          }}
        />
      );
    case "files":
      return <Files id={id} file={open.file} mac={open.mac} onClose={close} />;
    case "terminals":
      return <Terminals id={id} onClose={close} onOpen={(tab) => sheet.set({ id, kind: "terminal-sign", tab: tab.id, name: tab.name, fresh: tab.fresh })} />;
    case "terminal-sign": {
      const folder = lists.get().rows.find((row) => row.id === id)?.folder ?? "your home folder";
      const back = () => sheet.set({ id, kind: "terminals" });
      const size = phoneSize(Dimensions.get("window"));
      const failed = (reply: Frame) => Alert.alert("Couldn't open the terminal", refusal(reply), [{ text: "OK", onPress: back }]);
      return (
        <Confirm
          {...terminalPower(id, open.tab, open.name, folder, size, open.fresh)}
          onDone={(reply) => {
            if (!reply) return back();
            if (!reply.ok) return failed(reply);
            // A new tab is granted as it is made: its shell then starts unsigned, in the terminal's sheet, which gives the grant up if left first.
            sheet.set({ id, kind: "terminal", tab: open.tab, name: open.name, start: open.fresh ? terminalStart(id, open.tab, size) : undefined });
          }}
        />
      );
    }
    case "terminal":
      return <TerminalScreen key={open.tab} id={id} tab={open.tab} name={open.name} start={open.start} onClose={close} onClosed={() => sheet.set({ id, kind: "terminals" })} />;
    case "background":
      return <Background id={id} onClose={close} />;
    case "plan":
      return <Plan id={id} onClose={close} />;
    case "shell":
      return <ShellOutput key={open.cmd} id={id} cmd={open.cmd} command={open.command} onClose={close} />;
    case "rewind":
      return <Rewind key={open.lost?.op ?? open.cid} id={id} cid={open.cid} text={open.text} draft={open.draft} lost={open.lost} onClose={close} />;
    case "fork":
      return <Fork id={id} onForked={onOpen} onClose={close} />;
    case "prs":
      return <Prs id={id} onClose={close} onOpen={(pr) => sheet.set({ id, kind: "pr", pr })} onAttach={() => sheet.set({ id, kind: "pr-attach" })} onCreate={() => sheet.set({ id, kind: "pr-create" })} />;
    case "pr":
      return <PrView id={id} pr={open.pr} onClose={() => sheet.set({ id, kind: "prs" })} />;
    case "pr-attach":
      return <AttachPr id={id} onClose={() => sheet.set({ id, kind: "prs" })} />;
    case "pr-create":
      return <CreatePr id={id} onClose={() => sheet.set({ id, kind: "prs" })} onAsk={(power) => sheet.set({ id, kind: "pr-sign", power })} />;
    case "pr-sign":
    case "pr-force":
      return (
        <Confirm
          key={open.kind}
          {...open.power}
          onDone={(reply) => {
            const back = () => sheet.set({ id, kind: "prs" });
            if (!reply) return open.kind === "pr-sign" ? sheet.set({ id, kind: "pr-create" }) : back();
            if (!reply.ok) return Alert.alert("Couldn't create the pull request", refusal(reply), [{ text: "OK", onPress: back }]);
            // Refused as after a rebase: Force push with lease, pinned to the branch and remote named, behind its own confirm [D13].
            if (reply.rebased) return sheet.set({ id, kind: "pr-force", power: forcePower(open.power, reply) });
            if (reply.existing) return Alert.alert("A pull request already exists for this branch", String(reply.url ?? ""), [{ text: "OK", onPress: back }]);
            Alert.alert(`Created PR #${reply.number}`, String(reply.url ?? ""), [{ text: "OK", onPress: back }]);
          }}
        />
      );
    case "sources":
      return <Sources id={id} onClose={close} />;
    case "mockup":
      return <Mockup worker={open.worker} onClose={close} />;
    case "menu":
    case "rewinds":
      return <SessionMenu key={open.kind} id={id} rewinds={open.kind === "rewinds"} />;
  }
}
