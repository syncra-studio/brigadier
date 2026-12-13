import { useState } from "react";

import { Button } from "../components/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { showToast } from "../components/toast";
import { Archive, FolderOpen, Pencil, Pin, Settings, Unpin, X } from "../icons";
import { errorText, run, store } from "../onboarding/api";
import { openProject } from "../projects/store";
import { pinProject, setProject, type Project } from "../projects/projects";
import { openRemoveProject } from "../projects/remove";
import { PinMenuItem } from "./pin-menu";
import { MoveToSpaceItems } from "./space-menu";
import { archiveRows } from "../sessions/archive";
import type { SessionRow } from "./words";
import { fileManager } from "../../../shared/files";

/** The project a rename asks about. */
const asking = store<{ project: Project } | null>(null);
/** Opens the rename box for a project, as its menu's Rename does. */
export const askProjectRename = (project: Project) => asking.set({ project });

/** A project's actions, in this order [D29 D30]. */
export function ProjectMenuItems({ project, chats }: { project: Project; chats: SessionRow[] }) {
  const reveal = () => void run(["projects", "reveal", project.id]).catch((cause) => showToast(`Couldn't reveal ${project.name}: ${errorText(cause)}`, { tone: "error" }));
  return (
    <>
      <DropdownMenuItem onClick={() => openProject(project.id)}>
        <Settings />
        Settings
      </DropdownMenuItem>
      <MoveToSpaceItems project={project} />
      <DropdownMenuItem onClick={() => pinProject(project, !project.pinned)}>
        {project.pinned ? <Unpin /> : <Pin />}
        {project.pinned ? "Unpin" : "Pin"}
      </DropdownMenuItem>
      <PinMenuItem place={{ kind: "project", project: project.id, label: project.name }} />
      <DropdownMenuItem onClick={() => asking.set({ project })}>
        <Pencil />
        Rename
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={reveal}>
        <FolderOpen />
        Reveal in {fileManager(window.brigadier?.platform)}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {/* At once, with Undo, as every archive: Restore brings each one back [D198]. */}
      <DropdownMenuItem disabled={chats.length === 0} onClick={() => archiveRows(chats)}>
        <Archive />
        Archive chats
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => openRemoveProject(project.id)}>
        <X />
        Remove
      </DropdownMenuItem>
    </>
  );
}

/** Rename's form, mounted once by the sidebar. */
export function ProjectAsk() {
  const now = asking.use();
  const close = () => asking.set(null);
  return (
    <Dialog open={now !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent showCloseButton={false}>{now && <RenameForm key={now.project.id} project={now.project} onClose={close} />}</DialogContent>
    </Dialog>
  );
}

/** The project's name, as its Settings' Name saves it. */
function RenameForm({ project, onClose }: { project: Project; onClose: () => void }) {
  const [value, setValue] = useState(project.name);
  const [error, setError] = useState<string | null>(null);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const name = value.trim();
    if (!name) return setError("Name can't be empty.");
    if (name !== project.name) void setProject(project, { name }, ["--name", name]).catch((cause) => showToast(`Couldn't rename ${project.name}: ${errorText(cause)}`, { tone: "error" }));
    onClose();
  };
  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Rename project</DialogTitle>
      </DialogHeader>
      <div className="grid gap-1.5">
        <label htmlFor="rename-project" className="text-xs text-muted-foreground">
          Name
        </label>
        <Input id="rename-project" value={value} autoFocus aria-invalid={error !== null} onChange={(event) => setValue(event.target.value)} />
        <ErrorLine error={error} />
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit">Rename</Button>
      </DialogFooter>
    </form>
  );
}
