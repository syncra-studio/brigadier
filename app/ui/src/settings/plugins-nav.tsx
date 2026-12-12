import { type ReactNode, useSyncExternalStore } from "react";

import { CommandKindIcon } from "../components/composer/kind-icons";
import { NavHeader, NavList, NavRow, NavSection } from "../components/nav";
import { ArrowLeft, FolderOpen, Grid, Link, MagnifyingGlassSearch, Mcp, Plug, Plugin } from "../icons";
import { store } from "../onboarding/api";
import { openSettingsRoute } from "./shell";

/*
 * Extensions' own nav, in place of Settings' while it's open: what to show (each kind, with its count), the
 * ways to add, and back to the rest of Settings. The page and the composer's Browse and add read and set the same view.
 */

// "mcp": the main window's sheet's MCP servers, a service's server among them.
export type Show = "all" | "service" | "skill" | "server" | "extension" | "mcp";
export type Way = "catalog" | "folder" | "server" | "extension";
type View = { show: Show; add: Way | null; counts: Partial<Record<Show, number>> };

let view: View = { show: "all", add: null, counts: {} };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

export const useCapsView = () => useSyncExternalStore(subscribe, () => view);
export function setCapsView(change: Partial<View>): void {
  view = { ...view, ...change };
  for (const listener of listeners) listener();
}

/** The main window's Extensions sheet (plugins-sheet): open, and the detail of the `plugins/<detail>` route it shows. */
export const sheet = store<{ open: boolean; detail: string | null }>({ open: false, detail: null });
/** Opens the sheet at a `plugins` route, on Add's `way` where given; under Skills for a skill, else MCP servers unless it last showed Skills. */
export function openExtensionsSheet(route: string, way?: string): void {
  const detail = route.startsWith("plugins/") ? decodeURIComponent(route.slice("plugins/".length)) : null;
  const skill = detail?.startsWith("skill:") || (!detail?.startsWith("server:") && view.show === "skill");
  setCapsView({ add: (way as Way | undefined) ?? null, show: skill ? "skill" : "mcp" });
  sheet.set({ open: true, detail });
}

/** Opens Extensions, on Add's `way` where given: the sheet in the main window, Settings' page in its own. */
export function openExtensions(way?: Way): void {
  openSettingsRoute("plugins", undefined, way);
}

const KINDS: { value: Show; label: string; icon: ReactNode }[] = [
  { value: "all", label: "Everything", icon: <Grid /> },
  { value: "service", label: "Services", icon: <Plug /> },
  { value: "skill", label: "Skills", icon: <CommandKindIcon kind="skill" /> },
  { value: "server", label: "MCP servers", icon: <Mcp /> },
  { value: "extension", label: "Extensions", icon: <Plugin /> },
];
const WAYS: { value: Way; label: string; icon: ReactNode }[] = [
  { value: "catalog", label: "Browse the catalog", icon: <MagnifyingGlassSearch /> },
  { value: "folder", label: "Skill from a folder", icon: <FolderOpen /> },
  { value: "server", label: "Paste an MCP server", icon: <Link /> },
  { value: "extension", label: "Extension from a folder or GitHub", icon: <Plugin /> },
];

export function ExtensionsNav({ back }: { back: () => void }) {
  const { show, counts } = useCapsView();
  return (
    <>
      <NavHeader title="Extensions" />
      <div className="scroll-edge-fade edge-fade-settings-nav scroll-gutter flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2">
        <NavSection>
          <NavList>
            {KINDS.map((each) => (
              <li key={each.value}>
                <NavRow aria-current={show === each.value ? "page" : undefined} onClick={() => (setCapsView({ show: each.value }), openExtensions())}>
                  {each.icon}
                  <span className="min-w-0 flex-1 truncate">{each.label}</span>
                  {counts[each.value] !== undefined && <span className="text-xs text-faint-foreground">{counts[each.value]}</span>}
                </NavRow>
              </li>
            ))}
          </NavList>
        </NavSection>
        <NavSection title="Add">
          <NavList>
            {WAYS.map((each) => (
              <li key={each.value}>
                <NavRow onClick={() => openExtensions(each.value)}>
                  {each.icon}
                  <span className="truncate">{each.label}</span>
                </NavRow>
              </li>
            ))}
          </NavList>
        </NavSection>
      </div>
      <div className="shrink-0 ps-2 pe-2.5 pt-1 pb-2">
        <NavRow onClick={back}>
          <ArrowLeft className="text-quiet-foreground" />
          <span className="truncate">All settings</span>
        </NavRow>
      </div>
    </>
  );
}
