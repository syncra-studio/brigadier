import type { ComponentType } from "react";

import { type Brand, BRAND_MARKS, brandOf } from "../../../shared/brands";
import type { Group } from "../../../shared/plugins";
import { COMMAND_TONES } from "../components/composer/kind-icons";
import { cx } from "../components/cx";
import { BarChart, Branch, Bug, Chats, CheckCircle, FileDocument, FileImage, FilePresentation, FileSpreadsheet, Folders, Globe, type IconProps, ListBullets, Mcp, Pencil, Play, Plug, QuestionMarkCircle, Search, Sparkle, Star, Storage, Tasks, Terminal, ToolsSkills } from "../icons";
import { Volume } from "../icons/browser";
import { hueOf } from "../sidebar/words";
import type { Thing } from "./plugins-things";

/*
 * The Add-ons page's marks, the old app's: a well-known server maker's mark (Simple Icons, CC0, in the current colour),
 * else its kind's glyph in the composer's colour [D666], each on a neutral tile; and an agent's small tile.
 */

/** An item's mark: its logo, its maker's mark for a well-known server, else its kind's glyph as the composer draws it [D666]; `large` beside its page's title. */
// The catalog's full-colour logos, each from its service's own site [D576], by catalog id.
const LOGOS: Record<string, string> = Object.fromEntries(
  Object.entries(import.meta.glob<string>("./logos/*.png", { eager: true, import: "default" })).map(([path, url]) => [path.slice(8, -4), url]),
);

export function PluginMark({ item, large = false, small = false, exact = false }: { item: { kind: string; name: string; detail: string; logo?: string | null; icon?: string | null }; large?: boolean; /** As a nav row's badge. */ small?: boolean; exact?: boolean }) {
  const brand = brandOf(item, exact);
  const size = large ? "size-11 rounded-nav" : small ? "size-5 rounded-sm" : "size-9 rounded-control";
  const logo = (item.logo && LOGOS[item.logo]) || item.icon;
  if (logo) return <img data-slot="plugin-mark" src={logo} alt="" className={cx("shrink-0 border border-divider bg-intro-white object-contain", small ? "p-0.5" : "p-1", size)} />;
  const glyph = large ? "size-5.5" : small ? "size-3.5" : "size-4.5";
  const Kind = item.kind === "skill" ? ToolsSkills : Mcp;
  return (
    <span data-slot="plugin-mark" className={cx("flex shrink-0 items-center justify-center bg-fill-subtle", size)}>
      {brand ? (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={cx("text-strip-foreground", glyph)}>
          <path d={BRAND_MARKS[brand].path} />
        </svg>
      ) : (
        <Kind aria-hidden className={cx(COMMAND_TONES[item.kind === "skill" ? "skill" : "mcp"], glyph)} />
      )}
    </span>
  );
}

/** A maker's mark alone, in the current colour: GitHub's, GitLab's and Bitbucket's on onboarding's Git step [D616]. */
export function BrandMark({ brand, className }: { brand: Brand; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden className={className}>
      <path d={BRAND_MARKS[brand].path} />
    </svg>
  );
}

/** An agent's tile: its adapter's mark (`marks`, by its label), else its name's first letter; read-only. */
export function AgentTile({ agent, mark, large = false }: { agent: string; mark: string | null | undefined; large?: boolean }) {
  return (
    <span
      role="img"
      aria-label={agent}
      title={agent}
      className={cx("flex shrink-0 items-center justify-center bg-fill text-strip-foreground", large ? "size-8.5 rounded-nav text-sm font-medium" : "size-5 rounded-control text-2xs font-medium")}
    >
      {mark ? (
        // Its mark, from its adapter (trusted, built in).
        <span className={cx("grid place-items-center svg:size-full", large ? "size-4.25" : "size-3")} dangerouslySetInnerHTML={{ __html: mark }} />
      ) : (
        agent.charAt(0).toUpperCase()
      )}
    </span>
  );
}

// A tile's ground, and the same as ink, each whole for the stylesheet to find.
type Tone = readonly [ground: string, ink: string];
const BLUE: Tone = ["bg-group-blue", "text-group-blue"];
const TEAL: Tone = ["bg-group-teal", "text-group-teal"];
const GREEN: Tone = ["bg-group-green", "text-group-green"];
const ORANGE: Tone = ["bg-group-orange", "text-group-orange"];
const RED: Tone = ["bg-group-red", "text-group-red"];
const PINK: Tone = ["bg-group-pink", "text-group-pink"];
const PURPLE: Tone = ["bg-group-purple", "text-group-purple"];
const INDIGO: Tone = ["bg-group-indigo", "text-group-indigo"];
const BROWN: Tone = ["bg-group-brown", "text-group-brown"];
const MINT: Tone = ["bg-group-mint", "text-group-mint"];
const CYAN: Tone = ["bg-group-cyan", "text-group-cyan"];
const SHARED = [BLUE, TEAL, GREEN, ORANGE, RED, PINK, PURPLE, INDIGO, BROWN, MINT, CYAN];
// What its name says it's about, in the colour people know for it; else its group's picture, in a colour of its own.
const ABOUT: [RegExp, ComponentType<IconProps>, Tone][] = [
  [/\bpdf/i, FileImage, RED],
  [/\b(present|slides?|powerpoint)/i, FilePresentation, ORANGE],
  [/\b(sheets?|spreadsheets?|excel)/i, FileSpreadsheet, GREEN],
  [/\b(docs?|documents?|word)\b/i, FileDocument, BLUE],
  [/\b(templates?)/i, Folders, TEAL],
  [/\b(visuali[sz]e|charts?)/i, BarChart, INDIGO],
  [/\b(publish|announce)/i, Volume, BLUE],
  [/\b(videos?|films?|social)/i, Play, RED],
  [/\b(grill|ask|interview)/i, QuestionMarkCircle, ORANGE],
  [/\b(audit|research|search)/i, Search, INDIGO],
  [/\breview/i, CheckCircle, PURPLE],
  [/\b(pr|triage|git|release)\b/i, Branch, MINT],
  [/\bspec/i, Tasks, MINT],
];
const GROUPS: Record<Group, ComponentType<IconProps>> = { build: Terminal, docs: FileDocument, message: Chats, check: Bug, design: Pencil, plan: ListBullets, issues: Tasks, watch: Search, host: Globe, notes: FileDocument, customers: Chats, other: Star };
// Logos that are a mark alone stand on white; the rest fill their square.
const BARE = ["slack", "cloudflare", "airtable", "notion", "posthog"];

/** An add-on's own picture on the wall, or `large` on its page: its logo or icon, else a glyph; a skill round, a server on a quiet ground. */
export function AddonMark({ thing, off = false, lifted = false, large = false }: { thing: Thing; off?: boolean; /** Its glyph up, for the button over it. */ lifted?: boolean; large?: boolean }) {
  const shape = cx("shrink-0", large ? "size-20" : "size-13", thing.kind === "skill" && !large ? "rounded-capsule" : large ? "rounded-overlay" : "rounded-image");
  const own = thing.catalog ? LOGOS[thing.catalog] : undefined;
  const logo = own ?? thing.icon;
  if (logo) return <img src={logo} alt="" className={cx("object-contain", shape, (!own || BARE.includes(thing.catalog!)) && cx("bg-intro-white", large ? "p-3" : "p-2.5"), off && "opacity-40 grayscale")} />;
  const detail = thing.parts.find((part) => part.kind === "server")?.detail;
  const brand = detail ? brandOf({ kind: "server", name: thing.name, detail }, true) : null;
  const [, Icon, [ground, ink]] = ABOUT.find(([words]) => words.test(thing.name)) ?? ([null, thing.group === "other" || (thing.group === "build" && thing.kind === "plugin") ? { plugin: Sparkle, skill: ToolsSkills, server: detail && !/^[a-z]+:/.test(detail) ? Storage : Plug }[thing.kind] : GROUPS[thing.group], SHARED[hueOf(thing.name, SHARED.length)]!] as const);
  const glyph = cx(large ? "size-10" : "size-6.5", lifted && "-translate-y-2");
  return (
    <span aria-hidden className={cx("grid place-items-center", shape, off ? "bg-fill-subtle text-faint-foreground" : thing.kind === "server" ? cx("bg-surface-under", ink) : cx("text-chat-title", ground))}>
      {brand ? <BrandMark brand={brand} className={glyph} /> : <Icon className={glyph} />}
    </span>
  );
}
