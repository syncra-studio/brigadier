import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";

import type { A2uiAction } from "../../../shared/a2ui";
import { SCHEDULE_WORDS } from "../../../shared/scheduled";
import { A2UI_WORDS } from "../../../shared/words";
import { attachmentId, binding, calloutTone, eventOf, httpsHref, ids, options, records, scalar, string, type Fields, type WidgetNode } from "../../../shared/a2ui/surface";
import { asks, compact } from "../../../shared/a2ui/record";
import { dateTime } from "../../../shared/a2ui/date-time";
import { sliderValues } from "../../../shared/a2ui/slider";
import { fieldKey, FormFields, useWidgetForm } from "../../../shared/a2ui/form";
import { table } from "../../../shared/a2ui/table";
import { percent, skeletonRows, sparkData } from "../../../shared/a2ui/chart";
import type { WidgetAnswer } from "../../../shared/a2ui/use-answer";
import { useSurface, type WidgetView } from "../../../shared/a2ui/use-surface";
import { SessionOfThread } from "../accounts/limit";
import { ChevronRightAlt } from "../icons";
import { Badge } from "../components/badge";
import { Slider } from "../components/slider";
import { ErrorLine } from "../components/error-line";
import { SentWidgetImage } from "../components/thread/image";
import { Chart, Sparkline } from "../components/chart";
import { EmptyState } from "../components/empty-state";
import { Kbd } from "../components/kbd";
import { ProgressLine } from "../components/progress-line";
import { Skeleton } from "../components/skeleton";
import { type Figure, Stats } from "../components/stat";
import { Button } from "../components/button";
import { CheckboxRow } from "../components/checkbox-row";
import { cx } from "../components/cx";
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
import { HALF_HOURS, hhmmOf, TimeSelect } from "../components/time-select";
import { Anchor } from "../thread/markdown";
import { Block, Heading, Place } from "./block";
import { AlertLine, Facts, type Moment, Moments, Steps } from "./pieces";
import { AnswerRecord } from "./record";

export function A2uiSurface({ surfaceId, messages, draftKey, fallback, answer, onAction, onSkip, onRetry, onEdit }: {
  surfaceId: string;
  messages: readonly unknown[];
  draftKey: string;
  fallback?: string;
  answer?: WidgetAnswer;
  onAction?: (action: A2uiAction) => void;
  onSkip?: () => void;
  onRetry?: () => void;
  onEdit?: () => void;
}) {
  const view = useSurface({ surfaceId, messages, draftKey, onAction, onSkip, record: answer?.id });
  const state = answer?.state;
  const was = useRef(state);
  const box = useRef<HTMLDivElement>(null);
  // Sending, trying again and editing each take away the button just pressed: its focus goes to what took its place.
  useEffect(() => {
    if (was.current !== state && (!state || state === "sending") && document.activeElement === document.body) box.current?.focus({ preventScroll: true });
    was.current = state;
  }, [state]);
  if (!view) return <p role="status" className="text-sm text-muted-foreground">{fallback || A2UI_WORDS.waiting}</p>;
  if (answer) return <AnswerRecord ref={box} view={view} answer={answer} render={id => <Place value="box"><Widget id={id} view={view} /></Place>} onRetry={onRetry} onEdit={onEdit} />;
  const narrow = compact(view);
  return (
    <div ref={box} tabIndex={-1} role="group" aria-label={A2UI_WORDS.group} className={cx("@container min-w-0 outline-none", narrow ? "max-w-card-narrow" : !asks(view) && "py-1.5")}>
      <Place value={narrow ? "box" : "reply"}><Widget id="root" view={view} /></Place>
    </div>
  );
}

/** An input as a Settings row is: its label, then a small control at the end, under the label where both don't fit. */
function Field({ id, label, error, above, children }: { id?: string; label: string; error?: string; above?: boolean; children: ReactNode }) {
  const words = "min-w-0 wrap-anywhere";
  return (
    <div className="flex max-w-card-narrow min-w-0 flex-col gap-1 text-sm">
      {above ? <><label htmlFor={id} className={words}>{label}</label>{children}</> : (
        <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1">
          <label htmlFor={id} className={cx(words, "flex-1 basis-24")}>{label}</label>
          <div className="flex max-w-full min-w-0 items-center gap-2">{children}</div>
        </div>
      )}
      {error && <div id={id && `${id}-error`}><ErrorLine error={error} /></div>}
    </div>
  );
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
        <div className="mt-1.5 flex min-w-0 items-center gap-1">
          <Button type="submit" className="max-w-full" disabled={disabled}>{string(view.value(node.submitLabel)) || A2UI_WORDS.submit}</Button>
          <Button variant="ghost" className="text-muted-foreground" disabled={view.disabled || !view.skip} onClick={view.skip}>{A2UI_WORDS.skip}</Button>
        </div>
      </form>
    </FormFields>
  );
}

const figureOf = (node: WidgetNode, view: WidgetView): Figure => {
  const get = (name: string) => view.value(node[name]);
  const [trend, tone] = [get("trend"), get("tone")];
  return {
    label: string(get("label")), value: scalar(get("value")), delta: string(get("delta")),
    trend: trend === "up" || trend === "down" ? trend : undefined, tone: tone === "success" || tone === "destructive" ? tone : undefined,
  };
};

/** `quiet`: the lesser of two buttons side by side. */
function Widget({ id, view, quiet }: { id: string; view: WidgetView; quiet?: boolean }) {
  const htmlId = useId();
  const form = useContext(FormFields);
  const owner = useContext(SessionOfThread)?.id;
  const place = useContext(Place);
  const node = view.nodes.get(id);
  // Longer than a row's field shows: it gets the whole width. As it came, so typing doesn't move it.
  const [long] = useState(() => [node?.value, node?.placeholder].some(each => string(view.value(each)).length > 22));
  if (!node) return null;
  const get = (name: string) => view.value(node[name]);
  const text = (name: string) => string(get(name));
  const render = (child: unknown) => typeof child === "string" ? <Widget key={child} id={child} view={view} /> : null;
  const children = () => ids(get("children")).map(render);
  const held = () => ids(get("children")).flatMap(child => view.nodes.get(child) ?? []);
  const figures = () => { const nodes = held(); return nodes.length > 0 && nodes.every(each => each.component === "Stat") && <Stats figures={nodes.map(each => figureOf(each, view))} />; };
  const block = (content: ReactNode) => <Block title={text("title")} subtitle={text("subtitle")} live={binding(node.subtitle) !== undefined}>{content}</Block>;
  const label = text("label");
  const disabled = view.disabled || get("disabled") === true;
  const locked = disabled || !binding(node.value)?.length;
  const change = (next: unknown) => view.change(node.value, next);
  const key = fieldKey(node.value);
  const required = key === undefined ? undefined : form?.errors.get(key);

  switch (node.component) {
    case "Form": return <WidgetForm node={node} view={view}>{children()}</WidgetForm>;
    case "Alert":
    case "Callout": {
      const alert = node.component === "Alert";
      const action = text("actionLabel");
      return (
        <AlertLine title={text("title")} text={text(alert ? "message" : "text")}
          level={calloutTone(get("tone"))} announce={alert} link={
            !alert && !view.record && action && string(eventOf(node).name) ? (
              <Button variant="link-blue" size="inline" className="ms-2" disabled={disabled} onClick={() => view.submit(node)}>{action}</Button>
            ) : undefined
          } />
      );
    }
    case "Slider": {
      const range = sliderValues(get("value"), get("min"), get("max"), get("step"));
      return range ? <div className="max-w-card-narrow"><Slider row label={label} unit={text("unit")} range={range} disabled={locked} onChange={change} /></div> : null;
    }
    case "Image": {
      const attachment = attachmentId(get("attachmentId"));
      const image = <SentWidgetImage key={JSON.stringify([owner, attachment])} owner={owner} attachment={attachment} description={text("description")} />;
      const caption = text("caption");
      return caption ? <figure className="flex w-full max-w-card-one-row flex-col gap-2">{image}<figcaption className="text-xs wrap-anywhere text-muted-foreground">{caption}</figcaption></figure> : image;
    }
    case "Column": return <div className="flex min-w-0 flex-col gap-3">{children()}</div>;
    case "Row": {
      const buttons = held().every(each => each.component === "Button");
      const lead = buttons && held().some(each => view.value(each.variant) !== "secondary");
      return figures() || (
        <div className={cx("flex min-w-0 flex-wrap items-start", buttons ? "gap-1" : "gap-3")}>
          {ids(get("children")).map(child => <Widget key={child} id={child} view={view} quiet={lead} />)}
        </div>
      );
    }
    case "Grid": return figures() || <Grid>{children()}</Grid>;
    case "Card": {
      if (!asks(view, id)) return block(children());
      const [title, subtitle] = [text("title"), text("subtitle")];
      return (
        <Place value="box">
          <SettingsCard padded split={false}>
            {(title || subtitle) && (
              <div className="flex min-w-0 flex-col gap-1">
                {title && <Heading>{title}</Heading>}
                {subtitle && <p className="text-sm wrap-anywhere text-muted-foreground">{subtitle}</p>}
              </div>
            )}
            {children()}
          </SettingsCard>
        </Place>
      );
    }
    case "Section": return place === "box" ? <Section title={text("title")}>{children()}</Section> : block(children());
    case "Title": return <Heading>{text("text")}</Heading>;
    case "Text": {
      const variant = text("variant");
      if (variant === "h1" || variant === "h2" || variant === "h3") return <Heading>{text("text")}</Heading>;
      return <p className={cx("whitespace-pre-wrap wrap-anywhere", variant === "caption" ? "text-xs text-muted-foreground" : place === "box" ? "text-sm" : "text-chat text-chat-foreground")}>{text("text")}</p>;
    }
    case "Divider": return <hr className="w-full border-divider" />;
    case "Button": {
      const secondary = text("variant") === "secondary";
      return <Button className={cx("w-fit max-w-full", secondary && quiet && "text-muted-foreground")} variant={!secondary ? "default" : quiet ? "ghost" : "secondary"} disabled={disabled || !string(eventOf(node).name)} onClick={() => view.submit(node)}>{label}</Button>;
    }
    case "CheckBox": return <CheckboxRow label={label} checked={get("value") === true} disabled={locked} onCheckedChange={change} />;
    case "Switch": return (
      <Field id={htmlId} label={label}><Switch id={htmlId} checked={get("value") === true} disabled={locked} onCheckedChange={change} /></Field>
    );
    case "TextField":
    case "TextArea": {
      const props = {
        id: htmlId, value: text("value"), disabled: locked, placeholder: text("placeholder"),
        "aria-required": key === undefined ? undefined : form?.required.has(key),
        "aria-invalid": required ? true : undefined,
        "aria-describedby": required ? `${htmlId}-error` : undefined,
      };
      if (node.component === "TextArea") return <Field above id={htmlId} label={label} error={required}><Textarea {...props} onChange={event => change(event.currentTarget.value)} /></Field>;
      const number = text("variant") === "number";
      return (
        <Field above={!number && long} id={htmlId} label={label} error={required}>
          {number ? <div className="w-24"><Input {...props} inputMode="numeric" onValueChange={next => change(next.replace(/\D/g, ""))} /></div>
            : <div className={long ? "w-full" : "w-48"}><Input {...props} onValueChange={change} /></div>}
        </Field>
      );
    }
    case "DateTimeInput": {
      const { hasDate, hasTime, date, time, from, to, minDate, maxDate, error, times, pick } = dateTime(node, view.value);
      const allowed = (at: string) => (!from || at >= from) && (!to || at <= to);
      const wrong = error ?? required;
      const describedBy = wrong ? `${htmlId}-error` : undefined;
      return (
        <Field id={htmlId} label={label} error={wrong}>
          {hasDate && (
            <div className="w-36">
              <Input id={htmlId} type="date" value={date} min={minDate || undefined} max={maxDate || undefined} disabled={locked}
                aria-required={key === undefined ? undefined : form?.required.has(key)} aria-invalid={wrong ? true : undefined} aria-describedby={describedBy}
                onValueChange={next => change(pick({ date: next }))} />
            </div>
          )}
          {hasTime && (
            <TimeSelect id={hasDate ? undefined : htmlId} label={hasDate ? `${label}, ${SCHEDULE_WORDS.time}` : label} value={time} placeholder={A2UI_WORDS.choose}
              slots={HALF_HOURS.filter(allowed)} none={times ?? SCHEDULE_WORDS.pickTime} disabled={locked} aria-describedby={describedBy}
              typed={text => { const at = hhmmOf(text); return at && allowed(at) ? at : undefined; }} onChange={next => change(pick({ time: next }))} />
          )}
        </Field>
      );
    }
    case "RadioGroup": return (
      <RadioGroup aria-label={label} value={text("value")} disabled={locked} onValueChange={change} className="flex flex-col gap-2">
        {label && <span className="text-sm">{label}</span>}
        {options(get("options")).map(option => <label key={option.value} className="flex items-center gap-2 text-sm"><Radio value={option.value} />{option.label}</label>)}
      </RadioGroup>
    );
    case "Select": return (
      <Field id={htmlId} label={label} error={required}>
        <Select id={htmlId} label={label} value={text("value")} options={options(get("options"))} disabled={locked} onChange={change} placeholder={A2UI_WORDS.choose} />
      </Field>
    );
    case "SegmentedControl": return (
      <Field label={label} error={required}><Segmented label={label} value={text("value")} options={options(get("options"))} disabled={locked} onChange={change} fill /></Field>
    );
    case "Tabs": {
      const tabs = records(get("tabs"));
      if (text("variant") !== "steps") return <Tabs label={label} tabs={tabs} render={render} />;
      return <Steps label={label} owner={owner} steps={tabs.map(tab => {
        const child = view.nodes.get(string(tab.child));
        const inside = child?.component === "Column" ? ids(view.value(child.children)) : child ? [child.id] : [];
        const picture = inside.map(each => view.nodes.get(each)).find(each => each?.component === "Image");
        const attachment = attachmentId(view.value(picture?.attachmentId));
        return {
          title: string(tab.title), words: inside.filter(each => !attachment || each !== picture?.id).map(render),
          picture: attachment ? { attachment, name: string(view.value(picture?.description)) } : undefined,
        };
      })} />;
    }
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
    case "Table": {
      const [searchable, expected] = [get("searchable"), get("expected")];
      return block(<Table label={label || text("title")} sort={get("sort")} searchable={typeof searchable === "boolean" ? searchable : undefined}
        expected={typeof expected === "number" ? expected : undefined} {...table(get("columns"), get("rows"))} />);
    }
    case "Badge": {
      const tone = text("tone");
      return <Badge variant={tone === "success" || tone === "warning" || tone === "destructive" ? tone : "secondary"}>{text("text")}</Badge>;
    }
    case "Kbd": return <Kbd>{text("text")}</Kbd>;
    case "Progress": {
      const progress = percent(get("value"));
      return <ProgressLine title={label || "Progress"} done={progress} total={100} meta={`${progress}%`} />;
    }
    case "Timeline": return <Moments moments={records(get("items")).map((event): Moment => ({
      title: string(event.title), time: string(event.time), detail: string(event.description),
      when: event.status === "current" || event.status === "upcoming" ? event.status : "done",
    }))} />;
    case "Skeleton": return (
      <div className="flex flex-col gap-2" role="status" aria-label={label || "Loading"}>
        {Array.from({ length: skeletonRows(get("rows")) }, (_, index) =>
          <Skeleton key={index} className="h-4 w-full" />)}
      </div>
    );
    case "EmptyState": return <EmptyState as="div" variant="centered" title={text("title")} detail={text("description")} />;
    case "Stat": return <Stats figures={[figureOf(node, view)]} />;
    case "KeyValueList": return block(<Facts label={text("title")} items={records(get("items")).map(item => ({ label: string(item.label), value: scalar(item.value), code: item.code === true }))} />);
    case "LineChart":
    case "BarChart": return block(<Chart name={text("title")} data={get("data")} unit={text("unit")} kind={node.component === "LineChart" ? "line" : "bar"} />);
    case "Sparkline": return <Sparkline label={label} value={scalar(get("value"))} data={sparkData(get("values"))} />;
    default: return null;
  }
}
