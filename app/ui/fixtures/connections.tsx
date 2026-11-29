// Mockup only: Settings › Connections on fake data, in Settings' nav where it sits: C, the look picked (?v=c), or
// ?v=real, the app's own page on a fake daemon. &state=new opens with no phone paired yet. Connect a phone plays the pairing: a phone scans 4 s later. Not the app.
import "../src/theme.css";
import "./fixtures.css";
// Settings' pages first, as the app loads them: General and the pages list import each other.
import { SETTINGS_GROUPS, SETTINGS_PAGES } from "../src/settings/pages";

import { createRoot } from "react-dom/client";

import { NavList, NavRow, NavSection } from "../src/components/nav";
import { Segmented } from "../src/components/segmented";
import { Toaster } from "../src/components/toast";
import { TooltipProvider } from "../src/components/tooltip";
import { Plug } from "../src/icons";
import { ConnectionsPage } from "../src/settings/connections";
import { VariantC } from "./connections-c";
import { fakeDaemon } from "./connections-real";

const params = new URLSearchParams(location.search);
const real = params.get("v") === "real";
if (real) await fakeDaemon(params.get("state") === "new");

function Nav() {
  return (
    <nav aria-label="Settings" className="mockup-nav w-60 shrink-0 flex-col gap-4 overflow-y-auto px-2 pt-tab-bar">
      {SETTINGS_GROUPS.map((group) => {
        const pages = SETTINGS_PAGES.filter((page) => page.group === group).map(({ id, label, icon }) => ({ id: id as string, label, icon }));
        // The page lists Connections only on its platform's build; here it's always shown.
        if (group === "Agents" && !pages.some((page) => page.id === "connections")) pages.push({ id: "connections", label: "Connections", icon: Plug });
        return (
          <NavSection key={group} title={group === "end" ? undefined : group}>
            <NavList>
              {pages.map(({ id, label, icon: Icon }) => (
                <li key={id}>
                  <NavRow aria-current={id === "connections" ? "page" : undefined}>
                    <Icon className="text-quiet-foreground" />
                    <span className="truncate">{label}</span>
                  </NavRow>
                </li>
              ))}
            </NavList>
          </NavSection>
        );
      })}
    </nav>
  );
}

/** The mockup's own switch, not part of the look: first time or with phones. */
function StateSwitch() {
  const state = params.get("state") === "new" ? "new" : "paired";
  return (
    <div className="fixed end-3 bottom-3 z-10">
      <Segmented
        label="Mockup state"
        value={state}
        options={[
          { value: "new", label: "First time" },
          { value: "paired", label: "With phones" },
        ]}
        onChange={(next) => {
          params.set("state", next);
          location.search = params.toString();
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <div className="flex h-full">
      <Nav />
      <main className="flex min-w-0 flex-1 overflow-x-clip pt-tab-bar">
        {real ? <ConnectionsPage /> : <VariantC />}
      </main>
    </div>
    <StateSwitch />
    <Toaster />
  </TooltipProvider>,
);
