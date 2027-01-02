import { cx } from "../components/cx";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { modStyle } from "./plugins-nav";

export type ModActions = {
  install: (id: string) => Promise<ModsPageData>;
  set: (id: string, change: { on: boolean }) => Promise<ModsPageData>;
  remove: (id: string) => Promise<ModsPageData>;
  reveal: (id: string) => Promise<unknown>;
};

export function ModMark({ mod }: { mod: Pick<ModItem, "id"> }) {
  const style = modStyle(mod.id);
  const Icon = style.icon;
  return (
    <span data-slot="plugin-mark" className={cx("flex size-14 shrink-0 items-center justify-center rounded-settings text-chat-title", style.tone)}>
      <Icon aria-hidden className="size-7" />
    </span>
  );
}
