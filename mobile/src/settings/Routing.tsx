// Settings › Routing, as the desktop's settings/routing*.tsx draws it: each job with the models it tries in order and
// what it runs now, and Brigadier's offers on it (Use it, Not now, Don't offer again); the adversarial review switch
// (Images is one of the jobs); the rules, each removable; your results. Each change sends the whole table, signed. Not here:
// editing a job's name, its order, or adding a job, a model or a rule (the desktop's pickers and drags).
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { type Offer, ROUTING_LINE, ROUTING_ROWS, type Routing as Table, routingArgs, ruleTitle } from "../../../app/shared/routing";
import { asGroups, type ModelGroup } from "../../../app/shared/session/model";
import { effortLabel } from "../../../app/shared/session/composer";
import { X } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { type Power, refusal } from "../powers/powers";
import { color, space } from "../theme";
import { Page, Row, Section, st, Toggle, useChanges } from "./parts";
import { change } from "./state";
import { isMac } from "../pair/pair";
import { macWord } from "../../../app/shared/files";

type Results = { jobs: { job: string | null; models: { agent: string; model: string; kept: number | null; of: number; finished: number; retried: number }[] }[] };

export function Routing() {
  const { run } = forMac();
  const [table, setTable] = useState<Table | null>(null);
  const [groups, setGroups] = useState<ModelGroup[]>([]);
  const [results, setResults] = useState<Results | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { ask, failed, sheet } = useChanges();
  // A refused change answers with the table as it is, and why.
  const took = (reply: Record<string, any>) => Array.isArray(reply.jobs) && setTable(reply as Table);
  useEffect(() => {
    void run(["routing"]).then((reply) => (reply.ok ? took(reply) : setError(refusal(reply))));
    void run(["models", "--all"]).then((reply) => reply.ok && setGroups(asGroups(reply.groups)));
    void run(["routing", "results"]).then((reply) => reply.ok && setResults(reply as Results));
  }, []);
  const named = (agent: string, model: string) => groups.find((group) => group.provider === agent)?.models.find((each) => each.id === model)?.name ?? model;
  // The whole table goes with each change, as the desktop's: read again first, so the rest is the Mac's as it is now.
  const save = (key: string, make: (now: Table) => Power) =>
    void run(["routing"]).then((now) => (took(now), Array.isArray(now.jobs) ? ask(key, make(now as Table), took) : setError(refusal(now))));
  const offer = (each: Offer, how: "use" | "later" | "never", label: string) => ask(each.id, { title: `${label}?`, body: each.facts, shown: each.title, args: ["routing", "offer", each.id, how] }, took);
  if (!table) return <Page title="Routing" line={error ?? `Reading your ${macWord(isMac())}'s routing…`}>{null}</Page>;
  return (
    <Page title="Routing" line={ROUTING_LINE}>
      <Section title={ROUTING_ROWS.jobs.label} aside={ROUTING_ROWS.jobs.description}>
        {table.jobs.map((job) => {
          const offers = table.offers.filter((each) => each.job === job.name);
          return (
            <Row
              key={job.name}
              label={job.name}
              line={[job.for, table.now?.[job.name]?.runs].filter(Boolean).join(" · ")}
              below={
                <>
                  {job.entries.map((entry, at) => (
                    <Text key={`${entry.agent}/${entry.model}/${at}`} style={st.rowLine}>
                      {[`${at + 1}. ${named(entry.agent, entry.model)}`, entry.effort && effortLabel(entry.effort), table.now?.[job.name]?.entries[`${entry.agent}/${entry.model}`]?.text].filter(Boolean).join(" · ")}
                    </Text>
                  ))}
                  {offers.map((each) => (
                    <View key={each.id} style={{ gap: space(1.5) }}>
                      <Text style={st.rowTitle}>{each.title}</Text>
                      <Text style={st.rowLine}>{each.facts}</Text>
                      <View style={{ flexDirection: "row", gap: space(2), flexWrap: "wrap" }}>
                        {each.kind === "alias" ? (
                          <DialogButton title="OK" variant="soft" size="sm" onPress={() => offer(each, "never", "OK")} />
                        ) : (
                          <>
                            <DialogButton title="Use it" variant="soft" size="sm" onPress={() => offer(each, "use", "Use it")} />
                            <DialogButton title="Not now" variant="ghost" size="sm" onPress={() => offer(each, "later", "Not now")} />
                            <DialogButton title="Don't offer again" variant="ghost" size="sm" onPress={() => offer(each, "never", "Don't offer again")} />
                          </>
                        )}
                      </View>
                      <Text style={[st.rowLine, { color: color.destructive }]}>{failed[each.id] ?? ""}</Text>
                    </View>
                  ))}
                </>
              }
            />
          );
        })}
      </Section>
      <Section title={ROUTING_ROWS.review.label} aside={table.notes.review}>
        <Row label={ROUTING_ROWS.review.label} line={ROUTING_ROWS.review.description} error={failed.review}>
          <Toggle label={ROUTING_ROWS.review.label} on={table.review} onChange={(on) => save("review", (now) => change(ROUTING_ROWS.review.label, on ? "On" : "Off", routingArgs(now, { review: on })))} />
        </Row>
      </Section>
      <Section title={ROUTING_ROWS.rules.label} aside={table.notes.rules}>
        {table.rules.length === 0 ? <Row label="No rules yet" line={ROUTING_ROWS.rules.description} /> : null}
        {table.rules.map((rule, at) => {
          const title = ruleTitle(rule, groups, named);
          return (
            <Row key={title} label={title} error={failed[`rule:${at}`]}>
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${title}`} hitSlop={12} onPress={() => save(`rule:${at}`, (now) => ({ title: "Remove this rule?", body: "Models Brigadier starts no longer follow it.", shown: title, args: routingArgs(now, { rules: now.rules.filter((each) => JSON.stringify(each) !== JSON.stringify(rule)) }) }))}>
                <X className="size-icon-md text-muted-foreground" />
              </Pressable>
            </Row>
          );
        })}
      </Section>
      <Section title={ROUTING_ROWS.results.label} aside={ROUTING_ROWS.results.description}>
        {!results ? <Row label="Reading your results…" /> : null}
        {results?.jobs.map((job) => (
          <Row
            key={job.job ?? "named"}
            label={job.job ?? "Started on a named model"}
            below={job.models.map((model) => (
              <Text key={`${model.agent}/${model.model}`} style={st.rowLine}>
                {`${named(model.agent, model.model)} · ${model.kept === null ? `${model.finished} finished, ${model.retried} retried` : `${model.kept} of ${model.of} kept`}`}
              </Text>
            ))}
          />
        ))}
      </Section>
      {sheet}
    </Page>
  );
}
