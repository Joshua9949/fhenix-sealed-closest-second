import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "fs";

mkdirSync("web/dist", { recursive: true });
copyFileSync("web/index.html", "web/dist/index.html");

await build({
  entryPoints: ["web/main.ts"],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  outfile: "web/dist/main.js",
  loader: { ".wasm": "file" },
  logLevel: "info",
});
console.log("Built web/dist/ (serve statically, e.g. npx serve web/dist)");
