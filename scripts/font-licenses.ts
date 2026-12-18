import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { Plugin } from "vite";

const resolve = createRequire(import.meta.url).resolve;

// Maple Mono CN uses the same OFL as Maple Mono. Its web packaging has a separate MIT notice.
const licenses = {
  "geist-OFL.txt": "@fontsource-variable/geist",
  "noto-sans-sc-OFL.txt": "@fontsource-variable/noto-sans-sc",
  "maple-mono-OFL.txt": "@fontsource/maple-mono",
  "maple-mono-cn-packaging-MIT.txt": "@mogeko/maple-mono-cn",
};

export function fontLicenses(): Plugin {
  return {
    name: "rebaseraven-font-licenses",
    apply: "build",
    async generateBundle() {
      for (const [name, dependency] of Object.entries(licenses)) {
        const source = await readFile(resolve(`${dependency}/LICENSE`));
        this.emitFile({ type: "asset", fileName: `licenses/${name}`, source });
      }
    },
  };
}
