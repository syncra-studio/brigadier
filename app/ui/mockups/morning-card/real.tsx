// The real card (sessions/overnight-row.tsx) on last night's report, outside Electron, in the fixture's two widths;
// under them, the last words it handed the composer, which isn't here.
import "../../src/sessions/overnight.css";
import { SessionOfThread } from "../../src/accounts/limit";
import { usePutBackAsked } from "../../src/session/side";
import { OvernightRow } from "../../src/sessions/overnight-row";
import type { Item } from "../../src/thread/item";
import { NIGHT, show } from "./fake";

const item = { kind: "overnight", moment: "report", id: "night", ...NIGHT } as unknown as Extract<Item, { kind: "overnight" }>;

function Handed() {
  const asked = usePutBackAsked();
  if (!asked) return null;
  return (
    <p className="mt-6 rounded-composer border border-divider bg-card px-4 py-3 text-sm whitespace-pre-wrap">
      {asked.swap ? `Taken out of the composer:\n${asked.swap.was}` : `Put in the composer:\n${asked.text}`}
    </p>
  );
}

show(
  "Real",
  () => (
    <SessionOfThread.Provider value={{ id: "night", offline: false }}>
      <OvernightRow item={item} />
      <Handed />
    </SessionOfThread.Provider>
  ),
  { bare: true },
);
