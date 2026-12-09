// The / menu's three groups [D6] and Settings › Plugins' line for a server reached through an agent [D38], from the
// real rows on fake data. Not the app: nothing here reaches a daemon.
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { TooltipProvider } from "../../src/components/tooltip";
import { cx } from "../../src/components/cx";
import { itemClasses, MenuRow } from "../../src/components/menu";
import { ComposerChip } from "../../src/components/composer/chip";
import { CommandKindIcon } from "../../src/components/composer/kind-icons";
import { RowText, SettingsCard } from "../../src/components/settings-card";

type Row = { kind: "command" | "skill" | "mcp"; label: string; description: string; hint?: string };
const GROUPS: [string, Row[]][] = [
  ["Commands", [
    { kind: "command", label: "/review", description: "Review a pull request" },
    { kind: "command", label: "/ponytail:ponytail", description: "Your plugin's command" },
    { kind: "skill", label: "/slack:summarize-channel", description: "A skill inside your Slack plugin" },
  ]],
  ["Skills", [
    { kind: "skill", label: "/frontend-design", description: "Distinctive visual design for new UI" },
    { kind: "skill", label: "/systematic-debugging", description: "Find the root cause before fixing" },
  ]],
  ["MCP servers", [
    { kind: "mcp", label: "/slack", description: "Search, read and send messages", hint: "Through Claude Code" },
    { kind: "mcp", label: "/github", description: "Triage PRs, issues and CI runs", hint: "Signed in" },
    { kind: "mcp", label: "/linear", description: "Plan and track issues and projects", hint: "Not signed in" },
  ]],
];

const Heading = ({ children }: { children: ReactNode }) => <p className="px-2 pt-2 pb-1 text-label text-muted-foreground">{children}</p>;

function Menu() {
  return (
    <div className="flex w-full flex-col rounded-menu border border-border bg-popover p-1 text-foreground">
      {GROUPS.map(([title, rows]) => (
        <div key={title} className="contents">
          <Heading>{title}</Heading>
          {rows.map((row, at) => (
            <div key={row.label} data-highlighted={(title === "MCP servers" && at === 0) || undefined} className={cx(itemClasses, "w-full text-start")}>
              <MenuRow icon={<CommandKindIcon kind={row.kind} />} title={row.label} detail={row.description} hint={row.hint} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-label text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

const STEPS = ["In Claude Code: install its plugin with /plugin, then /mcp › Slack › Sign in.", "In Codex: /plugins › Slack › Connect."];

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <main className="mx-auto flex max-w-xl flex-col gap-8 p-8">
      <Section title="1 · The / menu in a Claude chat: the agent's own, then the library's skills, then its MCP servers">
        <Menu />
      </Section>
      <Section title="2 · /slack picked: the chip that's sent">
        <div className="rounded-md border border-border bg-card px-3 py-2 text-sm">
          <ComposerChip chip={{ kind: "command", id: "mcp:slack", type: "mcp", label: "Use Slack" }} /> what did the team decide about the launch?
        </div>
      </Section>
      <Section title="3 · Settings › Plugins › Slack, an agent signed in">
        <SettingsCard>
          <div className="px-4 py-3">
            <RowText title="Slack" line="Ready · through Claude Code (this computer's login)" />
          </div>
        </SettingsCard>
      </Section>
      <Section title="4 · Settings › Plugins › Slack, no agent signed in">
        <SettingsCard>
          <div className="flex flex-col gap-2 px-4 py-3">
            <RowText title="Slack" line="Not signed in on any of your agents. Sign in from one of them:" />
            <ul className="flex list-disc flex-col gap-1 ps-5 text-label text-muted-foreground">
              {STEPS.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
            <button type="button" className="self-start text-label text-link">Use my own Slack app</button>
          </div>
        </SettingsCard>
      </Section>
    </main>
  </TooltipProvider>,
);
