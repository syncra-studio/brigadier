import { ArrowDown, ArrowUp } from "../icons";
import { cx } from "./cx";

export type Figure = { label: string; value: string; delta?: string; /** Which way it went. */ trend?: "up" | "down"; /** Whether that's good. */ tone?: "success" | "destructive" };

/** Figures in a row. The arrow says which way each went; the colour, whether that's good. */
export const Stats = ({ figures }: { figures: readonly Figure[] }) => (
  <dl className="flex w-full min-w-0 flex-wrap gap-x-8 gap-y-3 @max-card-narrow:gap-x-4">
    {figures.map(({ label, value, delta, trend, tone }, index) => {
      const Icon = trend === "up" ? ArrowUp : trend === "down" ? ArrowDown : undefined;
      return (
        <div key={index} className="flex min-w-0 flex-1 basis-24 flex-col">
          <dt className="text-label wrap-anywhere text-muted-foreground">{label}</dt>
          <dd className="text-2xl font-semibold wrap-anywhere text-chat-foreground @max-card-narrow:text-xl">{value}</dd>
          {delta && (
            <dd className={cx("flex items-start gap-1 text-xs wrap-anywhere", tone === "success" ? "text-success" : tone === "destructive" ? "text-destructive" : "text-muted-foreground")}>
              {Icon && <Icon aria-hidden className="mt-0.5 size-icon-xs shrink-0" />}{delta}
            </dd>
          )}
        </div>
      );
    })}
  </dl>
);

export function KeyValueList({ title, items }: { title?: string; items: readonly { label: string; value: string }[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      {title && <h3 className="text-sm font-medium">{title}</h3>}
      <dl className="divide-y divide-divider">
        {items.map((item, index) => (
          <div key={index} className="flex min-w-0 items-baseline justify-between gap-3 py-2 text-sm">
            <dt className="wrap-anywhere text-muted-foreground">{item.label}</dt>
            <dd className="text-end wrap-anywhere">{item.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
