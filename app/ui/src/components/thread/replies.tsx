import { useContext } from "react";

import { MADE_WORDS } from "../../../../shared/session/made";
import { SessionOfThread } from "../../accounts/limit";
import { useSteadyRow } from "../../daemon";
import { daemonRun } from "../../session/composer";
import type { ComposerRow } from "../../session/queued";
import { sendMessage, useSending } from "../../session/sent";
import { Button } from "../button";

/**
 * The replies its agent suggests to the latest answer (`brigadier suggest`): a press sends one as a typed message, the
 * draft kept. Rust takes them back once anything is sent; till it has, one on its way or queued hides them here.
 */
export function Replies({ replies }: { replies: readonly string[] }) {
  const at = useContext(SessionOfThread);
  const id = at?.id ?? "";
  const sending = useSending(id);
  const row: ComposerRow | undefined = useSteadyRow(id);
  if (!at || sending || row?.queue?.items.length) return null;
  return (
    <div role="group" aria-label={MADE_WORDS.replies} className="flex flex-wrap gap-1.5 pt-1 motion-safe:animate-fade-in">
      {replies.map((reply) => (
        <Button key={reply} size="sm" variant="soft" className="max-w-full" title={reply} disabled={at.offline} onClick={() => void sendMessage(daemonRun, id, reply)}>
          <span className="truncate">{reply}</span>
        </Button>
      ))}
    </div>
  );
}
