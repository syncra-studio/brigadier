import { use, useEffect, useSyncExternalStore } from "react";

import type { ModItem, ModsPageData } from "../../../shared/mods";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { useDaemonStatus, useSteadyRow } from "../daemon";
import { DevicesPanel } from "../device/places";
import { useFilesAhead } from "../files/views";
import { useStart } from "../home/start";
import { run } from "../onboarding/api";
import { useGitWatch } from "../panel/git";
import { useArchivedGitNotice } from "../panel/notice";
import { useProjects } from "../projects/projects";
import { openSettings } from "../settings/shell";
import { matches } from "../shortcuts";
import { Covered } from "../splits/layout";
import { HOME, openTab, TAB_KINDS, useTabs, useTabsProject } from "./tab-store";

/* Files and Simulators, the tabs a project's session can open, and what the session in front keeps read for its tabs. */

/** Null once read and not installed. */
let simulators: ModItem | null | undefined;
const heard = new Set<() => void>();
const hear = (listener: () => void) => (heard.add(listener), () => void heard.delete(listener));
function readMods() {
  void run(["mods"]).then((page) => {
    simulators = (page as ModsPageData).installed.find((mod) => mod.id === "simulators") ?? null;
    heard.forEach((listener) => listener());
  }, () => {});
}

/** Whether Simulators is installed and on; undefined until it's read. */
function useSimulators(): boolean | undefined {
  const mod = useSyncExternalStore(hear, () => simulators);
  return mod === undefined ? undefined : Boolean(mod?.installed && mod.on);
}

/** Which of the two `owner` can open: Files in a project, Home's its picked one, and Simulators there with its extension on. */
export function useOpens(owner: string): { files: boolean; device: boolean } {
  const home = useTabsProject();
  const projects = useProjects();
  const row = useSteadyRow(owner);
  const starting = useStart(owner);
  const files = Boolean(owner === HOME ? projects?.some((each) => !each.pending && each.id === home) : (row ?? starting)?.project);
  return { files, device: useSimulators() === true && files };
}

/** A Simulators tab, or the way to its settings while its extension is off or not installed. */
export function DevicesTab({ owner, active }: { owner: string; active: boolean }) {
  const on = useSimulators();
  const covered = use(Covered);
  if (on === undefined) return null;
  if (on) return <DevicesPanel active={active && !covered} owner={owner} />;
  return (
    <div className="m-auto flex flex-col items-center">
      <EmptyState variant="centered" icon={TAB_KINDS.device.icon} title="Simulators is off" detail="Turn it on in Settings to open devices here" />
      <Button size="sm" variant="outline" onClick={() => openSettings("simulators")}>
        Open Settings
      </Button>
    </div>
  );
}

/** What the session in front keeps read, whichever of its tabs shows, and its Files key. */
export function ProjectWatch({ owner, project }: { owner: string; project: boolean }) {
  useArchivedGitNotice(owner);
  useGitWatch(project ? owner : null);
  const { daemon } = useDaemonStatus();
  // Simulators' install, read on connect, on focus and as Settings changes an extension.
  useEffect(() => {
    if (!daemon) return;
    readMods();
    addEventListener("focus", readMods);
    addEventListener("brigadier:voice-changed", readMods);
    return () => {
      removeEventListener("focus", readMods);
      removeEventListener("brigadier:voice-changed", readMods);
    };
  }, [daemon]);
  const { files } = useOpens(owner);
  const { tabs, active } = useTabs(owner);
  useFilesAhead(owner, !files || tabs.find((tab) => tab.id === active)?.kind === "files");
  useEffect(() => {
    if (!files) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || !matches(event, "show-files")) return;
      event.preventDefault();
      openTab(owner, "files");
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [owner, files]);
  return null;
}
