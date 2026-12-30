// Build panel/src → panel/dist/panel.js (một file, chạy trong Chromium + Node của CEP).
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: [path.join(root, "panel/src/main.js")],
  outfile: path.join(root, "panel/dist/panel.js"),
  bundle: true,
  format: "iife",
  platform: "browser", // dùng bản browser của @anthropic-ai/sdk (fetch)
  target: ["chrome88"], // CEP 11 (AE 2022)
  // Module Node lấy từ require() của CEP lúc chạy (--enable-nodejs --mixed-context)
  external: ["fs", "os", "path", "child_process", "http", "https", "crypto", "url", "util", "events", "stream", "zlib", "assert", "buffer", "dns", "net"],
  loader: { ".jsx": "text" },
  legalComments: "none",
  logLevel: "warning",
});
console.log("Đã build panel/dist/panel.js");
