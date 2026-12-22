import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { NavList, NavRow, NavSection } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { Select } from "../components/select";
import { DotsHorizontal, Folder, Plus } from "../icons";
import { NO_PROJECT } from "../note/top-bar";
import { useProjects } from "../projects/projects";
import { SearchField } from "../settings/archived-toolbar";
import { Path, PathBar } from "../shell/path-bar";
import { ProjectBadge } from "../sidebar/row";
import { NOTE_WORDS } from "../../../shared/notes";
import { ALL } from "./route";

/* The full page both Notes and Scheduled are: one head, one search and project filter, then titled groups of rows. */

export function LibraryPage({
  slot,
  title,
  make,
  onMake,
  search,
  query,
  onQuery,
  project,
  onProject,
  notice,
  children,
}: {
  slot: string;
  title: string;
  make: string;
  onMake: () => void;
  search: string;
  query: string;
  onQuery: (next: string) => void;
  project: string;
  onProject: (next: string) => void;
  notice?: ReactNode;
  children: ReactNode;
}) {
  const projects = useProjects()?.filter((each) => !each.pending) ?? [];
  return (
    <section aria-label={title} className="flex min-h-0 flex-1 flex-col">
      <PathBar slot={slot}>
        <Path parts={[{ label: title }]} />
      </PathBar>
      <div className="flex shrink-0 items-center gap-2 px-6 pt-2 pb-4">
        <SearchField label={search} value={query} onChange={onQuery} />
        <Select
          label="Project"
          value={project}
          className="w-44"
          icon={project === ALL ? <Folder /> : <Badge project={project} />}
          options={[{ value: ALL, label: NOTE_WORDS.all }, ...projects.map((each) => ({ value: each.id, label: each.name })), { value: "", label: NO_PROJECT }]}
          onChange={onProject}
        />
        <Button onClick={onMake}>
          <Plus aria-hidden />
          {make}
        </Button>
      </div>
      {notice}
      <div className="scroll-gutter-both scroll-edge-fade flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-6">{children}</div>
    </section>
  );
}

function Badge({ project }: { project: string }) {
  const each = useProjects()?.find((one) => one.id === project);
  return each ? <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} /> : <ProjectBadge name={null} />;
}

export function Group({ title, open: controlled, onOpenChange, children }: { title: string; open?: boolean; onOpenChange?: (open: boolean) => void; children: ReactNode }) {
  const [uncontrolled, setUncontrolled] = useState(true);
  const open = controlled ?? uncontrolled;
  return (
    <NavSection title={title} open={open} onOpenChange={onOpenChange ?? setUncontrolled}>
      <NavList>{children}</NavList>
    </NavSection>
  );
}

/** One note or schedule: its mark, name, a line of what's in it, its project, and its age or next run, which gives way to ⋯. */
export function LibraryRow({
  mark,
  name,
  typed,
  line,
  project,
  end,
  items,
  label,
  onOpen,
  onRename,
  children,
}: {
  mark: ReactNode;
  name: string;
  /** What Rename starts from. */
  typed: string;
  line: string;
  project: string;
  end: ReactNode;
  items: (rename: () => void) => ReactNode;
  label: string;
  onOpen: () => void;
  onRename?: (name: string) => void;
  children?: ReactNode;
}) {
  const [renaming, setRenaming] = useState(false);
  const known = useProjects()?.find((each) => each.id === project);
  const done = (next: string) => {
    setRenaming(false);
    if (onRename && next.trim() !== typed) onRename(next.trim());
  };
  const menu = items(() => onRename && requestAnimationFrame(() => setRenaming(true)));
  if (renaming)
    return (
      <li className="py-0.5">
        <Input
          aria-label={label}
          autoFocus
          defaultValue={typed}
          className="h-9"
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => done(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") done(event.currentTarget.value);
            if (event.key === "Escape") (event.preventDefault(), setRenaming(false));
          }}
        />
      </li>
    );
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<li className="group/row relative" />}>
        <NavRow className="h-10 gap-3" onClick={onOpen}>
          <span aria-hidden className="flex w-icon-md shrink-0 justify-center leading-none">{mark}</span>
          <span className="w-1/3 max-w-64 shrink-0 truncate font-medium">{name}</span>
          <span className="min-w-0 flex-1 truncate text-quiet-foreground">{line}</span>
          <span className="flex w-28 shrink-0 items-center gap-2 text-quiet-foreground">
            {known && (
              <>
                <ProjectBadge id={known.id} name={known.name} icon={known.icon} colour={known.colour} />
                <span className="truncate">{known.name}</span>
              </>
            )}
          </span>
          <span className="flex w-32 shrink-0 items-center justify-end pe-1 text-end text-faint-foreground tabular-nums">
            <span className={cx("group-hover/row:invisible group-has-focus-visible/row:invisible group-has-data-popup-open/row:invisible")}>{end}</span>
          </span>
        </NavRow>
        <RowActionsSlot>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction aria-label={`Actions for ${name}`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" finalFocus={false}>{menu}</DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      </ContextMenuTrigger>
      <ContextMenuContent finalFocus={false}>{menu}</ContextMenuContent>
      {children}
    </ContextMenu>
  );
}

/** A search or filter with nothing under it. */
export const NoMatch = ({ words }: { words: string }) => <p className="px-2 py-1 text-sm text-faint-foreground">{words}</p>;

/** Now, again each half minute, for ages and next runs. */
export function useTick(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
