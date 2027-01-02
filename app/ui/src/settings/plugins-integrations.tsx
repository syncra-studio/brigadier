import { cx } from "../components/cx";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { modStyle } from "./plugins-nav";

export type ModActions = {
  install: (id: string) => Promise<ModsPageData>;
  set: (id: string, change: { on: boolean }) => Promise<ModsPageData>;
  remove: (id: string) => Promise<ModsPageData>;
  reveal: (id: string) => Promise<unknown>;
};

export function ModMark({ mod, large = false }: { mod: Pick<ModItem, "id">; large?: boolean }) {
  const style = modStyle(mod.id);
  const Icon = style.icon;
  return (
    <span data-slot="plugin-mark" className={cx("flex shrink-0 items-center justify-center text-chat-title", style.tone, large ? "size-14 rounded-settings" : "size-9 rounded-control")}>
      <Icon aria-hidden className={large ? "size-7" : "size-4.5"} />
    </span>
  );
}
