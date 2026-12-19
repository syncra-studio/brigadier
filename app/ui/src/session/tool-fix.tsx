import { useContext } from "react";

import { SessionOfThread } from "../accounts/limit";
import { ErrorAction, ErrorState } from "../components/thread/error-state";
import { openSettings } from "../settings/shell";
import type { ToolFix } from "../../../shared/words";
import { toolFixTarget } from "../../../shared/thread-rows";
import { daemonRun } from "./composer";
import { sendMessage } from "./sent";

/**
 * A failed `brigadier skill run`, `mcp`, `sim` or `computer` under its row: its plain line and one button [D60].
 * Accounts opens Settings › Providers; Install and Turn on the agent's own page there or, for `sim` and `computer`,
 * that extension's page in Extensions; Retry asks the agent to run the command again.
 */
export function ToolFixLine({ fix, command }: { fix: ToolFix; command: string }) {
  const at = useContext(SessionOfThread);
  const target = toolFixTarget(fix);
  const go =
    target !== "retry"
      ? () => openSettings(target.page, undefined, target.page === "providers" ? target.agent : undefined)
      : at && !at.offline
        ? () => void sendMessage(daemonRun, at.id, `Run \`${command}\` again.`)
        : null;
  return <ErrorState summary={fix.line} action={go && <ErrorAction onClick={go}>{fix.fix}</ErrorAction>} />;
}
