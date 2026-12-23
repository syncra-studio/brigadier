import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { showToast } from "../components/toast";
import { Archive, FolderOpen, Pencil, Pin, Settings, Unpin, X } from "../icons";
import { errorText, run } from "../onboarding/api";
import { pinProject, type Project } from "../projects/projects";
import { openRemoveProject } from "../projects/remove";
import { openProject } from "../settings-panel/store";
import { MoveToSpaceItems } from "./space-menu";
import { archiveRows } from "../sessions/archive";
import type { SessionRow } from "./words";
import { fileManager } from "../../../shared/files";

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
      <DropdownMenuItem onClick={() => openProject(project.id, "name")}>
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
