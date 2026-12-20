import { browserPage } from "../browser/pages";
import { copyWithToast } from "../components/copy-button";
import { showToast } from "../components/toast";
import { run } from "../onboarding/api";
import { CHAT, HOME, tabsOf } from "./tab-store";

/** ⇧⌘C: copies what's in front: the page's link, the file's path, else the chat's branch. */
export function copyCurrent(): void {
  const nothing = () => void showToast("Nothing to copy here", { id: "copied" });
  front().then(([text, what]) => (text ? copyWithToast(text, what) : nothing()), nothing);
}

async function front(): Promise<[text: string | null | undefined, what: string]> {
  const { hash } = window.location;
  const thread = hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : null;
  if (!thread && hash !== "") return [null, ""];
  const { tabs, active } = tabsOf(thread ?? HOME);
  const tab = active === CHAT ? undefined : tabs.find((each) => each.id === active);
  const target = tab?.target;
  if (tab?.kind === "browser") return [browserPage(tab.id)?.url || target, "link"];
  if (target && tab.kind === "file") return [target, "path"];
  return [thread && (await run(["source", thread, "truth"])).truth.branch, "branch name"];
}
