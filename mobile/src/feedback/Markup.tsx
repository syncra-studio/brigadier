import { useState, type RefObject } from "react";
import { View, Text, type GestureResponderEvent } from "react-native";
import Svg, { G, Image as Raster, Polyline, Rect, Text as Label } from "react-native-svg";
import { arrowHead, boxOf, finishMark, markScale, markTools, notePill, redact, type Mark, type Point, type Snapshot, type Tool } from "../../../app/shared/feedback";
import { DialogButton } from "../Button";
import { Input } from "../kit";
import { color, space } from "../theme";
export function Markup({
  shot,
  marks,
  add,
  undo,
  svg,
  onImageLoad,
}: {
  shot: Snapshot;
  marks: Mark[];
  add: (m: Mark) => void;
  undo: () => void;
  svg: RefObject<Svg | null>;
  onImageLoad: () => void;
}) {
  const [tool, choose] = useState<Tool>("Point"),
    [draft, setDraft] = useState<Mark | null>(null);
  const [pending, setPending] = useState<Point | null>(null),
    [note, setNote] = useState(""),
    [width, setWidth] = useState(1);
  const scale = shot.width / width;
  // As the desktop's paint: strokes and labels in the picture's pixels, grown on a Retina screenshot.
  const ink = markScale(shot.width);
  const point = (e: GestureResponderEvent) => ({
    x: Math.min(shot.width, Math.max(0, e.nativeEvent.locationX * scale)),
    y: Math.min(shot.height, Math.max(0, e.nativeEvent.locationY * scale)),
  });
  const up = (e: GestureResponderEvent) => {
    if (!draft) return;
    const end = point(e);
    setDraft(null);
    if (tool === "Note") {
      setPending(end);
      setNote("");
      return;
    }
    const mark = finishMark(draft, end, shot.targets);
    if (mark) add(mark);
  };
  return (
    <View style={{ gap: space(2) }}>
      <View
        accessible
        accessibilityLabel="Screenshot markup"
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        style={{ width: "100%", aspectRatio: shot.width / shot.height }}
        onStartShouldSetResponder={() => !pending}
        onResponderGrant={(e) => {
          const p = point(e);
          setDraft({ tool, start: p, end: p });
        }}
        onResponderMove={(e) => {
          if (draft) setDraft({ ...draft, end: point(e) });
        }}
        onResponderRelease={up}
        onResponderTerminationRequest={() => false}
        onResponderTerminate={() => setDraft(null)}
      >
        <Svg ref={svg} pointerEvents="none" width="100%" height="100%" viewBox={`0 0 ${shot.width} ${shot.height}`}>
          <Raster onLoad={onImageLoad} href={{ uri: shot.image }} width={shot.width} height={shot.height} />
          {(draft ? [...marks, draft] : marks).map((m, i) => {
            const r = boxOf(m);
            if (m.tool === "Note") {
              const label = m.label ?? "";
              // No text measuring in an SVG: about 0.6 of a 600-weight font size per letter.
              const pill = notePill(r, label.length * 14 * ink * 0.6, shot, ink);
              return (
                <G key={i}>
                  <Rect x={pill.x} y={pill.y} width={pill.width} height={pill.height} rx={pill.radius} fill={color.mockupPin} />
                  <Label x={pill.x + pill.pad} y={pill.y + pill.base} fontSize={pill.font} fontWeight="600" fill={color.primary}>
                    {label}
                  </Label>
                </G>
              );
            }
            if (m.tool === "Arrow") {
              const [a, b] = arrowHead(m, 12 * ink);
              return (
                <Polyline
                  key={i}
                  points={[m.start, m.end, a, m.end, b].map((p) => p.x + "," + p.y).join(" ")}
                  fill="none"
                  stroke={color.link}
                  strokeWidth={2.5 * ink}
                />
              );
            }
            return (
              <Rect
                key={i}
                {...r}
                fill={m.tool === "Hide" ? color.background : "none"}
                stroke={m.tool === "Hide" ? color.background : color.link}
                strokeWidth={2.5 * ink}
                strokeDasharray={m.tool === "Point" ? `${6 * ink} ${3 * ink}` : undefined}
              />
            );
          })}
        </Svg>
      </View>
      {pending && (
        <>
          <Input label="Screenshot note" value={note} onChange={setNote} maxLength={68} />
          <DialogButton
            title="Add note"
            disabled={!note.trim()}
            onPress={() => {
              add({ tool: "Note", start: pending, end: pending, label: redact(note.trim()) });
              setPending(null);
            }}
          />
          <DialogButton title="Cancel note" variant="soft" onPress={() => setPending(null)} />
        </>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space(1) }}>
        {markTools.map((t) => (
          <DialogButton key={t} title={t} variant={t === tool ? "default" : "soft"} onPress={() => choose(t)} />
        ))}
        <DialogButton title="Undo" variant="soft" disabled={!marks.length} onPress={undo} />
      </View>
      <Text style={{ color: color.mutedForeground }}>
        {tool === "Point" ? "Tap an element or drag to select an area." : tool === "Note" ? "Tap where your note belongs." : "Drag on the screenshot."}
      </Text>
    </View>
  );
}
