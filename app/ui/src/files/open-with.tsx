import { FILE_WORDS, fileManager } from "../../../shared/files";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { showToast } from "../components/toast";
import { ExternalLink, FolderOpen } from "../icons";
import { type Opener, system, useSystem } from "./system";

export const showIn = () => `Show in ${fileManager(window.brigadier?.platform)}`;

/** Opens the file at `at` with its default app, or `app`. */
export async function openIn(at: string, app?: string): Promise<void> {
  if (!(await system.open(at, app))) showToast(app ? `Couldn't open this file in ${app}.` : "Couldn't open this file. Your computer may have no app for it.", { tone: "error", report: false });
}
export async function reveal(at: string): Promise<void> {
  if (!(await system.reveal(at))) showToast(FILE_WORDS.gone, { tone: "error", report: false });
}

/** The rows of a file's "Open with" menu: its default app first, the others that open it, then its folder. */
export function OpenRows({ at }: { at: string }) {
  const apps = useSystem<Opener[]>("apps", { at, stamp: "" });
  return (
    <>
      <DropdownMenuItem onClick={() => void openIn(at)}>
        <AppIcon app={apps?.[0]} />
        {apps?.[0] ? `${apps[0].name} (default)` : "Default app"}
      </DropdownMenuItem>
      {apps?.slice(1).map((app) => (
        <DropdownMenuItem key={app.name} onClick={() => void openIn(at, app.name)}>
          <AppIcon app={app} />
          {app.name}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => void reveal(at)}>
        <FolderOpen />
        {showIn()}
      </DropdownMenuItem>
    </>
  );
}

export function OpenWith({ at }: { at: string }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip="Open with" size="icon-sm" />}>
        <ExternalLink />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <OpenRows at={at} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const AppIcon = ({ app }: { app?: Opener }) => (app?.icon ? <img src={app.icon} alt="" className="size-icon-md shrink-0" /> : <ExternalLink />);
