import { Button } from "../components/button";
import { showToast } from "../components/toast";
import { openDevices } from "../device/views";
import { Globe, Phone } from "../icons";
import { openNote } from "../notes/route";
import { newSchedule } from "../scheduled/route";
import { newId } from "../session/store";
import { openSettings } from "../settings/shell";
import { useOpens } from "../shell/project-tabs";
import { PAGES } from "../shell/tab-kinds";
import { HOME, openTab, useTabsProject } from "../shell/tab-store";

/** New chat's other starts, quiet under its composer. */
export function QuickButtons() {
  const opens = useOpens(HOME);
  const project = useTabsProject();
  const simulator = () => {
    if (opens.device) return openDevices(HOME);
    // The tab is a project's, and the extension's: what's missing is said or opened, never a dead click.
    if (!project) return showToast("Pick a project to open its simulators.");
    openSettings("simulators");
  };
  const buttons = [
    { name: "Note", Icon: PAGES.notes.icon, ink: PAGES.notes.ink, run: () => openNote({ project: project ?? "", note: newId() }) },
    { name: "Schedule", Icon: PAGES.scheduled.icon, ink: PAGES.scheduled.ink, run: newSchedule },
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
