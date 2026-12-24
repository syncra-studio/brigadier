// A setup or suggestion card's icon and colour, as the desktop's offer/look.tsx: the ones its feature has in Settings and the sidebar.
import type { ComponentType } from "react";
import { Image, type ImageSourcePropType, StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { BRAND_MARKS, brandOf } from "../../../../app/shared/brands";
import type { Offer } from "../../../../app/shared/offer";
import { Cursor, Globe, Grid, type IconProps, Lightbulb, Mcp, Moon, Phone, Plug, ToolsSkills } from "../../../../app/ui/src/icons";
import { Mic } from "../../../../app/ui/src/icons/browser";
import { ClockFilled, PluginFilled, StickyNoteFilled } from "../../../../app/ui/src/icons/pins";
import { PullRequestOpen } from "../../../../app/ui/src/icons/source";
import { Sparkle } from "../../../../app/ui/src/icons/thread";
import { COMMAND_TONES } from "../../compose/KindIcons";
import { fromBase64 } from "../../link";
import { LogoImage } from "../../lists/rows";
import { color, radius } from "../../theme";

/** The text size from which nothing shares a card's line but its two buttons. */
export const LARGE = 1.35;

type Look = [icon: ComponentType<IconProps>, tone: string];
const BROWSER: Look = [Globe, color.groupBlue!];
const LOOKS: Record<string, Look> = {
  computer: [Cursor, color.groupBlue!],
  sim: [Phone, color.groupGreen!],
  dictation: [Mic, color.groupPink!],
  mockups: [Grid, color.groupPink!],
  phone: [Plug, color.groupTeal!],
  browser: BROWSER,
  "browser-links": BROWSER,
  "browser-local": BROWSER,
  "browser-import": BROWSER,
  pin: BROWSER,
  peek: BROWSER,
  extension: [PluginFilled, color.groupPurple!],
  schedule: [ClockFilled, color.groupTeal!],
  note: [StickyNoteFilled, color.groupYellow!],
  folder: [PullRequestOpen, color.groupPink!],
  awake: [Lightbulb, color.groupGrey!],
  overnight: [Moon, color.groupGrey!],
};

/** The ones Settings draws as a server, by its maker's own mark. */
const SERVERS: Record<string, string> = { github: "GitHub", gitlab: "GitLab", bitbucket: "Bitbucket", mcp: "", connectors: "" };

/** The catalog's full-colour logos, by catalog id. Metro takes only paths written out. */
const LOGOS: Record<string, ImageSourcePropType> = {
  airtable: require("../../../../app/ui/src/settings/logos/airtable.png"),
  atlassian: require("../../../../app/ui/src/settings/logos/atlassian.png"),
  canva: require("../../../../app/ui/src/settings/logos/canva.png"),
  clickup: require("../../../../app/ui/src/settings/logos/clickup.png"),
  cloudflare: require("../../../../app/ui/src/settings/logos/cloudflare.png"),
  cloudinary: require("../../../../app/ui/src/settings/logos/cloudinary.png"),
  consensus: require("../../../../app/ui/src/settings/logos/consensus.png"),
  datadog: require("../../../../app/ui/src/settings/logos/datadog.png"),
  dropbox: require("../../../../app/ui/src/settings/logos/dropbox.png"),
  exa: require("../../../../app/ui/src/settings/logos/exa.png"),
  figma: require("../../../../app/ui/src/settings/logos/figma.png"),
  "frontend-design": require("../../../../app/ui/src/settings/logos/frontend-design.png"),
  github: require("../../../../app/ui/src/settings/logos/github.png"),
  granola: require("../../../../app/ui/src/settings/logos/granola.png"),
  higgsfield: require("../../../../app/ui/src/settings/logos/higgsfield.png"),
  intercom: require("../../../../app/ui/src/settings/logos/intercom.png"),
  linear: require("../../../../app/ui/src/settings/logos/linear.png"),
  "mcp-builder": require("../../../../app/ui/src/settings/logos/mcp-builder.png"),
  miro: require("../../../../app/ui/src/settings/logos/miro.png"),
  monday: require("../../../../app/ui/src/settings/logos/monday.png"),
  netlify: require("../../../../app/ui/src/settings/logos/netlify.png"),
  notion: require("../../../../app/ui/src/settings/logos/notion.png"),
  paypal: require("../../../../app/ui/src/settings/logos/paypal.png"),
  plaud: require("../../../../app/ui/src/settings/logos/plaud.png"),
  posthog: require("../../../../app/ui/src/settings/logos/posthog.png"),
  "react-best-practices": require("../../../../app/ui/src/settings/logos/react-best-practices.png"),
  sentry: require("../../../../app/ui/src/settings/logos/sentry.png"),
  "skill-creator": require("../../../../app/ui/src/settings/logos/skill-creator.png"),
  slack: require("../../../../app/ui/src/settings/logos/slack.png"),
  stripe: require("../../../../app/ui/src/settings/logos/stripe.png"),
  supabase: require("../../../../app/ui/src/settings/logos/supabase.png"),
  todoist: require("../../../../app/ui/src/settings/logos/todoist.png"),
  vercel: require("../../../../app/ui/src/settings/logos/vercel.png"),
  "web-design-guidelines": require("../../../../app/ui/src/settings/logos/web-design-guidelines.png"),
  "webapp-testing": require("../../../../app/ui/src/settings/logos/webapp-testing.png"),
  webflow: require("../../../../app/ui/src/settings/logos/webflow.png"),
  wix: require("../../../../app/ui/src/settings/logos/wix.png"),
};

const SVG = "data:image/svg+xml;base64,";

/** Its tile; `small`, on a settled card's line. */
export function OfferMark({ offer, small = false }: { offer: Offer; small?: boolean }) {
  const box = small ? s.small : s.tile;
  const glyph = small ? 13 : 19;
  const server = SERVERS[offer.feature];
  const mark = offer.mark ?? (server === undefined ? null : { kind: "server", name: server, detail: "" });
  if (!mark) {
    // One it doesn't know yet gets the sparkle.
    const [Icon, tone] = LOOKS[offer.feature] ?? [Sparkle, color.groupGrey!];
    return <View style={[box, { backgroundColor: tone }]}><Icon width={glyph} height={glyph} color={color.chatTitle} /></View>;
  }
  const bundled = mark.logo && LOGOS[mark.logo];
  // iOS's own image view can't read an SVG.
  if (!bundled && mark.icon?.startsWith(SVG)) return <View style={[box, s.logo]}><LogoImage logo={{ uri: mark.icon, svg: new TextDecoder().decode(fromBase64(mark.icon.slice(SVG.length))) }} size={small ? 16 : 28} /></View>;
  const logo = bundled || (mark.icon && { uri: mark.icon });
  if (logo) return <View style={[box, s.logo, { padding: small ? 2 : 4 }]}><Image source={logo} style={s.image} resizeMode="contain" /></View>;
  const brand = brandOf(mark);
  const skill = mark.kind === "skill";
  const Kind = skill ? ToolsSkills : Mcp;
  return (
    <View style={[box, { backgroundColor: color.fill }]}>
      {brand ? <Svg width={glyph} height={glyph} viewBox="0 0 24 24"><Path d={BRAND_MARKS[brand].path} fill={color.stripForeground} /></Svg> : <Kind width={glyph} height={glyph} color={COMMAND_TONES[skill ? "skill" : "mcp"]} />}
    </View>
  );
}

const s = StyleSheet.create({
  tile: { width: 36, height: 36, borderRadius: radius.control, alignItems: "center", justifyContent: "center" },
  small: { width: 20, height: 20, borderRadius: 5, alignItems: "center", justifyContent: "center" },
  logo: { backgroundColor: color.primary },
  image: { width: "100%", height: "100%" },
});
