import { useContext } from "react";

import { SessionOfThread } from "../accounts/limit";
import { agentHref } from "../accounts/providers";
import { ErrorAction, ErrorState } from "../components/thread/error-state";
import { openSettings } from "../settings/shell";
import type { ToolFix } from "../../../shared/words";
import { daemonRun } from "./composer";
import { sendMessage } from "./sent";

/**
 * A failed `brigadier skill run`, `mcp` or `sim` under its row: its plain line and one button [D60]. Accounts opens
 * Settings › Providers, Install the agent's own page there or, for `sim`, Simulators' page in Capabilities, where its
 * emulators install; Retry asks the agent to run the command again.
 */
export function ToolFixLine({ fix, command }: { fix: ToolFix; command: string }) {
  const at = useContext(SessionOfThread);
  const go =
    fix.fix === "Accounts"
      ? () => openSettings("providers")
      : fix.fix === "Install"
        ? /\bbrigadier\s+sim\b/.test(command)
          ? () => openSettings("simulators")
          : () => (fix.agent ? void (window.location.hash = agentHref(fix.agent)) : openSettings("providers"))
        : at && !at.offline
          ? () => void sendMessage(daemonRun, at.id, `Run \`${command}\` again.`)
          : null;
  return <ErrorState summary={fix.line} action={go && <ErrorAction onClick={go}>{fix.fix}</ErrorAction>} />;
}
