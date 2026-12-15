import { type ReactNode, useState } from "react";

import { Button } from "../components/button";
import { CheckboxMark } from "../components/checkbox";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { ChevronDown, ChevronRight, Pencil } from "../icons";
import { SimpleSmile } from "../icons/note";
import type { Project } from "../projects/projects";
import { ALL } from "./here";
import { ProjectBadge, TAGS } from "./row";
import { LookPopover } from "./space-look";
import { SpaceMark, spaceTint } from "./space-mark";
import { cancelDraft, createSpace, draftPicks, draftSpace, editedSpace, saveSpace, type Spaces } from "./spaces";
import { PROJECT_ICONS } from "../../../shared/projects";
import type { Space } from "../../../shared/spaces";

/*
 * New space: a page in the sidebar's own column, where the space will live. Its name, its look (the window wears it as
 * it's picked) and the projects that move in; Create makes it, Cancel, Esc or leaving it makes nothing. Space settings
 * is the same page on a space there is, or the Inbox (`kept`): its name and look, kept by Save.
 */

/** The look popover from the page's icon or its Theme row, picking into the draft. */
const Look = ({ draft, trigger, set }: { draft: Space; trigger: React.ReactElement; set: (part: Partial<Space>) => void }) => (
  <LookPopover trigger={trigger} space={draft} onLook={set} onHold={(intensity) => set({ intensity })} />
);

/** A row of the page's card: its label, then what it's set to. */
function Row({ label, children, open, ...props }: { label: string; children: ReactNode; open?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...props} className="flex h-9 w-full cursor-pointer items-center gap-2 px-2.5 text-xs hover:bg-fill focus-visible:focus-ring aria-expanded:bg-fill">
      <span className="shrink-0 text-foreground">{label}</span>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-muted-foreground">{children}</span>
      {open ? <ChevronDown className="size-icon-xs shrink-0 text-faint-foreground" /> : <ChevronRight className="size-icon-xs shrink-0 text-faint-foreground" />}
    </button>
  );
}

export function CreateSpace({ draft, kept, projects, seen }: { draft: Space; kept?: Space; projects: Project[]; seen: Spaces }) {
  const picks = draftPicks.use();
  const [listing, setListing] = useState(false);
  const tint = spaceTint(draft);
  const named = draft.name.trim() !== "";
  const set = (part: Partial<Space>) => {
    const to = kept ? editedSpace : draftSpace;
    const now = to.get();
    if (now) to.set({ ...now, ...part });
  };
  const keep = () => (kept ? saveSpace(kept) : void createSpace());
  const cancel = () => (kept ? editedSpace.set(null) : cancelDraft());
  const offered = projects.filter((each) => !each.out_of_sidebar);
  const nameOf = (id: string) => seen.list.find((each) => each.id === id)?.name ?? "";
  const toggle = (id: string) => {
    const now = draftPicks.get();
    draftPicks.set(now.includes(id) ? now.filter((each) => each !== id) : [...now, id]);
  };
  const pickedProjects = offered.filter((each) => picks.includes(each.id));
  return (
    <div
      className="col-start-1 row-start-1 flex min-h-0 flex-1 animate-fade-in flex-col gap-4 px-1 pt-10"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        cancel();
      }}
    >
      <div className="flex shrink-0 flex-col items-center gap-3 text-center">
        <Look
          draft={draft}
          set={set}
          trigger={
            <button type="button" aria-label="Choose icon and colour" className="relative flex size-16 shrink-0 cursor-pointer items-center justify-center rounded-surface bg-fill-subtle hover:bg-fill focus-visible:focus-ring aria-expanded:bg-fill">
              {draft.icon || draft.id === ALL ? <SpaceMark space={draft} size="size-9 text-xs" glyph="size-3/5" /> : <SimpleSmile className="size-7 text-faint-foreground" />}
              <span aria-hidden className="absolute -end-1 -bottom-1 flex size-5 items-center justify-center rounded-capsule border border-border bg-menu text-muted-foreground shadow-overlay">
                <Pencil className="size-icon-xs" />
              </span>
            </button>
          }
        />
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">{kept ? "Space settings" : "Create space"}</h2>
          <p className="text-2xs text-faint-foreground">{kept ? "Its name, icon and colour." : "A space keeps its own projects, chats and look."}</p>
        </div>
      </div>
      <Input
        id="space-name"
        autoFocus
        aria-label="Space name"
        placeholder="Space name"
        value={draft.name}
        maxLength={80}
        className="shrink-0"
        onChange={(event) => set({ name: event.target.value })}
        onKeyDown={(event) => event.key === "Enter" && named && keep()}
      />
      <div className="flex min-h-0 shrink flex-col divide-y divide-divider overflow-hidden rounded-control bg-fill-subtle">
        <Look
          draft={draft}
          set={set}
          trigger={
            <Row label="Theme">
              {tint !== undefined && <span aria-hidden className={cx("size-2.5 shrink-0 rounded-capsule", TAGS[tint])} />}
              <span className="truncate">{tint === undefined ? "None" : PROJECT_ICONS.colours[tint]}</span>
            </Row>
          }
        />
        {!kept && (
          <Row label="Projects" open={listing} aria-expanded={listing} onClick={() => setListing(!listing)}>
            {listing ? (
              `${picks.length} picked`
            ) : pickedProjects.length ? (
              <span className="flex items-center gap-1">
                {pickedProjects.slice(0, 4).map((each) => (
                  <ProjectBadge key={each.id} id={each.id} name={each.name} icon={each.icon} colour={each.colour} size="size-4 text-badge" />
                ))}
                <span className="ps-0.5">{pickedProjects.length}</span>
              </span>
            ) : (
              "None"
            )}
          </Row>
        )}
        {listing && (
          <div className="hide-scrollbar flex min-h-0 flex-col overflow-y-auto py-1">
            {offered.length === 0 && <p className="px-2.5 py-1.5 text-2xs text-faint-foreground">No projects yet.</p>}
            {offered.map((each) => (
              <button key={each.id} type="button" role="checkbox" aria-checked={picks.includes(each.id)} className="flex h-8 shrink-0 cursor-pointer items-center gap-2 px-2.5 text-xs hover:bg-fill focus-visible:focus-ring" onClick={() => toggle(each.id)}>
                <CheckboxMark checked={picks.includes(each.id)} />
                <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} size="size-4 text-badge" />
                <span className="min-w-0 flex-1 truncate text-start">{each.name}</span>
                <span className="shrink-0 text-2xs text-faint-foreground">in {nameOf(seen.ofProject(each))}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {listing && <p className="-mt-2 shrink-0 px-1 text-2xs text-faint-foreground">Picked projects move here with their chats.</p>}
      <span className="flex-1" />
      <div className="flex shrink-0 flex-col gap-1">
        <Button disabled={!named} className="w-full justify-center disabled:opacity-disabled" onClick={keep}>
          {kept ? "Save" : "Create space"}
        </Button>
        <Button variant="ghost" className="w-full justify-center text-muted-foreground" onClick={cancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
