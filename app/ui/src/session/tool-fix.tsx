import { useContext } from "react";

import { SessionOfThread } from "../accounts/limit";
import { ErrorAction, ErrorState } from "../components/thread/error-state";
import { openSettings } from "../settings/shell";
import { RaiseAction } from "../offer/raise";
import type { ToolFix } from "../../../shared/words";
import { toolFixTarget } from "../../../shared/thread-rows";
import { daemonRun } from "./composer";
import { sendMessage } from "./sent";

/**
 * A failed `brigadier skill run`, `mcp`, `sim` or `computer` under its row: its plain line and one button [D60].
 * Accounts opens Settings › Providers and Install the agent's own page there; for `sim` and `computer`, Install and
 * Turn on put up their setup card, or run the command again once they're ready; Retry asks the agent to run it again.
 */
export function ToolFixLine({ fix, command }: { fix: ToolFix; command: string }) {
  const at = useContext(SessionOfThread);
  const target = toolFixTarget(fix);
  const again = at && !at.offline ? () => void sendMessage(daemonRun, at.id, `Run \`${command}\` again.`) : null;
  if (target !== "retry" && "feature" in target) {
    const immediate = target.feature === "browser" || target.feature === "mcp";
    return (
      <ErrorState
        summary={fix.line}
        action={
          <RaiseAction to={immediate ? { ...target, accept: true } : target} onReady={again ?? undefined}>
            {fix.fix}
          </RaiseAction>
        }
      />
    );
  }
  const go = target === "retry" ? again : () => openSettings(target.page, undefined, target.agent);
  return <ErrorState summary={fix.line} action={go && <ErrorAction onClick={go}>{fix.fix}</ErrorAction>} />;
}
