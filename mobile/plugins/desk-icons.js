// The desktop's own icons for iOS's own menus and bar buttons [phone-polish D44], which take only images: at prebuild,
// each icon in app/ui/src/icons (and landing/icons.tsx) is written as a template SVG into the app's asset catalog
// (Images.xcassets/Desk/<Name>), drawn as the desktop draws it. src/desk.tsx names them.
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod } = require("expo/config-plugins");

const UI = path.join(__dirname, "../../app/ui/src");
const KEBAB = { fillRule: "fill-rule", clipRule: "clip-rule", strokeWidth: "stroke-width", strokeLinecap: "stroke-linecap", strokeLinejoin: "stroke-linejoin", strokeMiterlimit: "stroke-miterlimit", strokeDasharray: "stroke-dasharray", fillOpacity: "fill-opacity", strokeOpacity: "stroke-opacity", clipPath: "clip-path" };
// A template image keeps only its alpha: any ink does, the desktop's own foreground here.
const INK = require("../theme-css").values(fs.readFileSync(path.join(UI, "theme.css"), "utf8")).color.foreground;
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));

/** Each icon's SVG by its name; the first file's wins, as index.tsx's own export does. */
function icons() {
  const dir = path.join(UI, "icons");
  const files = [...fs.readdirSync(dir).filter((f) => f.endsWith(".tsx")).sort().map((f) => path.join(dir, f)), path.join(UI, "landing/icons.tsx")];
  const out = new Map();
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    for (const [, name, jsx] of src.matchAll(/export function (\w+)\([^)]*\)\s*\{\s*return \(\s*(<svg[\s\S]*?<\/svg>)\s*\);\s*\}/g)) {
      let svg = jsx
        .replace(/\s*\{\.\.\.props\}/g, "")
        .replace(/\s+aria-hidden(=\{?"?true"?\}?)?/g, "")
        .replace(/\s+className="[^"]*"/g, "")
        .replace(/=\{(-?[\d.]+)\}/g, '="$1"')
        .replace(/=\{"([^"]*)"\}/g, '="$1"')
        // A path shared by name in the same file (const SHIELD = "…").
        .replace(/=\{([A-Z_]+)\}/g, (whole, id) => {
          const found = new RegExp(`const ${id} =\\s*"([^"]*)"`).exec(src);
          return found ? `="${found[1]}"` : whole;
        });
      // Drawn from values the file computes: not one an image can hold.
      if (svg.includes("{") || out.has(name)) continue;
      for (const [from, to] of Object.entries(KEBAB)) svg = svg.replaceAll(` ${from}=`, ` ${to}=`);
      svg = svg.replaceAll('"1em"', '"24"').replaceAll("currentColor", INK).replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
      out.set(name, svg);
    }
  }
  out.set("Team", team());
  return out;
}

/** The Workers tab's glyph (worker-glyphs.tsx TeamGlyph), drawn from its shapes list: the one glyphFor("workers") picks. */
function team() {
  const src = fs.readFileSync(path.join(UI, "icons/worker-glyphs.tsx"), "utf8");
  const shapes = [...src.matchAll(/^\s+"(M[^"]+)",$/gm)];
  let hash = 0;
  for (const char of "workers") hash = (hash * 31 + char.codePointAt(0)) % 2147483647;
  const [, d] = shapes[hash % shapes.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 16 16" fill="${INK}"><path d="${d}" fill-rule="evenodd"/></svg>`;
}

module.exports = (config) =>
  withDangerousMod(config, [
    "ios",
    (config) => {
      const catalog = path.join(config.modRequest.platformProjectRoot, config.modRequest.projectName, "Images.xcassets", "Desk");
      fs.rmSync(catalog, { recursive: true, force: true });
      fs.mkdirSync(catalog, { recursive: true });
      json(path.join(catalog, "Contents.json"), { info: { author: "xcode", version: 1 }, properties: { "provides-namespace": true } });
      for (const [name, svg] of icons()) {
        const set = path.join(catalog, `${name}.imageset`);
        fs.mkdirSync(set);
        fs.writeFileSync(path.join(set, `${name}.svg`), svg);
        json(path.join(set, "Contents.json"), { images: [{ filename: `${name}.svg`, idiom: "universal" }], info: { author: "xcode", version: 1 }, properties: { "preserves-vector-representation": true, "template-rendering-intent": "template" } });
      }
      return config;
    },
  ]);
