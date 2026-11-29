// Mockup B, "Three counts": the outcome, then Not done, Decided and Done as three counts side by side; one opens its
// list under them, Not done first. A decision opens to its why and a choice: Keep as decided, or Change to the other.
import { type ComponentType, useContext, useState } from "react";

import { Badge } from "../../src/components/badge";
import { Button } from "../../src/components/button";
import { cx } from "../../src/components/cx";
import { Radio, RadioGroup } from "../../src/components/radio";
import { SettingsCard } from "../../src/components/settings-card";
import { Check, type IconProps, Shuffle, XCircleFilled } from "../../src/icons";
import { changeWords, MARK, NIGHT, nextWords, Opened, outcome, Row, show, useComposer } from "./fake";

type Tab = "left" | "decided" | "done";

function Count({ icon: Icon, tone, count, label, on, onPick }: { icon: ComponentType<IconProps>; tone: string; count: number; label: string; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onPick}
      className={cx("flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-row border px-3 py-2.5 text-start focus-visible:focus-ring", on ? "border-divider bg-fill-subtle" : "border-transparent hover:bg-fill-subtle")}
    >
      <span className="flex items-center gap-2">
        <Icon className={cx("size-icon-md shrink-0", tone)} />
        <span className="text-xl font-medium tabular-nums">{count}</span>
      </span>
      <span className="truncate text-xs text-muted-foreground">{label}</span>
    </button>
  );
}

function Card() {
  const { words, put, take } = useComposer();
  const n = NIGHT;
  const opened = useContext(Opened);
  const [tab, setTab] = useState<Tab | null>(opened ? "decided" : null);
  const [changed, setChanged] = useState<readonly number[]>([]);
  const pick = (next: Tab) => setTab(tab === next ? null : next);
  return (
    <SettingsCard split={false} className="mt-5 rounded-overlay">
      <div className="sunrise flex flex-col gap-3 px-4 pt-6 pb-4">
        <div className="flex flex-col gap-1">
          <p className="font-display text-2xl">Good morning</p>
          <p className="text-sm text-timeline-title">{outcome(n.summary)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm">Review changes</Button>
          {n.url && <Button size="sm" variant="outline">Try it</Button>}
        </div>
      </div>
      <div className="grid grid-cols-3 gap-1 px-2">
        <Count icon={XCircleFilled} tone="text-warning" count={n.left.length} label="Not done" on={tab === "left"} onPick={() => pick("left")} />
        <Count icon={Shuffle} tone="text-muted-foreground" count={n.decided.length} label="Decided for you" on={tab === "decided"} onPick={() => pick("decided")} />
        <Count icon={Check} tone="text-success" count={n.done.length} label="Done, with proof" on={tab === "done"} onPick={() => pick("done")} />
      </div>
      <div className={cx("mt-2 settings-rows", tab && "border-t border-divider py-1")}>
        {tab === "left" &&
          n.left.map((each, at) => {
            const text = nextWords(each);
            const asked = words.includes(text);
            return (
              <Row key={at} title={each.title} mark={<XCircleFilled className={cx(MARK, "text-warning")} />}>
                <p>{each.why}</p>
                {each.next && (
                  <>
                    <p>
                      <span className="font-medium text-foreground">Next: </span>
                      {each.next}
                    </p>
                    <div>
                      <Button size="sm" variant={asked ? "ghost" : "soft"} onClick={() => (asked ? take(text) : put(text))}>
                        {asked ? "Take out of the composer" : "Ask for the next step"}
                      </Button>
                    </div>
                  </>
                )}
              </Row>
            );
          })}
        {tab === "decided" &&
          n.decided.map((each, at) => {
            const on = changed.includes(at);
            const text = changeWords(each);
            const choose = (value: unknown) => {
              const change = value === "change";
              if (change === on) return;
              setChanged(change ? [...changed, at] : changed.filter((one) => one !== at));
              change ? put(text) : take(text);
            };
            return (
              <Row key={at} start={at === 0} title={each.title} mark={<Shuffle className={cx(MARK, "text-muted-foreground")} />} end={on && <Badge variant="warning">Changing</Badge>}>
                <p>{each.why}</p>
                {each.other && (
                  <RadioGroup value={on ? "change" : "keep"} onValueChange={choose} className="flex flex-col gap-2 rounded-row bg-fill-subtle p-3">
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <Radio value="keep" className="mt-px" />
                      <span className="text-foreground">Keep as decided</span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2.5">
                      <Radio value="change" className="mt-px" />
                      <span>
                        <span className="text-foreground">Change to: </span>
                        {each.other}
                      </span>
                    </label>
                  </RadioGroup>
                )}
              </Row>
            );
          })}
        {tab === "done" &&
          n.done.map((each, at) => (
            <Row key={at} title={each.title} mark={<Check className={cx(MARK, "text-success")} />}>
              <p>{each.proof}</p>
              {each.more && <p>{each.more}</p>}
            </Row>
          ))}
      </div>
      <p className="px-4 pt-1 pb-4 text-xs text-muted-foreground">{n.facts.join(" · ")}</p>
    </SettingsCard>
  );
}

show("B · Three counts", Card);
