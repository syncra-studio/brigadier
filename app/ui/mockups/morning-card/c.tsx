// Mockup C, "One at a time": what needs you, with the night's decisions as one row to look over one by one (Keep or
// Change to this, a dot each for where you are), and what's done folded into one row at the foot.
import { useContext, useState } from "react";

import { Badge } from "../../src/components/badge";
import { Button } from "../../src/components/button";
import { cx } from "../../src/components/cx";
import { SettingsCard } from "../../src/components/settings-card";
import { ArrowLeft, ArrowRight, Check, Shuffle, XCircleFilled } from "../../src/icons";
import { changeWords, Heading, MARK, NIGHT, nextWords, Opened, outcome, Row, show, useComposer } from "./fake";

function Decisions() {
  const { put, take } = useComposer();
  const all = NIGHT.decided;
  const [at, setAt] = useState(0);
  const [seen, setSeen] = useState<ReadonlySet<number>>(new Set([0]));
  const [changed, setChanged] = useState<ReadonlySet<number>>(new Set());
  const go = (next: number) => {
    const to = Math.max(0, Math.min(all.length - 1, next));
    setAt(to);
    setSeen(new Set(seen).add(to));
  };
  const each = all[at]!;
  const on = changed.has(at);
  const flip = () => {
    const next = new Set(changed);
    on ? next.delete(at) : next.add(at);
    setChanged(next);
    on ? take(changeWords(each)) : put(changeWords(each));
  };
  return (
    <div className="mx-4 mt-1 flex flex-col gap-3 rounded-row bg-fill-subtle p-3">
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">
          Decision {at + 1} of {all.length}
        </span>
        <span className="flex-1" />
        <Button size="icon-sm" variant="ghost" aria-label="Previous decision" disabled={at === 0} onClick={() => go(at - 1)}>
          <ArrowLeft />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Next decision" disabled={at === all.length - 1} onClick={() => go(at + 1)}>
          <ArrowRight />
        </Button>
      </div>
      <div className="flex flex-wrap gap-1">
        {all.map((_, one) => (
          <button
            key={one}
            type="button"
            aria-label={`Decision ${one + 1}`}
            onClick={() => go(one)}
            className={cx("size-2 cursor-pointer rounded-capsule", one === at ? "bg-foreground" : changed.has(one) ? "bg-warning" : seen.has(one) ? "bg-muted-foreground" : "bg-border")}
          />
        ))}
      </div>
      <p className="font-medium wrap-break-word text-foreground">
        {each.title} {on && <Badge variant="warning">Changing</Badge>}
      </p>
      <p>{each.why}</p>
      {each.other && (
        <p>
          <span className="font-medium text-foreground">Instead: </span>
          {each.other}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {on ? (
          <Button size="sm" variant="soft" onClick={flip}>
            Keep as decided
          </Button>
        ) : (
          <>
            <Button size="sm" variant="soft" disabled={at === all.length - 1} onClick={() => go(at + 1)}>
              Keep, next
            </Button>
            {each.other && (
              <Button size="sm" variant="soft" onClick={flip}>
                Change to this
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Card() {
  const { words, put, take } = useComposer();
  const opened = useContext(Opened);
  const n = NIGHT;
  return (
    <SettingsCard split={false} className="mt-5 rounded-overlay pb-2">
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

      <Heading count={n.left.length + 1}>Needs you</Heading>
      {n.left.map((each, at) => {
        const text = nextWords(each);
        const asked = words.includes(text);
        return (
          <Row key={at} title={each.title} mark={<XCircleFilled className={cx(MARK, "text-warning")} />}>
            <p>{each.why}</p>
            {each.next && (
              <p>
                <span className="font-medium text-foreground">Next: </span>
                {each.next}
              </p>
            )}
            {each.next && (
              <div>
                <Button size="sm" variant={asked ? "ghost" : "soft"} onClick={() => (asked ? take(text) : put(text))}>
                  {asked ? "Take out of the composer" : "Ask for the next step"}
                </Button>
              </div>
            )}
          </Row>
        );
      })}
      <Row flush start={opened} mark={<Shuffle className={cx(MARK, "text-muted-foreground")} />} title={`Look over ${n.decided.length} decisions made for you`}>
        <Decisions />
      </Row>

      <Heading>Doesn't need you</Heading>
      <Row flush mark={<Check className={cx(MARK, "text-success")} />} title={`${n.done.length} done, with proof`}>
        <div className="mx-4 mt-1 rounded-row border border-divider settings-rows">
          {n.done.map((each, at) => (
            <Row key={at} title={<span className="text-foreground">{each.title}</span>}>
              <p>{each.proof}</p>
              {each.more && <p>{each.more}</p>}
            </Row>
          ))}
        </div>
      </Row>
      <p className="px-4 pt-2 pb-2 text-xs text-muted-foreground">{n.facts.join(" · ")}</p>
    </SettingsCard>
  );
}

show("C · One at a time", Card);
