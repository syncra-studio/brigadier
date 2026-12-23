import { type ReactNode, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Svg, { Circle, G, Line, Path } from "react-native-svg";

import { amount, axis, chart, chartLines, type Graph, linePath, valueAt } from "../../app/shared/a2ui/chart";
import { WIDGET_WORDS as W } from "../../app/shared/a2ui/words";
import { haptic } from "./haptics";
import { color, fontWeight, radius, space, text } from "./theme";
import { s } from "./thread/rows/parts";
import { b, LARGE, textWidth, useRoom } from "./thread/a2ui/block";

/** Each series' colour, by its place. */
const INK = [color.toggleOn, color.groupGrey, color.groupPink, color.groupOrange];
/** The lines' height, and the room round them for a dot or a stroke on the edge. */
const [TALL, EDGE] = [160, 6];
/** Bars any shorter say little: their labels go over them instead of beside them. */
const PLOT = 96;

const longest = (words: string[], size: number, scale: number) => Math.max(0, ...words.map((each) => textWidth(each, size))) * scale;
const said = (name: string, graph: Graph) => [name, graph.summary].filter(Boolean).join(". ");
const values = (graph: Graph) => graph.series.flatMap((each) => each.points.map((point) => point.value));

const Key = ({ ink, name, children }: { ink: string; name: string; children?: ReactNode }) => (
  <View style={c.key}>
    <View style={[c.dash, { backgroundColor: ink }]} />
    <Text style={[s.small, s.shrink]}>{name}</Text>
    {children}
  </View>
);

/** Bars from one side, each value at its bar's end. With a main one, it alone is blue. */
function Bars({ graph, name, unit }: { graph: Graph; name: string; unit: string }) {
  const { fontScale: scale } = useWindowDimensions();
  const [room, measure] = useRoom();
  const { series, labels, main } = graph;
  const several = series.length > 1;
  const ticks = axis(values(graph), true);
  const [from, to] = [ticks[0]!, ticks.at(-1)!];
  const end = Math.min(room / 2, longest(values(graph).map((value) => amount(value, unit)), 13, scale) + space(2));
  const word = Math.min(room * 0.4, longest(labels.flatMap((label) => label.split(/\s+/)), 13, scale));
  const names = Math.min(longest(labels, 13, scale), Math.max(word, room * 0.32));
  const beside = room - names - space(3) - end;
  const stack = beside < PLOT;
  const plot = stack ? room - end : beside;
  const wide = (value: number) => (value / (to - from)) * plot;
  const mark = longest(ticks.map((tick) => amount(tick)), 11, scale);
  const every = Math.ceil(((mark + space(2)) * (ticks.length - 1)) / plot);
  return (
    <View onLayout={measure} style={c.chart}>
      {several ? <View style={c.legend}>{series.map((each) => <Key key={each.label} ink={INK[each.color]!} name={each.label} />)}</View> : null}
      <View accessible accessibilityRole="image" accessibilityLabel={said(name, graph)}>
        <View style={stack && { gap: space(2) }}>
          {stack ? null : (
            <Svg width={plot} height="100%" style={{ position: "absolute", top: 0, bottom: 0, right: end }}>
              {ticks.map((tick) => <Line key={tick} x1={0.5 + ((tick - from) / (to - from)) * (plot - 1)} x2={0.5 + ((tick - from) / (to - from)) * (plot - 1)} y1={0} y2="100%" stroke={color.input} strokeDasharray="1 2" />)}
            </Svg>
          )}
          {labels.map((label) => (
            <View key={label} style={stack ? undefined : c.bars}>
              <Text style={[s.small, !stack && { width: names }]}>{label}</Text>
              <View style={[{ width: plot + end }, several && !stack && { paddingVertical: space(1) }]}>
                {series.map((each) => {
                  const value = valueAt(each, label);
                  const height = several ? space(5) : space(7);
                  if (value === undefined) return <View key={each.label} style={{ height }} />;
                  return (
                    <View key={each.label} style={[c.bar, { minHeight: height, paddingLeft: from < 0 ? wide(Math.min(0, value) - from) : 0 }]}>
                      <View style={[{ width: wide(Math.abs(value)), height: several ? space(3.5) : space(4), backgroundColor: main !== undefined && main !== label ? color.timelinePast : INK[each.color] }, value < 0 ? c.left : c.right]} />
                      <Text style={[s.small, b.figures, c.value, main === label && c.main]}>{amount(value, unit)}</Text>
                    </View>
                  );
                })}
              </View>
            </View>
          ))}
        </View>
        {stack ? null : (
          <View style={{ height: 16 * scale, marginTop: space(1), marginLeft: names + space(3) }}>
            {ticks.map((tick, at) => at % every === 0 && (
              <Text key={tick} style={[c.tick, { left: at ? wide(tick - from) - mark / 2 : 0, width: mark, textAlign: at ? "center" : "left" }]}>{amount(tick)}</Text>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}

/** Each series over the same days or steps. A tap or a finger drawn across it reads one out on the legend's line, and it stays. */
function Lines({ graph, name, unit }: { graph: Graph; name: string; unit: string }) {
  const { fontScale: scale } = useWindowDimensions();
  const [room, measure] = useRoom();
  const [at, setAt] = useState<number | null>(null);
  const { series, labels } = graph;
  const ticks = axis(values(graph), false);
  const [from, to] = [ticks[0]!, ticks.at(-1)!];
  const last = labels.length - 1;
  const mark = longest(ticks.map((tick) => amount(tick)), 11, scale);
  const tier = Math.ceil((16 * scale * (ticks.length - 1)) / TALL);
  const plot = Math.max(1, room - mark - space(2) - EDGE);
  const x = (index: number) => (last ? (index / last) * plot : plot / 2);
  const y = (value: number) => TALL - ((value - from) / (to - from)) * TALL;
  const shown = Math.min(at ?? last, last);
  const point = (event: { x: number }) => {
    const next = Math.max(0, Math.min(last, Math.round((event.x / plot) * last)));
    if (next !== at) haptic.select(), setAt(next);
  };
  // Sideways only, so the thread still scrolls from here.
  const reading = Gesture.Race(
    Gesture.Pan().runOnJS(true).activeOffsetX([-6, 6]).failOffsetY([-10, 10]).onStart(point).onUpdate(point),
    Gesture.Tap().runOnJS(true).onEnd(point),
  );
  const drawn = series.toReversed();
  const widths = labels.map((label) => Math.min(plot, textWidth(label, 11) * scale));
  // As many labels as fit; the first and last keep to the edges, so they take up to half more.
  const every = Math.max(1, Math.ceil(((Math.max(...widths) * 1.5 + space(2)) * last) / plot));
  return (
    <View onLayout={measure} style={c.chart}>
      <View accessibilityLiveRegion="polite" style={c.legend}>
        {series.map((each) => {
          const value = valueAt(each, labels[shown]!);
          return <Key key={each.label} ink={INK[each.color]!} name={each.label}><Text style={[s.small, b.figures, c.now]}>{value === undefined ? W.noValue : amount(value, unit)}</Text></Key>;
        })}
        <Text style={[s.small, { marginLeft: "auto" }]}>{labels[shown]}</Text>
      </View>
      <View accessible accessibilityRole="image" accessibilityLabel={said(name, graph)} style={{ flexDirection: "row", gap: space(2), marginTop: Math.max(0, 8 * scale - space(3)) }}>
        <View style={{ width: mark, height: TALL }}>
          {ticks.map((tick, index) => index % tier === 0 && <Text key={tick} style={[c.tick, { top: y(tick) - 8 * scale, right: 0, width: mark, textAlign: "right" }]}>{amount(tick)}</Text>)}
        </View>
        <View style={{ width: plot }}>
          <GestureDetector gesture={reading}>
            <View collapsable={false} style={{ width: plot, height: TALL }}>
              <Svg pointerEvents="none" width={plot + EDGE * 2} height={TALL + EDGE * 2} style={{ position: "absolute", left: -EDGE, top: -EDGE }}>
                <G x={EDGE} y={EDGE}>
                  {ticks.map((tick) => <Line key={tick} x1={0} x2={plot} y1={y(tick)} y2={y(tick)} stroke={tick ? color.input : color.border} strokeDasharray={tick ? "1 2" : undefined} />)}
                  {at !== null ? <Line x1={x(shown)} x2={x(shown)} y1={0} y2={TALL} stroke={color.scrim} /> : null}
                  {drawn.map((each) => <Path key={each.label} d={linePath(labels.map((label) => valueAt(each, label)), x, y)} fill="none" stroke={INK[each.color]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />)}
                  {drawn.map((each) => {
                    const value = valueAt(each, labels[shown]!);
                    return value !== undefined && <Circle key={each.label} cx={x(shown)} cy={y(value)} r={5} fill={INK[each.color]} stroke={color.background} strokeWidth={2} />;
                  })}
                </G>
              </Svg>
            </View>
          </GestureDetector>
          <View style={{ height: 16 * scale, marginTop: space(2) }}>
            {labels.map((label, index) => index % every === 0 && (
              <Text key={label} numberOfLines={1} style={[c.tick, { left: Math.max(-space(2), Math.min(plot + EDGE - widths[index]!, x(index) - widths[index]! / 2)), width: widths[index], textAlign: "center" }, at === index && { color: color.foreground }]}>{label}</Text>
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

export function Chart({ name, data, unit, kind }: { name: string; data: unknown; unit: string; kind: "line" | "bar" }) {
  const graph = chart(data);
  if (graph) return kind === "bar" ? <Bars graph={graph} name={name} unit={unit} /> : <Lines graph={graph} name={name} unit={unit} />;
  // One that couldn't be drawn, as its text.
  const lines = chartLines(data, unit);
  return lines.length ? (
    <View style={{ gap: space(2) }}>
      {lines.map(({ label, value }, index) => <Text key={index} style={b.words}>{`•  ${label}: ${value}`}</Text>)}
      <Text style={s.small}>{W.chartFailed}</Text>
    </View>
  ) : null;
}

/** A figure with its last stretch as a small line. */
export function Sparkline({ label, value, data }: { label: string; value: string; data: unknown }) {
  const { fontScale } = useWindowDimensions();
  const graph = chart(data);
  if (!graph) return null;
  const points = graph.series[0]!.points.map((point) => point.value);
  const [low, high] = [Math.min(...points), Math.max(...points)];
  const [width, height] = [space(24), space(6)];
  const path = linePath(points, (index) => (points.length > 1 ? (index / (points.length - 1)) * width : width / 2), (each) => (high === low ? height / 2 : height - ((each - low) / (high - low)) * height));
  return (
    <View accessible accessibilityLabel={[label, value, graph.summary].filter(Boolean).join(". ")} style={[c.spark, fontScale >= LARGE && { flexWrap: "wrap" }]}>
      <Text style={[s.row, s.shrink]}>{label}</Text>
      {value ? <Text style={[b.words, b.figures, { fontWeight: fontWeight.medium }]}>{value}</Text> : null}
      <Svg width={width + 4} height={height + 4}><G x={2} y={2}><Path d={path} fill="none" stroke={color.toggleOn} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /></G></Svg>
    </View>
  );
}

const c = StyleSheet.create({
  chart: { width: "100%", gap: space(3) },
  legend: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space(4), rowGap: space(1) },
  key: { flexDirection: "row", alignItems: "center", gap: space(1.5), maxWidth: "100%" },
  dash: { width: space(3), height: 2, borderRadius: radius.capsule },
  now: { fontWeight: fontWeight.medium, color: color.foreground },
  bars: { flexDirection: "row", alignItems: "center", gap: space(3) },
  bar: { flexDirection: "row", alignItems: "center" },
  left: { borderTopLeftRadius: radius.badge, borderBottomLeftRadius: radius.badge },
  right: { borderTopRightRadius: radius.badge, borderBottomRightRadius: radius.badge },
  value: { flexShrink: 1, paddingLeft: space(2), color: color.foreground },
  main: { fontWeight: fontWeight.medium, color: color.chatForeground },
  tick: { position: "absolute", ...text["2xs"], color: color.faintForeground, fontVariant: ["tabular-nums"] },
  spark: { flexDirection: "row", alignItems: "center", columnGap: space(4), rowGap: space(1) },
});
