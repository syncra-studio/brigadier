// Mockup fixture, not the app: three regroupings of Settings' sidebar (?v=A|B|C), drawn with the real nav parts.
import { type ComponentType, useState } from "react";
import { createRoot } from "react-dom/client";

import { NavHeader, NavList, NavRow, NavSection } from "../src/components/nav";
import { Archive, ArrowLeft, Branch, Cursor, Download, Globe, type IconProps, KeyboardShortcut, MagnifyingGlassSearch, Plug, Plugin, RobotHead, SettingsCog, SettingsSlider, Shuffle, Storage } from "../src/icons";
import "../src/theme.css";

type Page = { label: string; icon: ComponentType<IconProps>; line: string };
const P = {
  general: { label: "General", icon: SettingsCog, line: "Appearance, sounds, notifications" },
  configuration: { label: "Configuration", icon: SettingsSlider, line: "Defaults for new chats" },
  shortcuts: { label: "Keyboard shortcuts", icon: KeyboardShortcut, line: "Every key the app answers" },
  providers: { label: "Providers", icon: RobotHead, line: "Claude, Codex, Gemini: accounts and usage" },
  routing: { label: "Routing", icon: Shuffle, line: "Which model does which job" },
  plugins: { label: "Plugins", icon: Plugin, line: "Skills, MCP servers and apps" },
  git: { label: "Git", icon: Branch, line: "Branches, commits and pull requests" },
  computerUse: { label: "Computer use", icon: Cursor, line: "Agents driving apps on this Mac" },
  connections: { label: "Connections", icon: Plug, line: "Phones paired with this Mac" },
  browser: { label: "Browser", icon: Globe, line: "The built-in browser" },
  browserImport: { label: "Import Browser Data", icon: Download, line: "Bookmarks and logins from Chrome, Safari, Arc" },
  storage: { label: "Storage", icon: Storage, line: "What Brigadier keeps on disk" },
  archived: { label: "Archived", icon: Archive, line: "Chats put away" },
} satisfies Record<string, Page>;

type Group = { title?: string; pages: Page[] };
const VARIANTS: Record<string, Group[]> = {
  // Agents split by what each page is about: the models, what they can use, the phone.
  A: [
    { title: "Personal", pages: [P.general, P.configuration, P.shortcuts] },
    { title: "Models", pages: [P.providers, P.routing] },
    { title: "Tools", pages: [P.plugins, P.git, P.computerUse] },
    { title: "Devices", pages: [P.connections] },
    { title: "Browser & Data", pages: [P.browser, P.browserImport, P.storage] },
    { pages: [P.archived] },
  ],
  // Agents keeps only the agents' own pages; what reaches outside the app moves to "This Mac".
  B: [
    { title: "Personal", pages: [P.general, P.configuration, P.shortcuts] },
    { title: "Agents", pages: [P.providers, P.routing, P.plugins] },
    { title: "This Mac", pages: [P.git, P.computerUse, P.browser, P.connections] },
    { title: "Data", pages: [P.browserImport, P.storage, P.archived] },
  ],
  // Four even groups of three or four, the phone beside your own settings.
  C: [
    { title: "You", pages: [P.general, P.configuration, P.shortcuts, P.connections] },
    { title: "AI", pages: [P.providers, P.routing, P.plugins, P.computerUse] },
    { title: "Workspace", pages: [P.git, P.browser, P.browserImport] },
    { title: "Data", pages: [P.storage, P.archived] },
  ],
};

function Mock({ groups }: { groups: Group[] }) {
  const [current, setCurrent] = useState<Page>(P.providers);
  const Icon = current.icon;
  return (
    <div className="fixed inset-0 flex">
      <div className="flex w-[260px] shrink-0 flex-col pt-tab-bar">
        <NavHeader title="Settings" />
        <div className="ps-2 pe-2.5 pb-2">
          <label className="flex h-nav-search min-w-0 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3">
            <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
            <input placeholder="Search" className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint-foreground" />
          </label>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pe-2.5 pt-1 pb-2">
          {groups.map((group, index) => (
            <NavSection key={index} title={group.title}>
              <NavList>
                {group.pages.map((page) => (
                  <li key={page.label}>
                    <NavRow aria-current={page === current ? "page" : undefined} onClick={() => setCurrent(page)}>
                      <page.icon className="text-quiet-foreground" />
                      <span className="truncate">{page.label}</span>
                    </NavRow>
                  </li>
                ))}
              </NavList>
            </NavSection>
          ))}
        </div>
        <div className="shrink-0 ps-2 pe-2.5 pt-1 pb-2">
          <NavRow>
            <ArrowLeft className="text-quiet-foreground" />
            <span className="truncate">Back to app</span>
          </NavRow>
        </div>
      </div>
      <main className="main-surface flex min-w-0 flex-1 flex-col items-center pt-16">
        <div className="flex w-full max-w-reading flex-col gap-2 px-6">
          <Icon className="size-6 text-quiet-foreground" />
          <h1 className="text-xl font-semibold">{current.label}</h1>
          <p className="text-sm text-quiet-foreground">{current.line}</p>
        </div>
      </main>
    </div>
  );
}

const variant = new URLSearchParams(location.search).get("v") ?? "A";
createRoot(document.getElementById("root")!).render(<Mock groups={VARIANTS[variant] ?? VARIANTS.A!} />);
