import { readFileSync } from "node:fs";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** A drawing's kit goes beside the app's own files as it is: main serves it to each drawing's page (mockupCheck.ts). */
const drawKit: Plugin = {
  name: "draw-kit",
  generateBundle() {
    for (const name of ["kit.css", "kit.js", "live.js"]) this.emitFile({ type: "asset", fileName: `draw/${name}`, source: readFileSync(new URL(`../shared/draw/${name}`, import.meta.url)) });
  },
};

export default defineConfig({ plugins: [react(), tailwindcss(), drawKit] });
