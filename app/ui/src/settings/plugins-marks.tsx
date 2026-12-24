import { type Brand, BRAND_MARKS, brandOf } from "../../../shared/brands";
import { COMMAND_TONES } from "../components/composer/kind-icons";
import { cx } from "../components/cx";
import { Mcp, ToolsSkills } from "../icons";

/*
 * The Plugins page's marks, the old app's: a well-known server maker's mark (Simple Icons, CC0, in the current colour),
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
  if (logo) return <img data-slot="plugin-mark" src={logo} alt="" className={cx("shrink-0 border border-divider bg-white object-contain", small ? "p-0.5" : "p-1", size)} />;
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
