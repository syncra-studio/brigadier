// Mockup only: a space made and kept in the sidebar's own column, proposed. Create turns the column above the foot into
// a page (its icon, name, theme and the projects it starts with); a space's settings are the same page, its name at the
// head, or the same rows in a panel hung from its header. Drawn with the kit; nothing is wired. Not the app.
import type { ReactNode } from "react";

import { Button } from "../../src/components/button";
import { CheckboxMark } from "../../src/components/checkbox";
import { cx } from "../../src/components/cx";
import { Input } from "../../src/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../../src/components/popover";
import { Segmented } from "../../src/components/segmented";
import { Switch } from "../../src/components/switch";
import { ChevronDown, ChevronRight, Pencil, Plus, Trash, X } from "../../src/icons";
import { SimpleSmile } from "../../src/icons/note";
import { ProjectBadge, TAGS } from "../../src/sidebar/row";
import { PROJECT_ICONS } from "../../../shared/projects";
import { project } from "../space-shape/data";
import { type Appearance, type Look, PROJECTS_IN, WHERE } from "./data";
import { Mark, noop } from "./parts";

/** A surface held open by a page's part: the icon well's or the Theme row's. */
export type Open = { at: "icon" | "theme"; body: ReactNode };

const MODE: Record<Appearance, string> = { auto: "Auto", light: "Light", dark: "Dark" };

/** Held open beside the sidebar, its trigger lit. */
function Held({ open, at, trigger }: { open?: Open; at: Open["at"]; trigger: ReactNode }) {
  if (open?.at !== at) return <>{trigger}</>;
  return (
    <Popover open>
      <PopoverTrigger nativeButton={false} render={<div className={at === "icon" ? "flex" : "flex flex-col"} />}>{trigger}</PopoverTrigger>
      <PopoverContent side="right" align="start" sideOffset={at === "theme" ? 28 : 100} alignOffset={at === "theme" ? -12 : 0} padded={false}>
        {open.body}
      </PopoverContent>
    </Popover>
  );
}

/** The page's icon, a well to click: its badge large, or a face while it has none. */
function Well({ look, open, small = false }: { look: Look; open?: Open; small?: boolean }) {
  return (
    <Held
      open={open}
      at="icon"
      trigger={
        <button
          type="button"
          aria-label="Choose icon"
          aria-expanded={open?.at === "icon"}
          className={cx("relative flex shrink-0 cursor-pointer items-center justify-center rounded-surface bg-fill-subtle hover:bg-fill focus-visible:focus-ring aria-expanded:bg-fill", small ? "size-10" : "size-16")}
        >
          {look.icon ? <Mark look={look} size={small ? "size-6 text-badge" : "size-9 text-xs"} glyph="size-3/5" /> : <SimpleSmile className={cx("text-faint-foreground", small ? "size-5" : "size-7")} />}
          <span aria-hidden className="absolute -end-1 -bottom-1 flex size-5 items-center justify-center rounded-capsule border border-border bg-menu text-muted-foreground shadow-overlay">
            <Pencil className="size-icon-xs" />
          </span>
        </button>
      }
    />
  );
}

/** A row of the page's card: its label, then what it's set to, or a control. */
function Row({ label, children, onward = false, lit = false }: { label: string; children: ReactNode; onward?: boolean; lit?: boolean }) {
  const Tag = onward ? "button" : "div";
  return (
    <Tag type={onward ? "button" : undefined} className={cx("flex h-9 w-full items-center gap-2 px-2.5 text-xs", onward && "cursor-pointer hover:bg-fill focus-visible:focus-ring", lit && "bg-fill")}>
      <span className="shrink-0 text-foreground">{label}</span>
      <span className="flex min-w-0 flex-1 items-center justify-end gap-1.5 text-muted-foreground">{children}</span>
      {onward && <ChevronRight className="size-icon-xs shrink-0 text-faint-foreground" />}
    </Tag>
  );
}

const Card = ({ children }: { children: ReactNode }) => <div className="flex shrink-0 flex-col divide-y divide-divider overflow-hidden rounded-control bg-fill-subtle">{children}</div>;

function ThemeRow({ look, mode, open }: { look: Look; mode: Appearance; open?: Open }) {
  return (
    <Held
      open={open}
      at="theme"
      trigger={
        <Row label="Theme" onward lit={open?.at === "theme"}>
          <span aria-hidden className={cx("size-2.5 shrink-0 rounded-capsule", TAGS[look.colour])} />
          <span className="truncate">
            {MODE[mode]} · {PROJECT_ICONS.colours[look.colour]}
          </span>
        </Row>
      }
    />
  );
}

const Label = ({ children, end }: { children: string; end?: ReactNode }) => (
  <p className="flex items-center px-1 pt-1 text-2xs font-semibold tracking-wide text-faint-foreground uppercase">
    <span className="flex-1">{children}</span>
    {end}
  </p>
);

/** 1b, 1c: a new space, in the column's place. `projects`: its Projects row opened to pick what starts in it. */
export function CreatePage({ look, mode = "auto", picked = [], projects = false, open }: { look: Look; mode?: Appearance; picked?: string[]; projects?: boolean; open?: Open }) {
  const named = look.name !== "";
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 px-1 pt-10">
      <div className="flex shrink-0 flex-col items-center gap-3 text-center">
        <Well look={look} open={open} />
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">Create space</h2>
          <p className="text-2xs text-faint-foreground">A space keeps its own projects, chats and look.</p>
        </div>
      </div>
      <Input aria-label="Space name" placeholder="Space name" defaultValue={look.name} className="held-focus shrink-0" />
      <Card>
        <ThemeRow look={look} mode={mode} open={open} />
        {projects ? (
          <>
            <button type="button" className="flex h-9 w-full cursor-pointer items-center gap-2 px-2.5 text-xs hover:bg-fill">
              <span className="flex-1 text-start">Projects</span>
              <span className="text-muted-foreground">{picked.length} picked</span>
              <ChevronDown className="size-icon-xs text-faint-foreground" />
            </button>
            <div className="flex flex-col py-1">
              {WHERE.map(({ project: each, from }) => (
                <button key={each.id} type="button" className="flex h-8 cursor-pointer items-center gap-2 px-2.5 text-xs hover:bg-fill">
                  <CheckboxMark checked={picked.includes(each.id)} />
                  <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} size="size-4 text-badge" />
                  <span className="min-w-0 flex-1 truncate text-start">{each.name}</span>
                  <span className="shrink-0 text-2xs text-faint-foreground">in {from}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <Row label="Projects" onward>
            {picked.length ? <Badges ids={picked} /> : "None"}
          </Row>
        )}
      </Card>
      {projects && <p className="-mt-2 px-1 text-2xs text-faint-foreground">Picked projects move here with their chats.</p>}
      <span className="flex-1" />
      <div className="flex shrink-0 flex-col gap-1">
        <Button disabled={!named} className="w-full justify-center disabled:opacity-disabled">
          Create space
        </Button>
        <Button variant="ghost" className="w-full justify-center text-muted-foreground">
          Cancel
        </Button>
      </div>
    </div>
  );
}

function Badges({ ids }: { ids: string[] }) {
  return (
    <span className="flex items-center gap-1">
      {ids.map((id) => {
        const each = project(id);
        return <ProjectBadge key={id} id={id} name={each.name} icon={each.icon} colour={each.colour} size="size-4 text-badge" />;
      })}
      <span className="ps-0.5">{ids.length}</span>
    </span>
  );
}

/** A space's settings' rows, the page's and the panel's alike. */
function Settings({ look, mode, open, hovered }: { look: Look; mode: Appearance; open?: Open; hovered?: string }) {
  const ids = PROJECTS_IN[look.id] ?? [];
  return (
    <>
      <Card>
        <ThemeRow look={look} mode={mode} open={open} />
        <Row label="View">
          <Segmented
            label="View"
            value="projects"
            onChange={noop}
            options={[
              { value: "projects", label: "Projects" },
              { value: "inbox", label: "Inbox" },
            ]}
          />
        </Row>
        <Row label="Show finished chats">
          <Switch defaultChecked />
        </Row>
      </Card>
      <div className="flex shrink-0 flex-col gap-0.5">
        <Label end={<span className="font-normal tracking-normal normal-case">{ids.length}</span>}>Projects</Label>
        {ids.map((id) => {
          const each = project(id);
          const lit = id === hovered;
          return (
            <div key={id} className={cx("group/project flex h-8 items-center gap-2 rounded-control px-2 text-xs hover:bg-fill", lit && "bg-fill")}>
              <ProjectBadge id={id} name={each.name} icon={each.icon} colour={each.colour} size="size-4 text-badge" />
              <span className="min-w-0 flex-1 truncate">{each.name}</span>
              <button
                type="button"
                aria-label={`Remove ${each.name}`}
                className={cx("flex size-5 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-fill-hover hover:text-foreground group-hover/project:opacity-100", !lit && "opacity-0")}
              >
                <X className="size-icon-xs" />
              </button>
            </div>
          );
        })}
        <button type="button" className="flex h-8 cursor-pointer items-center gap-2 rounded-control px-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground">
          <Plus className="size-4" />
          Add project…
        </button>
      </div>
    </>
  );
}

/** 3a: the space's settings as Create's page, its name at the head. Done goes back to its list. */
export function ManagePage({ look, mode = "auto", open, hovered }: { look: Look; mode?: Appearance; open?: Open; hovered?: string }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 px-1 pt-10">
      <div className="flex shrink-0 flex-col items-center gap-2.5">
        <Well look={look} open={open} />
        <input aria-label="Space name" defaultValue={look.name} className="w-full rounded-control bg-transparent py-1 text-center text-sm font-semibold outline-none hover:bg-fill-subtle focus-visible:bg-fill-subtle" />
      </div>
      <Settings look={look} mode={mode} open={open} hovered={hovered} />
      <span className="flex-1" />
      <div className="flex shrink-0 flex-col gap-1">
        <Button className="w-full justify-center">Done</Button>
        <Button variant="ghost" className="w-full justify-center text-destructive hover:text-destructive">
          <Trash />
          Delete space…
        </Button>
      </div>
    </div>
  );
}

/** 3b: the same rows in a panel hung from the header, the list behind it. */
export function ManagePanel({ look, mode = "auto" }: { look: Look; mode?: Appearance }) {
  return (
    <div className="flex flex-col gap-3 p-2.5">
      <div className="flex items-center gap-2">
        <Well look={look} small />
        <Input aria-label="Space name" defaultValue={look.name} className="min-w-0 flex-1" />
      </div>
      <Settings look={look} mode={mode} />
      <span aria-hidden className="h-px bg-divider" />
      <button type="button" className="flex h-8 cursor-pointer items-center gap-2 rounded-control px-2 text-xs text-destructive hover:bg-fill">
        <Trash className="size-4" />
        Delete space…
      </button>
    </div>
  );
}

