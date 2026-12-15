import { browserPage } from "../browser/pages";
import { copyWithToast } from "../components/copy-button";
import { showToast } from "../components/toast";
import { run } from "../onboarding/api";
import { prPageOf } from "../pull-requests/route";
import { CHAT, HOME, isRef, own, tabsOf } from "./tab-store";

/** ⇧⌘C: copies what's in front: the page's link, the file's path, the pull request's link, else the chat's branch. */
export function copyCurrent(): void {
  const nothing = () => void showToast("Nothing to copy here", { id: "copied" });
  front().then(([text, what]) => (text ? copyWithToast(text, what) : nothing()), nothing);
}

async function front(): Promise<[text: string | null | undefined, what: string]> {
  const { hash } = window.location;
  const ref = prPageOf(hash);
  if (ref) return [await prLink("@", ref), "link"];
  const thread = hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : null;
  if (!thread && hash !== "") return [null, ""];
  const { tabs, active } = tabsOf(thread ?? HOME);
  const tab = active === CHAT ? undefined : tabs.find((each) => each.id === active);
  const target = tab?.target;
  if (tab?.kind === "browser") return [browserPage(tab.id)?.url || target, "link"];
  if (target && tab.kind === "file") return [target, "path"];
  // On Home, read for its project, as the tab itself is (tab-views.tsx).
  if (target && tab.kind === "pr" && target !== "list") return [await prLink(thread ?? (isRef(target) ? "@" : own(HOME).slice(HOME.length + 1)), target), "link"];
  return [thread && (await run(["source", thread, "truth"])).truth.branch, "branch name"];
}

/** The link of a pull request on screen, from its last read. */
const prLink = async (host: string, target: string): Promise<string | undefined> => (await run(["host", host, "view", target, "kept"])).pr?.url;
