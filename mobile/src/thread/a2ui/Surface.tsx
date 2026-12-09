import { startTransition, useContext, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import type { A2uiAction } from "../../../../app/shared/a2ui";
import { A2UI_WORDS } from "../../../../app/shared/words";
import { attachmentId, binding, calloutTone, eventOf, httpsHref, ids, options, records, scalar, string, type Fields, type WidgetNode } from "../../../../app/shared/a2ui/surface";
import { sliderValues } from "../../../../app/shared/a2ui/slider";
import { fieldKey, FormFields, useWidgetForm } from "../../../../app/shared/a2ui/form";
import { table } from "../../../../app/shared/a2ui/table";
import { percent, skeletonRows, sparkData } from "../../../../app/shared/a2ui/chart";
import { useSurface, type WidgetView } from "../../../../app/shared/a2ui/use-surface";
import { MarkdownLink } from "../Markdown";
import { NoticeRow } from "../rows/notices";
import { Chart } from "../../Chart";
import { Skeleton } from "../../Loader";
import { DialogButton } from "../../Button";
import { Badge, Card, Choice, EmptyState, Grid, Heading, Input, Kbd, KeyValueList, Progress, Segmented, Select, Slider, Stat, Switch, Table, Timeline } from "../../kit";
import { color, radius, space, text } from "../../theme";
import { ThreadImage } from "../Image";
import { ErrorLine, Opening, Words } from "../rows/parts";

export function A2uiSurface({ surfaceId, messages, draftKey, session, fallback, pending, onAction }: {
  surfaceId: string;
  messages: readonly unknown[];
  draftKey: string;
  session?: string;
  fallback?: string;
  pending: boolean;
  onAction?: (action: A2uiAction) => void;
}) {
  const view = useSurface({ surfaceId, messages, draftKey, pending, onAction });
  return view ? <Widget id="root" scope={draftKey} view={view} session={session} /> : (
    <Text accessibilityLiveRegion="polite" style={styles.quiet}>{fallback || A2UI_WORDS.waiting}</Text>
  );
}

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
        <View style={styles.button}>
          <DialogButton title={string(view.value(node.submitLabel)) || "Submit"} disabled={disabled} onPress={scope.submit} />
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
 * coming between the first key and the focus's own would start the field over under the next key.
 */
function WidgetText({ value, onChange, onSubmitEditing, ...props }: ComponentProps<typeof Input> & { value: string }) {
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
    <Input key={field.key} {...props} defaultValue={field.value}
      onChange={next => { typing.current = true; typed.current = next; startTransition(() => onChange(next)); }}
      onFocus={event => { typing.current = true; props.onFocus?.(event); }}
      onBlur={event => { typing.current = false; onChange(typed.current); props.onBlur?.(event); }}
      onSubmitEditing={onSubmitEditing && (event => { onChange(typed.current); requestAnimationFrame(() => submit.current?.(event)); })} />
  );
}

function Widget({ id, scope, view, session }: { id: string; scope: string; view: WidgetView; session?: string }) {
  const form = useContext(FormFields);
  const node = view.nodes.get(id);
  if (!node) return null;
  const value = (name: string) => view.value(node[name]);
  const words = (name: string) => string(value(name));
  const render = (child: unknown) => typeof child === "string" ? <Widget key={child} id={child} scope={scope} view={view} session={session} /> : null;
  const children = () => ids(value("children")).map(render);
  const label = words("label");
  const disabled = view.disabled || value("disabled") === true;
  const locked = disabled || !binding(node.value)?.length;
  const change = (next: unknown) => view.change(node.value, next);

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
          {!alert && action && string(eventOf(node).name) ? (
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
    case "Switch": return <View style={styles.row}><Switch label={label} on={value("value") === true} disabled={locked} onChange={change} /><Text style={styles.body}>{label}</Text></View>;
    case "TextField":
    case "TextArea": {
      const key = fieldKey(node.value);
      const required = key !== undefined && form?.required.has(key);
      const error = key === undefined ? undefined : form?.errors.get(key);
      const multiline = node.component === "TextArea";
      return (
        <View style={styles.field}>
          <Text style={styles.body}>{label}</Text>
          <WidgetText label={label} accessibilityHint={error || (required ? "Required" : undefined)} error={error}
            value={words("value")} placeholder={words("placeholder")} editable={!locked} multiline={multiline} onChange={change}
            returnKeyType={form && !multiline ? "done" : undefined} onSubmitEditing={!multiline ? form?.submit : undefined} />
        </View>
      );
    }
    case "RadioGroup": return (
      <View accessibilityRole="radiogroup" accessibilityLabel={label}>
        {label ? <Text style={styles.body}>{label}</Text> : null}
        {options(value("options")).map(option => <Choice key={option.value} label={option.label} radio checked={option.value === words("value")} disabled={locked} onPress={() => change(option.value)} />)}
      </View>
    );
    case "Select": return <View style={styles.field}><Text style={styles.body}>{label}</Text><Select label={label} value={words("value")} options={options(value("options"))} disabled={locked} onChange={change} /></View>;
    case "SegmentedControl": return (
      <View style={styles.field}>
        {label ? <Text style={styles.body}>{label}</Text> : null}
        <Segmented label={label} value={words("value")} options={options(value("options"))} disabled={locked} onChange={change} />
      </View>
    );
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
  body: { ...text.sm, color: color.foreground, flexShrink: 1 },
  quiet: { ...text.xs, color: color.mutedForeground },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: color.divider },
  image: { width: "100%", aspectRatio: 16 / 9, borderRadius: radius.image },
  button: { alignSelf: "flex-start" },
});
