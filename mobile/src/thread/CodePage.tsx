// A reply's HTML or SVG as the page it makes, sealed as a drawing is (modules/drawing): it reaches no network, no file
// and nothing of the app's, and what it says is not heard.
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { DrawingView } from "../../modules/drawing";
import { color } from "../theme";

const POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";
/** Light, as a browser shows a page that asks for nothing else. The view never scrolls the page, so its body does, in the room its margins leave. */
const LOOK = ":root{color-scheme:light}html{display:grid!important;height:100%!important;overflow:hidden!important}body{width:-webkit-fill-available;min-height:0!important;overflow:auto!important}";
/** `ready` first, or the view takes the page for one that never started; white behind a page that paints nothing itself. */
const START =
  'parent.postMessage({brigadier:1,type:"ready"},"*");addEventListener("DOMContentLoaded",()=>{const root=document.documentElement;if([root,document.body].every((each)=>{const at=getComputedStyle(each);return at.backgroundImage==="none"&&/, 0\\)$/.test(at.backgroundColor)}))root.style.background="Canvas"})';
const pageOf = (code: string) =>
  `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${LOOK}</style><script>${START}</script>${code}`;

/** `onSilent`: it never started. */
export function CodePage({ code, onSilent }: { code: string; onSilent: () => void }) {
  const { height } = useWindowDimensions();
  return (
    <View style={[st.page, { height: height * 0.7 }]}>
      <DrawingView page={pageOf(code)} kept="" style={StyleSheet.absoluteFill} onSaid={() => {}} onField={() => {}} onSilent={onSilent} />
    </View>
  );
}

const st = StyleSheet.create({ page: { borderRadius: 14, overflow: "hidden", backgroundColor: color.codeCard } });
