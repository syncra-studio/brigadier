export function Stat({ label, value, delta }: { label: string; value: string; delta?: string }) {
  return (
    <dl className="flex min-w-0 flex-1 flex-col gap-1 rounded-settings border border-divider bg-card p-3">
      <dt className="text-xs wrap-anywhere text-muted-foreground">{label}</dt>
      <dd className="text-lg font-medium wrap-anywhere tabular-nums">{value}</dd>
      {delta && <dd className="text-xs wrap-anywhere text-muted-foreground">{delta}</dd>}
    </dl>
  );
}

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
