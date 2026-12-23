import { type ReactNode, useState } from "react";

import { useProfiles } from "../browser/profiles";
import { Button } from "../components/button";
import { CheckboxMark } from "../components/checkbox";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { ChevronDown, ChevronRight, Pencil } from "../icons";
import { SimpleSmile } from "../icons/note";
import type { Project } from "../projects/projects";
import { Login, Profile } from "../projects/settings";
import { useScopes } from "../pull-requests/sections";
import { ProjectBadge } from "./row";
import { IconPopover, LookDot, lookName, ThemePanel } from "./space-look";
import { SpaceMark } from "./space-mark";
import { cancelDraft, createSpace, draftPicks, draftSpace, type Spaces } from "./spaces";
import type { Space } from "../../../shared/spaces";

/*
 * New space: a page in the sidebar's own column, where the space will live. Its name, its icon, its theme (the window
 * wears it as it's picked), the projects that move in, and with more than one to pick from, the GitHub account and
 * browser profile its projects follow; Create makes it, Cancel, Esc or leaving it makes nothing. Its icon,
 * theme and account rows are Space settings' too (space-page.tsx).
 */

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

/** A row of the card that picks from a menu; "" is none. */
function MenuRow({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: ReactNode }[]; onChange: (value: string) => void }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<Row label={label}>{options.find((each) => each.value === value)?.label}</Row>} />
      <DropdownMenuContent side="right" align="start">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as string)}>
          {options.map((each) => (
            <DropdownMenuRadioItem key={each.value} value={each.value}>
              {each.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const DEFAULT = { value: "", label: "Default" };

type Part = { space: Space; onChange: (part: Partial<Space>) => void };

/** The space's icon, large, opening its picker. */
export function IconField({ space, onChange, children }: Part & { children: ReactNode }) {
  return (
    <IconPopover
      space={space}
      onIcon={(icon) => onChange({ icon })}
      trigger={
        <button type="button" aria-label="Choose icon" className="relative flex size-16 shrink-0 cursor-pointer items-center justify-center rounded-surface bg-fill-subtle hover:bg-fill focus-visible:focus-ring aria-expanded:bg-fill">
          {children}
          <span aria-hidden className="absolute -end-1 -bottom-1 flex size-5 items-center justify-center rounded-capsule border border-border bg-menu text-muted-foreground shadow-overlay">
            <Pencil className="size-icon-xs" />
          </span>
        </button>
      }
    />
  );
}

/** The space's theme, a row of a card, opening its panel beside the sidebar. */
export function ThemeRow({ label, space, onChange }: Part & { label: string }) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Row label={label}>
            <LookDot look={space} className="size-2.5" />
            <span className="truncate">{lookName(space)}</span>
          </Row>
        }
      />
      <PopoverContent side="right" align="center" sideOffset={16} padded={false}>
        <ThemePanel look={space} onLook={onChange} />
      </PopoverContent>
    </Popover>
  );
}

/** The GitHub account and browser profile the space's projects use where they have no pick of their own, a card with more than one to pick from. */
export function AccountsCard({ space, onChange }: Part) {
  const scopes = useScopes();
  const accounts = scopes?.githubAccounts ?? (scopes?.accounts ?? []).filter((each) => !each.includes(":") || each.startsWith("github:"));
  const profiles = useProfiles().filter((each) => !each.deleting);
  const account = space.github_account ?? "";
  const profile = space.browser_profile ?? "";
  const showAccounts = accounts.length > 1 || Boolean(account);
  const showProfiles = profiles.length > 1 || Boolean(profile);
  if (!showAccounts && !showProfiles) return null;
  return (
    <div className="flex shrink-0 flex-col divide-y divide-divider overflow-hidden rounded-control bg-fill-subtle">
      {showAccounts && (
        <MenuRow
          label="GitHub"
          value={account}
          onChange={(login) => onChange({ github_account: login || null })}
          // A pick signed out of since stays shown, so it can be seen and changed.
          options={[DEFAULT, ...[...accounts, ...(account && !accounts.includes(account) ? [account] : [])].map((login) => ({ value: login, label: <Login login={login} /> }))]}
        />
      )}
      {showProfiles && (
        <MenuRow
          label="Browser"
          value={profile}
          onChange={(id) => onChange({ browser_profile: id || null })}
          options={[DEFAULT, ...profiles.map((each) => ({ value: each.id, label: <Profile {...each} /> })), ...(profile && !profiles.some((each) => each.id === profile) ? [{ value: profile, label: "Removed profile" }] : [])]}
        />
      )}
    </div>
  );
}

export function CreateSpace({ draft, projects, seen }: { draft: Space; projects: Project[]; seen: Spaces }) {
  const picks = draftPicks.use();
  const [listing, setListing] = useState(false);
  const named = draft.name.trim() !== "";
  const set = (part: Partial<Space>) => {
    const now = draftSpace.get();
    if (now) draftSpace.set({ ...now, ...part });
  };
  const offered = projects.filter((each) => !each.out_of_sidebar);
  const nameOf = (id: string) => seen.list.find((each) => each.id === id)?.name ?? "";
  const toggle = (id: string) => {
    const now = draftPicks.get();
    draftPicks.set(now.includes(id) ? now.filter((each) => each !== id) : [...now, id]);
  };
  const pickedProjects = offered.filter((each) => picks.includes(each.id));
  return (
    <div
      data-space-page
      className="col-start-1 row-start-1 flex min-h-0 flex-1 animate-fade-in flex-col gap-4 px-1 pt-10"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        cancelDraft();
      }}
    >
      <div className="flex shrink-0 flex-col items-center gap-3 text-center">
        <IconField space={draft} onChange={set}>
          {draft.icon ? <SpaceMark space={draft} size="size-9 text-xs" glyph="size-3/5" /> : <SimpleSmile className="size-7 text-faint-foreground" />}
        </IconField>
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold">Create space</h2>
          <p className="text-2xs text-faint-foreground">A space keeps its own projects, chats and look.</p>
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
        onKeyDown={(event) => event.key === "Enter" && named && void createSpace()}
      />
      <div className="flex min-h-0 shrink flex-col divide-y divide-divider overflow-hidden rounded-control bg-fill-subtle">
        <ThemeRow label="Choose a theme" space={draft} onChange={set} />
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
      <AccountsCard space={draft} onChange={set} />
      <span className="flex-1" />
      <div className="flex shrink-0 flex-col gap-1">
        <Button disabled={!named} className="w-full justify-center disabled:opacity-disabled" onClick={() => void createSpace()}>
          Create space
        </Button>
        <Button variant="ghost" className="w-full justify-center text-muted-foreground" onClick={cancelDraft}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
