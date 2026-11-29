// Mockup A, "One list": the outcome in a sentence, then what needs you, the night's decisions folded into one row,
// and what's done, every part one line opening to its proof; a decision opens to "Instead" and Change to this.
import { useState } from "react";

import { Badge } from "../../src/components/badge";
import { Button } from "../../src/components/button";
import { cx } from "../../src/components/cx";
import { SettingsCard } from "../../src/components/settings-card";
import { Check, Shuffle, XCircleFilled } from "../../src/icons";
import { changeWords, Heading, MARK, NIGHT, nextWords, outcome, Row, show, useComposer } from "./fake";

function Card() {
  const { words, put, take } = useComposer();
  const [changed, setChanged] = useState<readonly number[]>([]);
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
        <p className="text-xs text-muted-foreground">{n.facts.join(" · ")}</p>
      </div>

      <Heading count={n.left.length}>Not done</Heading>
      {n.left.map((each, at) => {
        const text = nextWords(each);
        const asked = words.includes(text);
        return (
          <Row key={at} start={at === 0} mark={<XCircleFilled className={cx(MARK, "text-warning")} />} title={each.title}>
            <p>{each.why}</p>
            {each.next && (
              <div className="flex flex-col gap-2 rounded-row bg-fill-subtle p-3">
                <p className="text-xs font-medium text-foreground">Next step</p>
                <p>{each.next}</p>
                <div>
                  {asked ? (
                    <Button size="sm" variant="ghost" onClick={() => take(text)}>
                      <Check /> In the composer · Take out
                    </Button>
                  ) : (
                    <Button size="sm" variant="soft" onClick={() => put(text)}>
                      Ask for it
                    </Button>
                  )}
                </div>
              </div>
            )}
          </Row>
        );
      })}

      <Heading>Decided for you</Heading>
      <Row
        flush
        start
        mark={<Shuffle className={cx(MARK, "text-muted-foreground")} />}
        title={`${n.decided.length} decisions made while you were away`}
        end={changed.length > 0 && <Badge variant="warning">{changed.length} changing</Badge>}
      >
        <div className="mx-4 mt-1 rounded-row border border-divider settings-rows">
          {n.decided.map((each, at) => {
            const on = changed.includes(at);
            const text = changeWords(each);
            const flip = () => {
              setChanged(on ? changed.filter((one) => one !== at) : [...changed, at]);
              on ? take(text) : put(text);
            };
            return (
              <Row key={at} start={at === 1} title={<span className="text-foreground">{each.title}</span>} end={on && <Badge variant="warning">Changing</Badge>}>
                <p>{each.why}</p>
                {each.other && (
                  <div className="flex flex-col gap-2 rounded-row bg-fill-subtle p-3">
                    <p className="text-xs font-medium text-foreground">Instead, it could</p>
                    <p>{each.other}</p>
                    <div>
                      <Button size="sm" variant={on ? "ghost" : "soft"} onClick={flip}>
                        {on ? "Keep as decided" : "Change to this"}
                      </Button>
                    </div>
                  </div>
                )}
              </Row>
            );
          })}
        </div>
      </Row>

      <Heading count={n.done.length}>Done, with proof</Heading>
      {n.done.map((each, at) => (
        <Row key={at} mark={<Check className={cx(MARK, "text-success")} />} title={each.title}>
          <p>{each.proof}</p>
          {each.more && <p>{each.more}</p>}
        </Row>
      ))}
    </SettingsCard>
  );
}

show("A · One list", Card);
