import { useState, type RefObject } from "react";
import { View, Text, type GestureResponderEvent } from "react-native";
import Svg, { Image as Raster, Polyline, Rect, Text as Label } from "react-native-svg";
import { arrowHead, boxOf, finishMark, markTools, redact, type Mark, type Point, type Snapshot, type Tool } from "../../../app/shared/feedback";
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
            if (m.tool === "Note")
              return (
                <Label
                  key={i}
                  x={Math.min(r.x, shot.width - 90)}
                  y={Math.max(18, r.y)}
                  fontSize={16}
                  fill={color.link}
                  stroke={color.background}
                  strokeWidth={0.4}
                >
                  {m.label}
                </Label>
              );
            if (m.tool === "Arrow") {
              const [a, b] = arrowHead(m, 12);
              return (
                <Polyline
                  key={i}
                  points={[m.start, m.end, a, m.end, b].map((p) => p.x + "," + p.y).join(" ")}
                  fill="none"
                  stroke={color.link}
                  strokeWidth={2.5}
                />
              );
            }
            return (
              <Rect
                key={i}
                {...r}
                fill={m.tool === "Hide" ? color.background : "none"}
                stroke={m.tool === "Hide" ? color.background : color.link}
                strokeWidth={2.5}
                strokeDasharray={m.tool === "Point" ? "6 3" : undefined}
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
