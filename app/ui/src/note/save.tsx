import { useContext, useRef } from "react";

import { SessionOfThread } from "../accounts/limit";
import { TooltipIconButton } from "../components/icon-button";
import { showToast } from "../components/toast";
import { useRow } from "../daemon";
import { StickyNote } from "../icons";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { openTab } from "../shell/tab-store";
import { copiedReply } from "../../../shared/markdown";
import { draftNote, NOTE_WORDS } from "../../../shared/notes";
import { useNoteRun } from "./run";

/** Under an answer: a new note of the project's with the reply's text, opened in a tab, named by its first line [D913 D921]. */
export function SaveAsNote({ text }: { text: string }) {
  const session = useContext(SessionOfThread);
  const row = useRow(session?.id);
  const run = useNoteRun(session?.id ?? "");
  const saving = useRef(false);
  // A note's own chat writes its note itself, and has no tabs to open one in.
  if (!session || row?.noteChat) return null;
  const save = () => {
    if (saving.current) return;
    saving.current = true;
    const id = newId();
    void run(["write", id, "", copiedReply(text)])
      .then((reply) => (reply.ok ? openTab(session.id, "note", id) : showToast(failure(reply), { tone: "error" })))
      .finally(() => {
        saving.current = false;
      });
  };
  return (
    <TooltipIconButton tooltip={NOTE_WORDS.save} size="icon-answer" onClick={save}>
      <StickyNote />
    </TooltipIconButton>
  );
}

/** On a draft in a reply: opens it as a note, the same one each time, as it was left. */
export function EditInNotes({ text }: { text: string }) {
  const session = useContext(SessionOfThread);
  const row = useRow(session?.id);
  const run = useNoteRun(session?.id ?? "");
  const opening = useRef(false);
  if (!session || row?.noteChat) return null;
  const edit = async () => {
    if (opening.current) return;
    opening.current = true;
    const id = draftNote(session.id, text);
    // One never written reads as empty; what's in one that was is never written over.
    let reply = await run(["read", id]);
    if (reply.ok && !reply.head && !reply.body) reply = await run(["write", id, "", text, "--base", String(reply.revision)]);
    if (reply.ok) openTab(session.id, "note", id);
    else showToast(failure(reply), { tone: "error" });
    opening.current = false;
  };
  return (
    <TooltipIconButton tooltip={NOTE_WORDS.edit} size="icon-xs" onClick={() => void edit()}>
      <StickyNote />
    </TooltipIconButton>
  );
}
