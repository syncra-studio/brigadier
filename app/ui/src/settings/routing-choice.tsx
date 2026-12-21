import { type Routing, ROUTING_ROWS } from "../../../shared/routing";
import { cx } from "../components/cx";
import { Radio, RadioGroup } from "../components/radio";

const CHOICES: { value: Routing["picks"]; title: string; line: string }[] = [
  { value: "brigadier", title: "Brigadier picks", line: "Each job gets the model people vote best at it, from the agents you use." },
  { value: "me", title: "I pick", line: "Set your own order for the jobs you care about. Brigadier does the rest." },
];

/** The page's one choice: who picks the models. */
export function Choice({ value, onChange }: { value: Routing["picks"]; onChange: (value: Routing["picks"]) => void }) {
  return (
    <RadioGroup
      aria-label={ROUTING_ROWS.picks.label}
      data-setting={ROUTING_ROWS.picks.label}
      value={value}
      onValueChange={(next) => onChange(next as Routing["picks"])}
      className="grid grid-cols-2 gap-2.5"
    >
      {CHOICES.map((choice) => (
        <label
          key={choice.value}
          className={cx(
            "flex cursor-pointer items-start gap-3 rounded-settings border p-4 transition-colors",
            choice.value === value ? "border-input bg-fill" : "border-divider hover:bg-fill-faint",
          )}
        >
          <Radio value={choice.value} className="mt-0.5" />
          <span className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium">{choice.title}</span>
            <span className="text-xs text-pretty text-quiet-foreground">{choice.line}</span>
          </span>
        </label>
      ))}
    </RadioGroup>
  );
}
