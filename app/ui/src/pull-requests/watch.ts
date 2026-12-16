import { useState } from "react";

import { showToast } from "../components/toast";
import { useRow } from "../daemon";
import { prAct } from "../landing/pr-act";
import { errorText, run } from "../onboarding/api";
import { isWatching, wholeSha, watchArgs } from "../../../shared/live-folders";

const failed = (what: string) => (error: unknown) => void showToast(`${what}: ${errorText(error)}`, { tone: "error" });

/** Whether a chat is woken for one of its pull requests (checks, reviews, conflicts), and the switch of it, shown at once. */
export function useWatch(session: string | undefined, ref: string | null | undefined): { on: boolean; toggle: () => void } {
  const watch = useRow(session)?.prWatch;
  const [asked, setAsked] = useState<boolean | null>(null);
  const on = asked ?? (Boolean(ref) && isWatching(watch, ref!));
  const toggle = () => {
    if (!session || !ref || asked !== null) return;
    setAsked(!on);
    run(["host", session, ...watchArgs(watch, ref)])
      .catch(failed("Couldn't change the watch"))
      .finally(() => setAsked(null));
  };
  return { on, toggle };
}

/** Brings a pull request's branch up to its base, as its chat's account; `sha`, the head it was read at, guards it once known whole. */
export function useUpdateBranch(session: string | undefined, ref: string | null | undefined, sha: string | null | undefined, done?: () => void): { busy: boolean; update: () => void } {
  const [busy, setBusy] = useState(false);
  const update = () => {
    if (!ref || busy) return;
    setBusy(true);
    const head = wholeSha(sha);
    prAct("update-branch", { ref, owner: session }, ...(head ? ["--head", head] : []))
      .then(() => (showToast("Branch updated", { tone: "success" }), done?.()), failed("Couldn't update the branch"))
      .finally(() => setBusy(false));
  };
  return { busy, update };
}
