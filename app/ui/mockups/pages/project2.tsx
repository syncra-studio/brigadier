// Mockup only: a project's settings, round two, on the space's tint. Each starts from its live tile: the icon, the
// name edited in place and the colour dots, a colour pointed at or picked retinting the window at once.
// P1 the glass dialog with that tile as its head; P2 the sidebar drills in to the four groups; P3 a side card.
import { useEffect, useState } from "react";

import { TooltipIconButton } from "../../src/components/icon-button";
import { NavList, NavRow, NavSection } from "../../src/components/nav";
import { SettingsCard } from "../../src/components/settings-card";
import { useSidebar } from "../../src/components/sidebar";
import { ChevronLeft, X } from "../../src/icons";
import { IconPicker } from "../../src/projects/icon-picker";
import { ColourDots } from "../../src/projects/next-space";
import type { Project } from "../../src/projects/projects";
import { SettingsPage, SettingsSection } from "../../src/settings/parts";
import { tintOf } from "../../src/sidebar/row";
import { type Group, GROUPS, groupOf, Mark, ProjectDialog, Remove, Rows, Stacked } from "./project";

const no = () => {};

/** The project as the sidebar shows it, made big: its icon (the real picker), its name to type over, its colours. */
function LiveTile({ project }: { project: Project }) {
  const { setTintOverride } = useSidebar();
  const [tint, setTint] = useState(tintOf(project));
  // The window wears the picked colour; one pointed at shows over it till the pointer leaves.
  useEffect(() => setTintOverride(tint), [tint, setTintOverride]);
  return (
    <div className="flex min-w-0 items-center gap-3.5">
      <IconPicker id={project.id} name={project.name} icon={`tag:${tint}`} onChange={no} triggerClassName="size-14! shrink-0 [&>span]:size-12! [&>span]:text-lg!" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
        <input aria-label="Name" defaultValue={project.name} className="-mx-1.5 w-full min-w-0 rounded-control bg-transparent px-1.5 text-lg font-semibold outline-none hover:bg-fill focus-visible:bg-fill" />
        <ColourDots value={tint} onHover={(each) => setTintOverride(each ?? tint)} onPick={setTint} />
      </div>
    </div>
  );
}

/** P1: today's dialog, its title now the live tile. */
export const LiveDialog = ({ project, group }: { project: Project; group: Group }) => <ProjectDialog project={project} group={group} head={<LiveTile project={project} />} />;

/** P2: the project space's sidebar drilled in: back to its sessions, then the four groups, Remove at the foot. */
export function ProjectNav({ project, group }: { project: Project; group: Group }) {
  const row = (each: (typeof GROUPS)[number]) => (
    <NavRow aria-current={each.id === group ? "page" : undefined}>
      <Mark icon={each.icon} tone={each.tone} />
      <span className="truncate">{each.label}</span>
    </NavRow>
  );
  return (
    <div className="sidebar-column flex min-h-0 flex-1 flex-col gap-2">
      <NavRow className="text-muted-foreground">
        <ChevronLeft />
        {project.name}
      </NavRow>
      <h1 className="px-2 pb-1 text-nav-title font-semibold">Settings</h1>
      <NavList>
        {GROUPS.filter((each) => each.id !== "remove").map((each) => (
          <li key={each.id}>{row(each)}</li>
        ))}
      </NavList>
      <NavList className="mt-auto">
        <li>{row(groupOf("remove"))}</li>
      </NavList>
    </div>
  );
}

/** P2's main card: the picked group on the tint; Project's starts with the live tile. */
export function ProjectCard({ project, group }: { project: Project; group: Group }) {
  const picked = groupOf(group);
  return (
    <div className="@container flex min-h-0 flex-1 flex-col [&_[data-slot=settings-page]>.app-drag]:hidden">
      <div className="h-4 shrink-0" />
      <SettingsPage title={picked.label} description={picked.line(project.kind === "folder")}>
        {group === "project" && (
          <SettingsSection>
            <LiveTile project={project} />
          </SettingsSection>
        )}
        <SettingsSection>
          {group === "remove" ? (
            <Rows project={project} group="remove" />
          ) : (
            <SettingsCard inset split={false}>
              <Rows project={project} group={group} bare />
            </SettingsCard>
          )}
        </SettingsSection>
      </SettingsPage>
    </div>
  );
}

/** P3: a card in the side, beside the session: the live tile, then each group folding, every label over its control. */
export function ProjectSide({ project }: { project: Project }) {
  const [open, setOpen] = useState<Record<string, boolean>>({ project: true, sessions: false, setup: false });
  return (
    <aside aria-label={`${project.name} settings`} className="flex w-96 shrink-0 ps-2.5">
      <div className="flex min-h-0 flex-1 flex-col overflow-clip rounded-content-card bg-background space-tint">
        <header className="flex shrink-0 items-center gap-2 ps-4 pe-2 pt-2.5">
          <h2 className="flex-1 text-xs font-semibold text-muted-foreground">Project settings</h2>
          <TooltipIconButton tooltip="Close" size="icon-sm">
            <X />
          </TooltipIconButton>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 pt-2 pb-3">
          <div className="px-2">
            <LiveTile project={project} />
          </div>
          <Stacked.Provider value>
            {GROUPS.filter((each) => each.id !== "remove").map((each) => (
              <NavSection key={each.id} title={each.label} open={open[each.id]} onOpenChange={(next) => setOpen({ ...open, [each.id]: next })} steadyChevron>
                <SettingsCard inset split={false}>
                  <Rows project={project} group={each.id} bare />
                </SettingsCard>
              </NavSection>
            ))}
          </Stacked.Provider>
          <Remove project={project} />
        </div>
      </div>
    </aside>
  );
}
