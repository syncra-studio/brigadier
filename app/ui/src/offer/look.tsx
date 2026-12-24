// A setup or suggestion card's icon and colour: the ones its feature has in Settings and the sidebar, taken from there.
import type { ComponentType } from "react";

import type { Offer } from "../../../shared/offer";
import { cx } from "../components/cx";
import { NavBadge } from "../components/nav";
import { type IconProps, Lightbulb, Moon } from "../icons";
import { PullRequestOpen } from "../icons/source";
import { Sparkle } from "../icons/thread";
import { settingsPage } from "../settings/pages";
import { PluginMark } from "../settings/plugins-marks";
import { modStyle } from "../settings/plugins-nav";
import { PAGE_LOOKS } from "../sidebar/pins-look";

type Look = { icon: ComponentType<IconProps>; tone: string };

const browser = () => settingsPage("browser");
// Each a function, so the pages are read as a card is drawn, not while modules load.
const LOOKS: Record<string, () => Look> = {
  computer: () => modStyle("computer-use"),
  sim: () => modStyle("simulators"),
  dictation: () => modStyle("voice"),
  mockups: () => modStyle("mockups"),
  phone: () => modStyle("connections"),
  browser,
  "browser-links": browser,
  "browser-local": browser,
  "browser-import": browser,
  pin: browser,
  peek: browser,
  extension: () => PAGE_LOOKS.extensions,
  schedule: () => PAGE_LOOKS.scheduled,
  note: () => PAGE_LOOKS.notes,
  folder: () => ({ icon: PullRequestOpen, tone: settingsPage("git").tone }),
  awake: () => ({ icon: Lightbulb, tone: settingsPage("general").tone }),
  overnight: () => ({ icon: Moon, tone: settingsPage("general").tone }),
};

/** The ones Settings draws as a server, by its maker's own mark. */
const SERVERS: Record<string, string> = { github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket", mcp: "", connectors: "" };

/** Its tile, as an extension's row has it in Settings; `small`, a nav row's badge. */
export function OfferMark({ offer, small = false }: { offer: Offer; small?: boolean }) {
  const server = SERVERS[offer.feature];
  const mark = offer.mark ?? (server === undefined ? null : { kind: "server", name: server, detail: "" });
  if (mark) return <PluginMark item={mark} small={small} />;
  // One it doesn't know yet gets the sparkle.
  const { icon: Icon, tone } = LOOKS[offer.feature]?.() ?? { icon: Sparkle, tone: settingsPage("general").tone };
  if (small) return <NavBadge icon={Icon} tone={tone} />;
  return (
    <span aria-hidden className={cx("flex size-9 shrink-0 items-center justify-center rounded-control text-chat-title", tone)}>
      <Icon className="size-4.5" />
    </span>
  );
}
