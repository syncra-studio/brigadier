import { Text, View } from "react-native";
import Svg, { Circle, G, Path, Rect, Text as SvgText } from "react-native-svg";
import { chart, chartHeight, chartWidth } from "../../app/shared/a2ui/chart";
import { Card, Heading } from "./kit";
import { color, space, text } from "./theme";

const ink = [color.link, color.success, color.warning, color.mutedForeground];

export function Chart({ title, subtitle, data, kind }: { title: string; subtitle?: string; data: unknown; kind: "line" | "bar" | "sparkline" }) {
  const graph = chart(data, kind === "bar");
  if (!graph) return null;
  const miniature = kind === "sparkline";
  const height = miniature ? 126 : chartHeight;
  return (
    <Card>
      <View style={{ padding: space(3), gap: space(2) }}>
        {title ? <Heading title={title} /> : null}
        {subtitle ? <Text style={[text.xs, { color: color.mutedForeground }]}>{subtitle}</Text> : null}
        {graph.series.some(series => series.label) ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(2) }}>
            {graph.series.map(series => <Text key={series.label} style={[text.xs, { color: ink[series.color] }]}>{series.label}</Text>)}
          </View>
        ) : null}
        <View accessible accessibilityRole="image" accessibilityLabel={[title, graph.summary].filter(Boolean).join(". ")} style={{ aspectRatio: chartWidth / height }}>
          <Svg viewBox={`0 0 ${chartWidth} ${height}`} width="100%" height="100%">
            {!miniature && <Path d={`M18 ${graph.origin} H462`} stroke={color.divider} />}
            {kind === "bar" ? graph.rectangles.map((bar, index) => (
              <Rect key={index} x={bar.x} y={bar.top} width={bar.width} height={bar.height} rx={2} fill={ink[bar.color]} />
            )) : graph.series.map(series => (
              <G key={series.label}>
                <Path d={series.path} stroke={ink[series.color]} fill="none" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
                {(!miniature || series.points.length === 1) && series.points.map(point => <Circle key={point.label} cx={point.x} cy={point.y} r={3} fill={ink[series.color]} />)}
              </G>
            ))}
            {!miniature && graph.ticks.map(tick => <SvgText key={tick.x} x={tick.x} y={145} textAnchor="middle" fontSize={15} fill={color.mutedForeground}>{tick.label}</SvgText>)}
          </Svg>
        </View>
      </View>
    </Card>
  );
}
