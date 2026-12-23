import { startTransition, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { PixelRatio, StyleSheet, Text, View } from "react-native";

import type { A2uiAction } from "../../../../app/shared/a2ui";
import { A2UI_WORDS } from "../../../../app/shared/words";
import { attachmentId, binding, calloutTone, eventOf, httpsHref, ids, options, records, scalar, string, type Fields, type WidgetNode } from "../../../../app/shared/a2ui/surface";
import { compact } from "../../../../app/shared/a2ui/record";
import { dateTime } from "../../../../app/shared/a2ui/date-time";
import { sliderValues } from "../../../../app/shared/a2ui/slider";
import { fieldKey, FormFields, useWidgetForm } from "../../../../app/shared/a2ui/form";
import { table } from "../../../../app/shared/a2ui/table";
import { percent, skeletonRows, sparkData } from "../../../../app/shared/a2ui/chart";
import type { WidgetAnswer } from "../../../../app/shared/a2ui/use-answer";
import { useSurface, type WidgetView } from "../../../../app/shared/a2ui/use-surface";
import { MarkdownLink } from "../Markdown";
import { NoticeRow } from "../rows/notices";
import { Chart } from "../../Chart";
import { Skeleton } from "../../Loader";
import { DialogButton } from "../../Button";
import { Badge, Card, Choice, EmptyState, Grid, Heading, Input, Kbd, KeyValueList, Progress, Segmented, Select, Slider, Stat, Switch, Table, Timeline } from "../../kit";
import { color, container, radius, space, spacing, text } from "../../theme";
import { ThreadImage } from "../Image";
import { ErrorLine, Opening, Words } from "../rows/parts";
import { DateTime } from "./DateTime";
import { AnswerRecord } from "./record";

export function A2uiSurface({ surfaceId, messages, draftKey, session, fallback, answer, onAction, onSkip, onRetry, onEdit }: {
  surfaceId: string;
  messages: readonly unknown[];
  draftKey: string;
  session?: string;
  fallback?: string;
  answer?: WidgetAnswer;
  onAction?: (action: A2uiAction) => void;
  onSkip?: () => void;
  onRetry?: () => void;
  onEdit?: () => void;
}) {
  const view = useSurface({ surfaceId, messages, draftKey, onAction, onSkip, record: answer?.id });
  if (!view) return <Text accessibilityLiveRegion="polite" style={styles.quiet}>{fallback || A2UI_WORDS.waiting}</Text>;
  const render = (id: string) => <Widget id={id} scope={draftKey} view={view} session={session} />;
  if (answer) return <AnswerRecord view={view} answer={answer} render={render} onRetry={onRetry} onEdit={onEdit} />;
  return <View style={compact(view) && styles.narrow}>{render("root")}</View>;
}

/** An input as a Settings row is: its label, then a small control at the end, under the label where both don't fit. */
function Field({ label, error, above, children }: { label: string; error?: string; above?: boolean; children: ReactNode }) {
  return (
    <View style={[styles.field, styles.narrow]}>
      {above ? <>{label ? <Text style={styles.body}>{label}</Text> : null}{children}</> : (
        <View style={styles.pair}>
          <Text style={[styles.body, styles.label]}>{label}</Text>
          <View style={styles.control}>{children}</View>
        </View>
      )}
      <ErrorLine xs error={error} />
    </View>
  );
}

/** As wide as its equal segments need for the longest label, so it sits beside its label when it fits. */
const segmentsWidth = (labels: string[]) =>
  labels.length * (Math.max(0, ...labels.map(each => each.length)) * 8.5 * PixelRatio.getFontScale() + space(5) + 2) + 4;

function Tabs({ tabs, label, render }: { tabs: Fields[]; label: string; render: (id: unknown) => ReactNode }) {
  const [selected, setSelected] = useState("0");
  const active = tabs[Number(selected)] ?? tabs[0];
  return active ? (
    <View style={styles.stack}>
      {label ? <Text style={styles.body}>{label}</Text> : null}
      <Segmented label={label || "Tabs"} value={tabs[Number(selected)] ? selected : "0"} options={tabs.map((tab, index) => ({ value: String(index), label: string(tab.title) }))} onChange={setSelected} />
      {render(active.child)}
    </View>
  ) : null;
}

function WidgetForm({ node, view, children }: { node: WidgetNode; view: WidgetView; children: ReactNode }) {
  const { scope, disabled, invalid } = useWidgetForm(node, view);
  return (
    <FormFields value={scope}>
      <View style={styles.stack}>
        {children}
        <ErrorLine error={invalid ? A2UI_WORDS.required : null} />
        <View style={[styles.row, { gap: space(1) }]}>
          <DialogButton title={string(view.value(node.submitLabel)) || A2UI_WORDS.submit} disabled={disabled} onPress={scope.submit} />
          <DialogButton title={A2UI_WORDS.skip} variant="ghost" disabled={view.disabled || !view.skip} onPress={view.skip} />
        </View>
      </View>
    </FormFields>
  );
}

/**
 * A widget's text field keeps its own text while it is typed in: handed the widget's value on every key, the native field
 * could get back an older one as the widget redraws (a dropped key, a jumping caret). The widget's data follows as a
 * transition; a blur or Return hands it over at once, before a submit reads it. Not typed in, a new value (a reset, the
 * agent's update) starts the field over. Typed in is known at once, from its focus or a key, not from a redraw: one
 * coming between the first key and the focus's own would start the field over under the next key. `digits`: it takes
 * nothing else, so it's handed back what it kept, without what a paste brought in.
 */
function WidgetText({ value, digits, onChange, onSubmitEditing, ...props }: ComponentProps<typeof Input> & { value: string; digits?: boolean }) {
  const typed = useRef(value);
  const typing = useRef(false);
  const [field, setField] = useState({ value, key: 0 });
  if (!typing.current && value !== typed.current) {
    typed.current = value;
    setField({ value, key: field.key + 1 });
  }
  const submit = useRef(onSubmitEditing);
  useLayoutEffect(() => { submit.current = onSubmitEditing; });
  return (
    <Input key={field.key} {...props} {...(digits ? { value: field.value } : { defaultValue: field.value })}
      onChange={text => {
        const next = digits ? text.replace(/\D/g, "") : text;
        typing.current = true;
        typed.current = next;
        if (digits) setField({ value: next, key: field.key });
        startTransition(() => onChange(next));
      }}
      onFocus={event => { typing.current = true; props.onFocus?.(event); }}
      onBlur={event => { typing.current = false; if (typed.current !== value) onChange(typed.current); props.onBlur?.(event); }}
      onSubmitEditing={onSubmitEditing && (event => { onChange(typed.current); requestAnimationFrame(() => submit.current?.(event)); })} />
  );
}

function Widget({ id, scope, view, session }: { id: string; scope: string; view: WidgetView; session?: string }) {
  const form = useContext(FormFields);
  const node = view.nodes.get(id);
  // Longer than a row's field shows: it gets the whole width. As it came, so typing doesn't move it.
  const [long] = useState(() => [node?.value, node?.placeholder].some(each => string(view.value(each)).length > 16));
  if (!node) return null;
  const value = (name: string) => view.value(node[name]);
  const words = (name: string) => string(value(name));
  const render = (child: unknown) => typeof child === "string" ? <Widget key={child} id={child} scope={scope} view={view} session={session} /> : null;
  const children = () => ids(value("children")).map(render);
  const label = words("label");
  const disabled = view.disabled || value("disabled") === true;
  const locked = disabled || !binding(node.value)?.length;
  const change = (next: unknown) => view.change(node.value, next);
  const key = fieldKey(node.value);
  const required = key === undefined ? undefined : form?.errors.get(key);

  switch (node.component) {
    case "Form": return <WidgetForm node={node} view={view}>{children()}</WidgetForm>;
    case "Alert":
    case "Callout": {
      const alert = node.component === "Alert";
      const action = words("actionLabel");
      return (
        <View style={styles.field}>
          <NoticeRow text={[words("title"), words(alert ? "message" : "text")].filter(Boolean).join(" · ")}
            level={calloutTone(value("tone"))} announce={alert} />
          {!alert && !view.record && action && string(eventOf(node).name) ? (
            <View style={styles.button}>
              <DialogButton title={action} variant="secondary" disabled={disabled} onPress={() => view.submit(node)} />
            </View>
          ) : null}
        </View>
      );
    }
    case "Slider": {
      const range = sliderValues(value("value"), value("min"), value("max"), value("step"));
      return range ? <Slider label={label} unit={words("unit")} range={range} disabled={locked} onChange={change} /> : null;
    }
    case "Image": {
      const attachment = attachmentId(value("attachmentId"));
      const description = words("description");
      return attachment && session ? (
        <ThreadImage key={JSON.stringify([session, attachment])} owner={session} attachment={attachment} label={description || "Attachment"}
          sentRaster whole fit style={styles.image} />
      ) : <Text style={styles.quiet}>{A2UI_WORDS.unavailableImage(description)}</Text>;
    }
    case "Column": return <View style={styles.stack}>{children()}</View>;
    case "Row": return <View style={styles.row}>{children()}</View>;
    case "Grid": return <Grid>{children()}</Grid>;
    case "Card": return <Card><View style={styles.card}>{words("title") ? <Heading title={words("title")} /> : null}{children()}</View></Card>;
    case "Section": return <View style={styles.stack}><Heading title={words("title")} />{children()}</View>;
    case "Title": return <Heading title={words("text")} />;
    case "Text": {
      const variant = words("variant");
      if (variant === "h1" || variant === "h2" || variant === "h3") return <Heading title={words("text")} />;
      return <Text selectable style={variant === "caption" ? styles.quiet : styles.body}>{words("text")}</Text>;
    }
    case "Divider": return <View style={styles.divider} />;
    case "Button": return (
      <View style={styles.button}>
        <DialogButton title={label} variant={words("variant") === "secondary" ? "secondary" : "default"}
          disabled={disabled || !string(eventOf(node).name)} onPress={() => view.submit(node)} />
      </View>
    );
    case "CheckBox": return <Choice label={label} checked={value("value") === true} disabled={locked} onPress={() => change(value("value") !== true)} />;
    case "Switch": return <Field label={label}><Switch label={label} on={value("value") === true} disabled={locked} onChange={change} /></Field>;
    case "TextField":
    case "TextArea": {
      const multiline = node.component === "TextArea";
      const number = !multiline && words("variant") === "number";
      const above = multiline || (long && !number);
      return (
        <Field above={above} label={label} error={required}>
          <WidgetText label={label} accessibilityHint={required || (key !== undefined && form?.required.has(key) ? "Required" : undefined)} invalid={required !== undefined}
            value={words("value")} placeholder={words("placeholder")} editable={!locked} multiline={multiline} onChange={change}
            {...(number && { digits: true, keyboardType: "number-pad", clearButtonMode: "never" })}
            style={above ? undefined : { width: number ? space(24) : space(44) }}
            returnKeyType={form && !multiline ? "done" : undefined} onSubmitEditing={!multiline ? form?.submit : undefined} />
        </Field>
      );
    }
    case "DateTimeInput": {
      const field = dateTime(node, view.value);
      return <Field label={label} error={field.error ?? required}><DateTime label={label} field={field} disabled={locked} onChange={change} /></Field>;
    }
    case "RadioGroup": return (
      <View accessibilityRole="radiogroup" accessibilityLabel={label}>
        {label ? <Text style={styles.body}>{label}</Text> : null}
        {options(value("options")).map(option => <Choice key={option.value} label={option.label} radio checked={option.value === words("value")} disabled={locked} onPress={() => change(option.value)} />)}
      </View>
    );
    case "Select": return (
      <Field label={label} error={required}>
        <Select label={label} value={words("value")} options={options(value("options"))} disabled={locked} onChange={change} placeholder={A2UI_WORDS.choose} />
      </Field>
    );
    case "SegmentedControl": {
      const choices = options(value("options"));
      return (
        <Field label={label} error={required}>
          <View style={{ width: segmentsWidth(choices.map(each => each.label)), maxWidth: "100%" }}>
            <Segmented label={label} value={words("value")} options={choices} disabled={locked} onChange={change} />
          </View>
        </Field>
      );
    }
    case "Tabs": return <Tabs label={label} tabs={records(value("tabs"))} render={render} />;
    case "Accordion": return (
      <View style={styles.stack}>
        {records(value("items")).map((item, index) => (
          <Opening key={index} keep={`${scope}:${id}:${index}`} label={string(item.title)} detail={
            <View style={styles.stack}>
              {typeof item.text === "string" ? <Text selectable style={styles.quiet}>{item.text}</Text> : null}
              {render(item.child)}
            </View>
          }>
            <Words verb={string(item.title)} />
          </Opening>
        ))}
      </View>
    );
    case "Link": {
      const href = httpsHref(value("href"));
      const label = words("text");
      return href ? <MarkdownLink url={href}>{label || href}</MarkdownLink> : <Text style={styles.body}>{label}</Text>;
    }
    case "Table": return <Table title={words("title")} searchable={value("searchable") === true} {...table(value("columns"), value("rows"))} />;
    case "Badge": {
      const tone = words("tone");
      return <Badge label={words("text")} tone={tone === "success" || tone === "warning" || tone === "destructive" ? tone : undefined} />;
    }
    case "Kbd": return <Kbd label={words("text")} />;
    case "Progress": return <Progress label={label || "Progress"} value={percent(value("value"))} />;
    case "Timeline": return <Timeline events={records(value("items")).map(event => ({
      title: string(event.title), time: string(event.time), detail: string(event.description), current: event.status === "current",
    }))} />;
    case "Skeleton": return <Skeleton rows={skeletonRows(value("rows"))} words={label || "Loading"} />;
    case "EmptyState": return <EmptyState title={words("title")} detail={words("description")} />;
    case "Stat": return <Stat label={label} value={scalar(value("value"))} delta={words("delta")} />;
    case "KeyValueList": return <KeyValueList title={words("title")} items={records(value("items")).map(item => ({ label: string(item.label), value: scalar(item.value) }))} />;
    case "LineChart":
    case "BarChart": return <Chart title={words("title")} subtitle={words("subtitle")} data={value("data")} kind={node.component === "LineChart" ? "line" : "bar"} />;
    case "Sparkline": return <Chart title={label} subtitle={scalar(value("value"))} data={sparkData(value("values"))} kind="sparkline" />;
    default: return null;
  }
}

const styles = StyleSheet.create({
  stack: { gap: space(3) },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(3) },
  card: { padding: space(4), gap: space(3) },
  field: { gap: space(1) },
  narrow: { width: "100%", maxWidth: container.cardNarrow },
  pair: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space(4), rowGap: space(1), minHeight: spacing.controlMd },
  label: { flexGrow: 1, flexBasis: space(24) },
  control: { maxWidth: "100%" },
  body: { ...text.sm, color: color.foreground, flexShrink: 1 },
  quiet: { ...text.xs, color: color.mutedForeground },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  image: { width: "100%", aspectRatio: 16 / 9, borderRadius: radius.image },
  button: { alignSelf: "flex-start" },
});
