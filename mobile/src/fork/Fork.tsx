// Fork from an answer (`at`, its turn, as the desktop's icon under it) or the latest, as its ⋯ menu Fork (session/fork.tsx) and its places (thread/fork-menu.tsx)
// [D1063, D1068]: Rust's check first, unsigned; then the one place it offers (a new worktree, or the chat alone), signed
// with no prompt, its fingerprint along, so Rust refuses if the answer changed meanwhile. Another agent is the Mac's.
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { failure } from "../../../app/shared/session/run";
import { signed } from "../act/act";
import { confirm } from "../ask";
import { forMac } from "../compose/state";
import { lists } from "../mac/mac";
import { sessionId } from "../../../app/shared/session/side";

/** What Rust's check offers on an answer; `worktree` null in a chat with no project, which forks its conversation only. */
type Offer = { at: string; worktree: "snapshot" | "none" | "gone" | "sourceGone" | "repos" | null; fingerprint: string };

/** Forks session `id` at answer `at`, else its latest, as the Mac names it; `onForked` opens the new session. */
export function Fork({ id, at, onForked, onClose }: { id: string; at?: string; onForked: (id: string, title: string) => void; onClose: () => void }) {
  const { run } = forMac();
  const [made] = useState(sessionId);
  useEffect(() => {
    // Rust's check on its latest answer, `at` naming it (a wake's own end too), unsigned like `--check` [D87].
    void run(at ? ["fork", id, "--check", at] : ["fork", id, "--latest"]).then(async (reply) => {
      if (!reply.ok) {
        if (reply.error === "none") Alert.alert(String(reply.message ?? "No answer to fork from yet."));
        else Alert.alert("Couldn't check this answer", failure(reply));
        return onClose();
      }
      const offer = { ...(reply as unknown as Offer), ...(at ? { at } : {}) };
      const ok = await confirm({
        title: "Fork this session?",
        body: offer.worktree ? "Starts a new session in its own worktree from this answer." : "Starts a new chat from this answer.",
        confirm: "Fork",
      });
      if (!ok) return onClose();
      const title = `Fork of ${lists.get().rows.find((row) => row.id === id)?.title ?? ""}`;
      const forked = await signed(["fork", id, made, "--at", offer.at, "--where", offer.worktree ? "worktree" : "chat", "--fingerprint", offer.fingerprint]);
      onClose();
      if (!forked.ok) return Alert.alert("Couldn't fork", failure(forked));
      onForked(String(forked.session ?? made), title);
    });
  }, []);
  return null;
}
