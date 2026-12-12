// Lightweight mockup sheet on iPhone: switch between A / B / C options, view live sandboxed HTML
// (via SiteView) or static stills and local previews' captured pictures (via ThreadImage), and Build or Comment
// straight into chat.
import { useEffect, useState, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import {
  buildOptionMessage,
  MOCKUP_VIEWPORTS,
  type Mockup as MockupRecord,
  type MockupOption,
  optionPicture,
  parseMockupTarget,
} from "../../../app/shared/mockup";
import { Check, X } from "../../../app/ui/src/icons";
import { SiteView } from "../../modules/site";
import { DialogButton } from "../Button";
import { forMac, wordsInto } from "../compose/state";
import { glass } from "../Glass";
import { Segmented } from "../kit";
import { thread } from "../mac/mac";
import { color, fontWeight, radius, space, text } from "../theme";
import { ThreadImage } from "../thread/Image";
import { sheet } from "./open";
import { Native, useReduceTransparency } from "./Sheet";

function attachmentId(url: string | null | undefined): string | null {
  if (!url) return null;
  const clean = url.split("?")[0] ?? "";
  const parts = clean.split("/").filter(Boolean);
  // `/attachment/<session>/<id>`
  return parts[0] === "attachment" && parts[2] ? parts[2] : null;
}

export function Mockup({ target, onBack, onClose }: { target: string; onBack?: () => void; onClose: () => void }) {
  const { height } = useWindowDimensions();
  const glassy = glass && !useReduceTransparency();
  const owner = sheet.get()?.id ?? thread.get()?.id ?? "";
  const parsed = parseMockupTarget(target);

  const mockup: MockupRecord | null = useSyncExternalStore(thread.subscribe, () => {
    const snap = thread.get();
    const all = snap?.session?.mockups ?? [];
    if (!parsed.id) return all.at(-1) ?? null;
    const own = all.find((each) => each.id === parsed.id);
    if (own) return own;
    for (const item of snap?.session?.items ?? []) {
      if (item.kind === "mockup" && item.mockup?.id === parsed.id) return item.mockup;
    }
    return null;
  });

  const [selected, setSelected] = useState(parsed.key ?? mockup?.items[0]?.key ?? "A");
  const [html, setHtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setSelected(parsed.key ?? mockup?.items[0]?.key ?? "A");
  }, [target]);

  const option: MockupOption | null =
    mockup?.items.find((each) => each.key === selected) ?? mockup?.items[0] ?? null;
  const sourceSession = mockup?.session || owner;

  useEffect(() => {
    if (!mockup || !option || option.kind !== "html" || !sourceSession) {
      setHtml(null);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    setHtml(null);
    const { run } = forMac();
    void run(["mockup", sourceSession, "page", mockup.id, option.key])
      .then((reply) => {
        if (!live) return;
        setHtml(typeof reply.html === "string" ? reply.html : null);
      })
      .catch(() => live && setHtml(null))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [sourceSession, mockup?.id, option?.key, option?.kind]);

  const build = () => {
    if (!mockup || !option || !owner) return;
    const { run, sends } = forMac();
    void sends.sendMessage(run, owner, buildOptionMessage(mockup, option));
    onClose();
  };

  const comment = () => {
    if (!mockup || !option || !owner) return;
    wordsInto.set({ id: owner, put: `On "${mockup.title}" option ${option.key} (${option.name}): ` });
    onClose();
  };

  const shotAtt = attachmentId(option ? optionPicture(option) : null);

  const dismiss = onBack ?? onClose;
  return (
    <Native open rest={Math.round(height * 0.92)} onClose={dismiss}>
      <View style={[st.wrap, !glassy && { backgroundColor: color.background }]}>
        <View style={st.header}>
          <View style={st.titleWrap}>
            <Text style={st.title} numberOfLines={1}>{mockup?.title || "Mockup"}</Text>
            {option?.why ? <Text style={st.why} numberOfLines={2}>{option.why}</Text> : null}
          </View>
          <DialogButton title={onBack ? "Back" : "Close"} Icon={X} variant="ghost" size="sm" onPress={dismiss} />
        </View>

        {!mockup || !option ? (
          <View style={st.empty}>
            <Text style={[text.sm, { color: color.mutedForeground }]}>Mockup not available.</Text>
          </View>
        ) : (
          <>
            {mockup.items.length > 1 && (
              <View style={st.tabs}>
                <Segmented
                  label="Mockup options"
                  value={option.key}
                  onChange={setSelected}
                  options={mockup.items.map((item) => ({
                    value: item.key,
                    label: mockup.items.length > 3 ? item.key : `${item.key} · ${item.name}`,
                  }))}
                />
              </View>
            )}

            <View style={st.stage}>
              {option.kind === "html" ? (
                html ? (
                  <SiteView
                    key={`${mockup.id}:${option.key}`}
                    session={sourceSession}
                    url={option.url}
                    desktop={mockup.viewport === "desktop"}
                    html={html}
                    style={st.frame}
                  />
                ) : (
                  <View style={st.empty}>
                    <Text style={[text.sm, { color: color.mutedForeground }]}>
                      {loading ? "Loading preview…" : "Preview couldn’t be loaded."}
                    </Text>
                  </View>
                )
              ) : (
                <ScrollView contentContainerStyle={st.imageWrap}>
                  {shotAtt ? (
                    <ThreadImage
                      owner={sourceSession || undefined}
                      attachment={shotAtt}
                      label={`${option.key} · ${option.name}`}
                      style={[st.image, option.kind === "url" && { aspectRatio: MOCKUP_VIEWPORTS[mockup.viewport].width / MOCKUP_VIEWPORTS[mockup.viewport].height }]}
                    />
                  ) : (
                    <Text style={[text.sm, { color: color.mutedForeground }]}>
                      {option.kind === "url" ? "Preview wasn’t captured." : "Image unavailable."}
                    </Text>
                  )}
                </ScrollView>
              )}
            </View>

            <View style={st.footer}>
              <DialogButton title="Comment" variant="secondary" size="sm" onPress={comment} />
              <DialogButton
                Icon={Check}
                title={mockup.items.length === 1 ? "Build this" : `Build ${option.key}`}
                variant="default"
                size="sm"
                onPress={build}
              />
            </View>
          </>
        )}
      </View>
    </Native>
  );
}

const st = StyleSheet.create({
  wrap: { flex: 1, paddingTop: space(4), paddingHorizontal: space(4), paddingBottom: space(6), gap: space(3) },
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: space(2) },
  titleWrap: { flex: 1, gap: space(1) },
  title: { ...text.base, fontWeight: fontWeight.semibold, color: color.foreground },
  why: { ...text.xs, color: color.mutedForeground },
  tabs: { flexDirection: "row" },
  stage: {
    flex: 1,
    overflow: "hidden",
    borderRadius: radius.surface,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.background,
  },
  frame: { flex: 1 },
  imageWrap: { flexGrow: 1, alignItems: "center", justifyContent: "center", padding: space(2) },
  image: { width: "100%", aspectRatio: 16 / 10, borderRadius: radius.control },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: space(6) },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space(2) },
});
