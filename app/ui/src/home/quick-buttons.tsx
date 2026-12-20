import { Button } from "../components/button";
import { showToast } from "../components/toast";
import { ArrowRotateCw, Globe, Phone } from "../icons";
import { StickyNote } from "../icons/tab";
import { newSchedule } from "../scheduled/route";
import { newId } from "../session/store";
import { openSettings } from "../settings/shell";
import { toggleSide, useSide } from "../shell/right-panel";
import { HOME, openTab, useTabsProject } from "../shell/tab-store";
import { PAGE_LOOKS } from "../sidebar/pins-look";

/** New chat's other starts, quiet under its composer. */
export function QuickButtons() {
  const side = useSide(HOME);
  const project = useTabsProject();
  const simulator = () => {
    if (side.views.includes("device")) return side.device || toggleSide(HOME, "device", side);
    // The panel is a project's, and the extension's: what's missing is said or opened, never a dead click.
    if (!project) return showToast("Pick a project to open its simulators.");
    openSettings("simulators");
  };
  const buttons = [
    { name: "Note", Icon: StickyNote, ink: PAGE_LOOKS.notes.ink, run: () => openTab(HOME, "note", newId()) },
    { name: "Schedule", Icon: ArrowRotateCw, ink: PAGE_LOOKS.scheduled.ink, run: newSchedule },
    { name: "Browser", Icon: Globe, ink: "text-group-blue", run: () => openTab(HOME, "new") },
    { name: "Simulator", Icon: Phone, ink: "text-group-indigo", run: simulator },
  ];
  return (
    <div className="flex flex-wrap justify-center gap-1">
      {buttons.map(({ name, Icon, ink, run }) => (
        <Button key={name} variant="ghost" size="sm" className="text-muted-foreground" onClick={() => void run()}>
          <Icon aria-hidden className={ink} />
          {name}
        </Button>
      ))}
    </div>
  );
}
