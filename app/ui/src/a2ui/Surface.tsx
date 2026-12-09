import { useContext, useId, useState, type ReactNode } from "react";

import type { A2uiAction } from "../../../shared/a2ui";
import { A2UI_WORDS } from "../../../shared/words";
import { attachmentId, binding, calloutTone, eventOf, httpsHref, ids, options, records, scalar, string, type Fields, type WidgetNode } from "../../../shared/a2ui/surface";
import { sliderValues } from "../../../shared/a2ui/slider";
import { fieldKey, FormFields, useWidgetForm } from "../../../shared/a2ui/form";
import { table } from "../../../shared/a2ui/table";
import { percent, skeletonRows, sparkData } from "../../../shared/a2ui/chart";
import { useSurface, type WidgetView } from "../../../shared/a2ui/use-surface";
import { SessionOfThread } from "../accounts/limit";
import { ChevronRightAlt } from "../icons";
import { Badge } from "../components/badge";
import { NoticeRow } from "../components/thread/cards";
import { Slider } from "../components/slider";
import { ErrorLine } from "../components/error-line";
import { SentWidgetImage } from "../components/thread/image";
import { Chart } from "../components/chart";
import { EmptyState } from "../components/empty-state";
import { Kbd } from "../components/kbd";
import { ProgressLine } from "../components/progress-line";
import { Skeleton } from "../components/skeleton";
import { KeyValueList, Stat } from "../components/stat";
import { Timeline } from "../components/timeline";
import { Button } from "../components/button";
import { CheckboxRow } from "../components/checkbox-row";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { Grid } from "../components/grid";
import { Input } from "../components/input";
import { Radio, RadioGroup } from "../components/radio";
import { Section } from "../components/section";
import { Segmented } from "../components/segmented";
import { Select } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { Table } from "../components/table";
import { Textarea } from "../components/textarea";
import { Anchor } from "../thread/markdown";

export function A2uiSurface({ surfaceId, session, messages, draftKey, fallback, pending, onAction }: {
  surfaceId: string;
  session?: string;
  messages: readonly unknown[];
  draftKey: string;
  fallback?: string;
  pending: boolean;
  onAction?: (action: A2uiAction) => void;
}) {
  const view = useSurface({ surfaceId, session, messages, draftKey, pending, onAction });
  return view ? <div role="group" aria-label="Interactive reply" className="min-w-0"><Widget id="root" view={view} /></div>
    : <p role="status" className="text-sm text-muted-foreground">{fallback || A2UI_WORDS.waiting}</p>;
}

function Tabs({ tabs, label, render }: { tabs: Fields[]; label: string; render: (id: unknown) => ReactNode }) {
  const [selected, setSelected] = useState("0");
  const choices = tabs.map((tab, index) => ({ value: String(index), label: string(tab.title) }));
  const active = tabs[Number(selected)] ?? tabs[0];
  return active ? (
    <div className="flex min-w-0 flex-col gap-2">
      {label && <span className="text-sm">{label}</span>}
      <Segmented label={label || "Tabs"} value={tabs[Number(selected)] ? selected : "0"} options={choices} onChange={setSelected} fill />
      {render(active.child)}
    </div>
  ) : null;
}

function WidgetForm({ node, view, children }: { node: WidgetNode; view: WidgetView; children: ReactNode }) {
  const { scope, disabled, invalid } = useWidgetForm(node, view);
  return (
    <FormFields value={scope}>
      <form aria-label={string(view.value(node.label)) || undefined} noValidate
        onSubmit={event => { event.preventDefault(); scope.submit(); }} className="flex min-w-0 flex-col gap-3">
        {children}
        <ErrorLine error={invalid ? A2UI_WORDS.required : undefined} />
        <Button type="submit" className="w-fit max-w-full" disabled={disabled}>{string(view.value(node.submitLabel)) || "Submit"}</Button>
      </form>
    </FormFields>
  );
}

function Widget({ id, view }: { id: string; view: WidgetView }) {
  const htmlId = useId();
  const form = useContext(FormFields);
  const owner = useContext(SessionOfThread)?.id;
  const node = view.nodes.get(id);
  if (!node) return null;
  const get = (name: string) => view.value(node[name]);
  const text = (name: string) => string(get(name));
  const render = (child: unknown) => typeof child === "string" ? <Widget key={child} id={child} view={view} /> : null;
  const children = () => ids(get("children")).map(render);
  const label = text("label");
  const disabled = view.disabled || get("disabled") === true;
  const locked = disabled || !binding(node.value)?.length;
  const change = (next: unknown) => view.change(node.value, next);

  switch (node.component) {
    case "Form": return <WidgetForm node={node} view={view}>{children()}</WidgetForm>;
    case "Alert":
    case "Callout": {
      const alert = node.component === "Alert";
      const action = text("actionLabel");
      return (
        <NoticeRow text={[text("title"), text(alert ? "message" : "text")].filter(Boolean).join(" · ")}
          level={calloutTone(get("tone"))} announce={alert} link={
            !alert && action && string(eventOf(node).name) ? (
              <Button variant="link-blue" size="inline" className="ms-2" disabled={disabled} onClick={() => view.submit(node)}>{action}</Button>
            ) : undefined
          } />
      );
    }
    case "Slider": {
      const range = sliderValues(get("value"), get("min"), get("max"), get("step"));
      return range ? <Slider label={label} unit={text("unit")} range={range} disabled={locked} onChange={change} /> : null;
    }
    case "Image": {
      const attachment = attachmentId(get("attachmentId"));
      return <SentWidgetImage key={JSON.stringify([owner, attachment])} owner={owner} attachment={attachment} description={text("description")} />;
    }
    case "Column": return <div className="flex min-w-0 flex-col gap-3">{children()}</div>;
    case "Row": return <div className="flex min-w-0 flex-wrap items-start gap-3">{children()}</div>;
    case "Grid": return <Grid>{children()}</Grid>;
    case "Card": return <SettingsCard padded split={false}>{text("title") && <h3 className="text-base font-medium">{text("title")}</h3>}{children()}</SettingsCard>;
    case "Section": return <Section title={text("title")}>{children()}</Section>;
    case "Title": return <h3 className="text-base font-medium wrap-anywhere">{text("text")}</h3>;
    case "Text": {
      const variant = text("variant");
      if (variant === "h1" || variant === "h2" || variant === "h3") return <h3 className="text-base font-medium wrap-anywhere">{text("text")}</h3>;
      return <p className={variant === "caption" ? "text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground" : "text-sm whitespace-pre-wrap wrap-anywhere"}>{text("text")}</p>;
    }
    case "Divider": return <hr className="w-full border-divider" />;
    case "Button": return <Button className="w-fit max-w-full" variant={text("variant") === "secondary" ? "secondary" : "default"} disabled={disabled || !string(eventOf(node).name)} onClick={() => view.submit(node)}>{label}</Button>;
    case "CheckBox": return <CheckboxRow label={label} checked={get("value") === true} disabled={locked} onCheckedChange={change} />;
    case "Switch": return (
      <div className="flex items-center gap-2 text-sm">
        <Switch id={htmlId} checked={get("value") === true} disabled={locked} onCheckedChange={change} />
        <label htmlFor={htmlId}>{label}</label>
      </div>
    );
    case "TextField":
    case "TextArea": {
      const key = fieldKey(node.value);
      const error = key === undefined ? undefined : form?.errors.get(key);
      const props = {
        id: htmlId, value: text("value"), disabled: locked, placeholder: text("placeholder"),
        "aria-required": key === undefined ? undefined : form?.required.has(key),
        "aria-invalid": error ? true : undefined,
        "aria-describedby": error ? `${htmlId}-error` : undefined,
      };
      return (
        <div className="flex min-w-0 flex-col gap-1 text-sm">
          <label htmlFor={htmlId}>{label}</label>
          {node.component === "TextField" ? <Input {...props} onValueChange={change} /> : <Textarea {...props} onChange={event => change(event.currentTarget.value)} />}
          {error && <div id={`${htmlId}-error`}><ErrorLine error={error} /></div>}
        </div>
      );
    }
    case "RadioGroup": return (
      <RadioGroup aria-label={label} value={text("value")} disabled={locked} onValueChange={change} className="flex flex-col gap-2">
        {label && <span className="text-sm">{label}</span>}
        {options(get("options")).map(option => <label key={option.value} className="flex items-center gap-2 text-sm"><Radio value={option.value} />{option.label}</label>)}
      </RadioGroup>
    );
    case "Select": return (
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        <label htmlFor={htmlId}>{label}</label>
        <Select id={htmlId} label={label} value={text("value")} options={options(get("options"))} disabled={locked} onChange={change} placeholder="Choose" align="start" />
      </div>
    );
    case "SegmentedControl": return (
      <div className="flex min-w-0 flex-col gap-1 text-sm">
        {label && <span>{label}</span>}
        <Segmented label={label} value={text("value")} options={options(get("options"))} disabled={locked} onChange={change} fill />
      </div>
    );
    case "Tabs": return <Tabs label={label} tabs={records(get("tabs"))} render={render} />;
    case "Accordion": return (
      <div className="flex min-w-0 flex-col gap-2">
        {records(get("items")).map((item, index) => (
          <Collapsible key={index}>
            <CollapsibleTrigger className="group flex max-w-full cursor-pointer items-center gap-2 rounded-control text-start text-sm focus-visible:focus-ring">
              <ChevronRightAlt className="size-icon-sm shrink-0 chevron-motion group-aria-expanded:rotate-90" />
              <span className="wrap-anywhere">{string(item.title)}</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="flex min-w-0 flex-col gap-2 ps-5 pt-2">
                {typeof item.text === "string" && <p className="text-sm whitespace-pre-wrap wrap-anywhere text-muted-foreground">{item.text}</p>}
                {render(item.child)}
              </div>
            </CollapsibleContent>
          </Collapsible>
        ))}
      </div>
    );
    case "Link": {
      const href = httpsHref(get("href"));
      const label = text("text");
      return href ? <Anchor href={href} className="text-chat-link wrap-anywhere hover:text-link-hover focus-visible:focus-ring">{label || href}</Anchor> : <span>{label}</span>;
    }
    case "Table": return <Table title={text("title")} searchable={get("searchable") === true} {...table(get("columns"), get("rows"))} />;
    case "Badge": {
      const tone = text("tone");
      return <Badge variant={tone === "success" || tone === "warning" || tone === "destructive" ? tone : "secondary"}>{text("text")}</Badge>;
    }
    case "Kbd": return <Kbd>{text("text")}</Kbd>;
    case "Progress": {
      const progress = percent(get("value"));
      return <ProgressLine title={label || "Progress"} done={progress} total={100} meta={`${progress}%`} />;
    }
    case "Timeline": return <Timeline events={records(get("items")).map((event, index) => ({
      id: String(index), title: string(event.title), time: string(event.time), detail: string(event.description),
      when: event.status === "current" ? "now" : "past",
    }))} />;
    case "Skeleton": return (
      <div className="flex flex-col gap-2" role="status" aria-label={label || "Loading"}>
        {Array.from({ length: skeletonRows(get("rows")) }, (_, index) =>
          <Skeleton key={index} className="h-4 w-full" />)}
      </div>
    );
    case "EmptyState": return <EmptyState as="div" variant="centered" title={text("title")} detail={text("description")} />;
    case "Stat": return <Stat label={label} value={scalar(get("value"))} delta={text("delta")} />;
    case "KeyValueList": return <KeyValueList title={text("title")} items={records(get("items")).map(item => ({ label: string(item.label), value: scalar(item.value) }))} />;
    case "LineChart":
    case "BarChart": return <Chart title={text("title")} subtitle={text("subtitle")} data={get("data")} kind={node.component === "LineChart" ? "line" : "bar"} />;
    case "Sparkline": return <Chart title={label} subtitle={scalar(get("value"))} data={sparkData(get("values"))} kind="sparkline" />;
    default: return null;
  }
}
