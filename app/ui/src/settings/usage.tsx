import { AT_LIMIT } from "../../../shared/accounts";
import { UsagePane } from "../sidebar/library-panes";

/** The Usage page's rows, for Settings search. */
export const USAGE_ROWS = {
  atLimit: AT_LIMIT,
  limits: { label: "Usage limits", description: "Usage meters and reset times across your signed-in agents" },
} as const;

/** Settings › Usage (`#settings/usage`): reuses UsagePane. */
export function UsagePage() {
  return <UsagePane />;
}
