import { useRef, useState } from "react";

import { switchAsk } from "../../../../shared/session/composer";
import type { Connections } from "../../../../shared/words";
import { ConfirmForm } from "../confirm-dialog";
import { Dialog, DialogContent } from "../dialog";

/**
 * "Switch to X?": the chat goes on with another agent, as a new conversation it hands what's done to. `fork`: the
 * same confirm with Fork's words, naming the agent before the conversation goes to it [D90, D162, D1071].
 */
export function SwitchAgentDialog({
  to,
  onCancel,
  onConfirm,
  fork = false,
  connections,
}: {
  /** The agent's name; null while closed. */
  to: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  fork?: boolean;
  /** Another login's servers and connectors that differ, named first [D225]. */
  connections?: Connections | null;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  // Kept while the dialog animates out.
  const [name, setName] = useState(to ?? "");
  if (to !== null && to !== name) setName(to);
  return (
    <Dialog open={to !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent initialFocus={confirm}>
        <ConfirmForm
          {...switchAsk(name, fork, connections)}
          onCancel={onCancel}
          onConfirm={onConfirm}
          confirmRef={confirm}
        />
      </DialogContent>
    </Dialog>
  );
}

