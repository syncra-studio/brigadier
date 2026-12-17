// The WidgetKit Live Activity extension, which Expo has no option for: at prebuild, enables Live Activities and the
// brigadier:// URL scheme in the main app's Info.plist and adds a target BrigadierLiveActivity
// (sh.brigadier.mobile.LiveActivity) built from modules/notify/ios/LiveActivity* and theme.css tokens.
const fs = require("node:fs");
const path = require("node:path");
const { withBaseMod, withDangerousMod, withInfoPlist, withXcodeProject } = require("expo/config-plugins");

const NAME = "BrigadierLiveActivity";
const SOURCES = ["LiveActivityAttributes.swift", "LiveActivityTheme.swift", "LiveActivityBundle.swift", "LiveActivityViews.swift"];
const PLIST_NAME = `${NAME}-Info.plist`;
const ENTITLEMENTS_NAME = `${NAME}.entitlements`;
const FILES = [...SOURCES, PLIST_NAME, ENTITLEMENTS_NAME];
const HASH = String.fromCharCode(35);

const THEME_KEYS = [
  "background",
  "ground",
  "card",
  "foreground",
  "chatTitle",
  "mutedForeground",
  "faintForeground",
  "link",
  "warning",
  "warningWash",
  "groupYellow",
  "destructive",
  "destructiveWash",
  "success",
  "successWash",
  "border",
  "fill",
  "tileInk",
];

// The App Group the app keeps each project's logo in for the card (src/lists/logos.ts): group.<the app's bundle id>.
const appGroup = (config) => `group.${config.ios.bundleIdentifier}`;

const INFO = (group) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleDevelopmentRegion</key><string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key><string>Brigadier</string>
  <key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key><string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key><string>$(MARKETING_VERSION)</string>
  <key>CFBundleVersion</key><string>$(CURRENT_PROJECT_VERSION)</string>
  <key>BrigadierAppGroup</key><string>${group}</string>
  <key>NSExtension</key><dict>
    <key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string>
  </dict>
</dict></plist>
`;

function toSwiftColor(value) {
  const s = value.trim();
  if (s.startsWith(HASH)) {
    let hex = s.slice(1);
    if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join("");
    if (hex.length === 6) hex += "ff";
    const [r, g, b, a] = [0, 2, 4, 6].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4));
    return `Color(.sRGB, red: ${r}, green: ${g}, blue: ${b}, opacity: ${a})`;
  }
  const open = s.indexOf("(");
  if (open > 0 && s.endsWith(")")) {
    const nums = s.slice(open + 1, -1).split(/[,\s/]+/).filter(Boolean).map(Number);
    const [r, g, b] = [0, 1, 2].map((i) => (nums[i] / 255).toFixed(4));
    const a = (nums[3] ?? 1).toFixed(4);
    return `Color(.sRGB, red: ${r}, green: ${g}, blue: ${b}, opacity: ${a})`;
  }
  throw new Error(`live-activity.js: unsupported color token: ${s}`);
}

function buildThemeSwift(projectRoot) {
  const themeCss = fs.readFileSync(path.join(projectRoot, "../app/ui/src/theme.css"), "utf8");
  const { color } = require("../theme-css").values(themeCss);
  const lines = THEME_KEYS.map((key) => `    static let ${key} = ${toSwiftColor(color[key])}`);
  const tileKeys = Object.keys(color).filter((key) => key.startsWith("tile") && key !== "tileInk");
  const tileEntries = tileKeys.map((key) => `        ${toSwiftColor(color[key])},`);
  return [
    "import SwiftUI",
    "",
    "enum LiveActivityTheme {",
    ...lines,
    "    static let tiles: [Color] = [",
    ...tileEntries,
    "    ]",
    "}",
    "",
  ].join("\n");
}

module.exports = function withLiveActivity(config) {
  config = withInfoPlist(config, (c) => {
    c.modResults.NSSupportsLiveActivities = true;
    c.modResults.NSSupportsLiveActivitiesFrequentUpdates = true;
    c.modResults.BrigadierAppGroup = appGroup(c);
    const types = Array.isArray(c.modResults.CFBundleURLTypes) ? c.modResults.CFBundleURLTypes : [];
    const hasScheme = types.some((entry) => Array.isArray(entry.CFBundleURLSchemes) && entry.CFBundleURLSchemes.includes("brigadier"));
    if (!hasScheme) {
      types.push({ CFBundleURLSchemes: ["brigadier"] });
    }
    c.modResults.CFBundleURLTypes = types;
    return c;
  });

  config = withDangerousMod(config, [
    "ios",
    (c) => {
      const from = path.join(c.modRequest.projectRoot, "modules/notify/ios");
      const to = path.join(c.modRequest.platformProjectRoot, NAME);
      fs.mkdirSync(to, { recursive: true });
      fs.copyFileSync(path.join(from, "LiveActivityAttributes.swift"), path.join(to, "LiveActivityAttributes.swift"));
      fs.copyFileSync(path.join(from, "LiveActivity/LiveActivityBundle.swift"), path.join(to, "LiveActivityBundle.swift"));
      fs.copyFileSync(path.join(from, "LiveActivity/LiveActivityViews.swift"), path.join(to, "LiveActivityViews.swift"));
      fs.writeFileSync(path.join(to, "LiveActivityTheme.swift"), buildThemeSwift(c.modRequest.projectRoot));
      fs.writeFileSync(path.join(to, PLIST_NAME), INFO(appGroup(c)));
      fs.writeFileSync(
        path.join(to, ENTITLEMENTS_NAME),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.application-groups</key><array><string>${appGroup(c)}</string></array>
</dict></plist>
`,
      );
      return c;
    },
  ]);

  config = withXcodeProject(config, (c) => {
    const project = c.modResults;
    let target = project.pbxTargetByName(NAME);
    if (!target) {
      const objects = project.hash.project.objects;
      objects.PBXTargetDependency ??= {};
      objects.PBXContainerItemProxy ??= {};

      const group = project.addPbxGroup(FILES, NAME, NAME);
      project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
      target = project.addTarget(NAME, "app_extension", NAME, `${c.ios.bundleIdentifier}.LiveActivity`);
      project.addBuildPhase(SOURCES, "PBXSourcesBuildPhase", "Sources", target.uuid);
      project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
      project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
      project.addTargetAttribute("DevelopmentTeam", c.ios.appleTeamId, target);
    }

    const configs = project.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configs)) {
      const settings = configs[key].buildSettings;
      if (!settings || settings.PRODUCT_NAME !== `"${NAME}"`) continue;
      Object.assign(settings, {
        APPLICATION_EXTENSION_API_ONLY: "YES",
        CODE_SIGN_ENTITLEMENTS: `${NAME}/${ENTITLEMENTS_NAME}`,
        CODE_SIGN_STYLE: "Automatic",
        CURRENT_PROJECT_VERSION: c.ios.buildNumber,
        DEVELOPMENT_TEAM: c.ios.appleTeamId,
        GENERATE_INFOPLIST_FILE: "NO",
        INFOPLIST_FILE: `${NAME}/${PLIST_NAME}`,
        IPHONEOS_DEPLOYMENT_TARGET: "16.4",
        MARKETING_VERSION: c.version,
        SKIP_INSTALL: "YES",
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: c.ios.supportsTablet ? '"1,2"' : '"1"',
      });
    }
    return c;
  });

  // Clean up any empty duplicate Copy Files phase added when xcode's addTarget creates a second app_extension.
  return withBaseMod(config, {
    platform: "ios",
    mod: "xcodeproj",
    isProvider: false,
    async action(c) {
      c = await c.modRequest.nextMod(c);
      const copySection = c.modResults.hash.project.objects.PBXCopyFilesBuildPhase ?? {};
      const firstTarget = c.modResults.getFirstTarget().firstTarget;
      for (const key of Object.keys(copySection)) {
        if (key.endsWith("_comment")) continue;
        const phase = copySection[key];
        if (phase && Array.isArray(phase.files) && phase.files.length === 0) {
          delete copySection[key];
          delete copySection[`${key}_comment`];
          firstTarget.buildPhases = firstTarget.buildPhases.filter((p) => p.value !== key);
        }
      }
      return c;
    },
  });
};
