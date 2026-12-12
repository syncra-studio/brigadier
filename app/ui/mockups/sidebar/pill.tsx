// `&pill=single|a|b|c`: the top pill as it's being rebuilt (branch, then Search for the commander, then the session
// menu), drawn over the real one from the real parts; `a|b|c` three ways to show a session working in several repos, as
// Rust names them (folder.rs claim: each repo's branch from the session's title, so mostly one name). Throwaway.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { TooltipIconButton } from "../../src/components/icon-button";
import { Branch, MagnifyingGlassSearch, SettingsSlider } from "../../src/icons";
import { useGit } from "../../src/panel/git";
import { setPanelOpen } from "../../src/panel/memory";
import { daemonRun } from "../../src/session/composer";
import { keysOf } from "../../src/shortcuts";

type Repo = { name: string; branch: string | null; claimed: boolean };
const BRANCH_PART = "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control text-start focus-visible:focus-ring";

function Pill({ look }: { look: string }) {
  const { source } = useGit();
  const active = location.hash.split("/")[1] ?? "";
  const [repos, setRepos] = useState<Repo[]>([]);
  useEffect(() => {
    if (look !== "single") void daemonRun(["source", active, "repos"]).then((reply) => reply.ok && setRepos(reply.repos.filter((repo: Repo) => repo.claimed)));
  }, [look, active]);
  const branch = look === "single" ? source?.branch : repos[0]?.branch;
  if (!branch) return null;
  const same = repos.every((repo) => repo.branch === branch);
  const label =
    look === "single" ? (
      <span className="min-w-0 flex-1 truncate">{branch}</span>
    ) : look === "a" ? (
      <>
        <span className="min-w-0 truncate">{same ? branch : `${repos.length} branches`}</span>
        <span className="shrink-0 text-2xs text-faint-foreground">{repos.length} repos</span>
      </>
    ) : look === "b" ? (
      <>
        <span className="min-w-0 truncate">{repos[0]!.name}</span>
        <span className="shrink-0 text-2xs text-faint-foreground">+{repos.length - 1}</span>
      </>
    ) : (
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate">{repos.map((repo) => repo.name).join(", ")}</span>
        <span className="truncate text-2xs text-faint-foreground">{same ? branch : `${repos.length} branches`}</span>
      </span>
    );
  return (
    <div data-mock className="sidebar-pill">
      {/* Several repos: the branch part opens the side panel, whose Changes already lists each repo with its branch. */}
      <button type="button" onClick={() => setPanelOpen(active, true)} className={BRANCH_PART}>
        <Branch className="shrink-0 text-faint-foreground" />
        {label}
      </button>
      <TooltipIconButton tooltip="Search" shortcut={keysOf("search")[0]} className="-me-1">
        <MagnifyingGlassSearch />
      </TooltipIconButton>
      <TooltipIconButton tooltip="Session menu" className="-me-1.5">
        <SettingsSlider />
      </TooltipIconButton>
    </div>
  );
}

export function showPill(look: string) {
  const host = document.createElement("div");
  host.className = "contents";
  createRoot(host).render(<Pill look={look} />);
  // The real pill hides; ours takes its place, kept there as the sidebar draws.
  const place = () => {
    const real = document.querySelector<HTMLElement>(".sidebar-pill:not([data-mock])");
    if (!real) return;
    if (!real.classList.contains("hidden")) real.classList.add("hidden");
    if (real.previousSibling !== host) real.before(host);
  };
  new MutationObserver(place).observe(document.body, { childList: true, subtree: true });
  place();
}
