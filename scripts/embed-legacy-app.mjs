/* Build step for Netlify: turns app/index.html into an ES module the function
   bundles, so the Partner Hub page is served only by the function (after the
   session check) and never published as a static file. Output is git-ignored. */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "app", "index.html");
const outDir = path.join(root, "netlify", "generated");
const out = path.join(outDir, "legacy-app.mjs");

const html = readFileSync(src, "utf8");
if (!html.includes("<html")) throw new Error("app/index.html does not look like an HTML page");

mkdirSync(outDir, { recursive: true });
writeFileSync(out, `// GENERATED from app/index.html by scripts/embed-legacy-app.mjs. Do not edit.\nexport default ${JSON.stringify(html)};\n`);
console.log(`Embedded app/index.html (${html.length} chars) -> ${path.relative(root, out)}`);
