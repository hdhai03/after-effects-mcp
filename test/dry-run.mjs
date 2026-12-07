// Dry run: gọi mọi tool với AE_DRY_RUN=1. Server không chạy AE mà chỉ parse JSX sinh ra theo chuẩn ES3 (acorn).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";

const t = new StdioClientTransport({ command: "node", args: [new URL("../server/index.js", import.meta.url).pathname], env: { ...process.env, AE_DRY_RUN: "1" } });
const c = new Client({ name: "t", version: "1" }); await c.connect(t);
const { tools } = await c.listTools();
const names = tools.map((x) => x.name);
console.log(names.join(", "));

const calls = [
 ["ae_get_project_info", {}],
 ["ae_create_comp", { name: "Tết \"2027\"" }],
 ["ae_add_text_layer", { text: "Chúc mừng\nnăm mới", font: "Montserrat-Bold", strokeColor: "#000", tracking: 50, leading: 120 }],
 ["ae_add_shape_layer", { shape: "ellipse", stroke: "#ff0000", fill: "none" }],
 ["ae_add_shape_layer", { fill: "#00ff00", roundness: 20 }],
 ["ae_add_layer", { kind: "adjustment" }],
 ["ae_add_layer", { kind: "light", lightType: "spot" }],
 ["ae_set_keyframes", { layer: 1, propertyPath: ["Transform","Position"], keyframes: [{time:0,value:[0,0]},{time:1,value:[960,540]}], easing: "easeOut", influence: 80 }],
 ["ae_set_keyframes", { layer: 1, propertyPath: ["Effects","Fill","Color"], keyframes: [{time:0,value:"#ff0000"}], easing: "hold" }],
 ["ae_set_property", { layer: 1, properties: [{ propertyPath: ["Scale"], value: [50,50] }, { propertyPath: ["Opacity"], value: 80 }] }],
 ["ae_get_layer_properties", { layer: 1 }],
 ["ae_get_layer_properties", { layer: "Text", propertyPath: ["Effects"], depth: 3 }],
 ["ae_set_expression", { layer: "Text", propertyPath: ["Transform","Rotation"], expression: "wiggle(2,10)" }],
 ["ae_add_effect", { layer: 1, effect: "Gaussian Blur", name: "Blur", params: { Blurriness: 20, "Repeat Edge Pixels": true } }],
 ["ae_modify_layer", { layer: 1, parent: null, text: "hi\nthere", blendMode: "add", locked: true, motionBlur: true }],
 ["ae_layer_action", { layers: [1, "Text"], action: "precompose", newCompName: "Pre" }],
 ["ae_layer_action", { layers: [2], action: "moveAfter", target: 3 }],
 ["ae_layer_action", { layers: ["Solid"], action: "delete" }],
 ["ae_import_file", { path: "~/Desktop/logo.png", fitToComp: true }],
 ["ae_preview_frame", { time: 1 }],
 ["ae_render", { outputPath: "~/Movies/a.mp4", outputModuleTemplate: "High Quality", workAreaOnly: true }],
 ["ae_save_project", {}],
 ["ae_save_project", { path: "~/Desktop/x.aep" }],
 ["ae_run_jsx", { code: "return app.version;" }],
];

let failed = 0;
for (const [n, a] of calls) {
  const r = await c.callTool({ name: n, arguments: a });
  if (r.isError) failed++;
  console.log(n, r.isError ? "ERR " + r.content[0].text : "ok");
}

// Bộ kiểm tra phải bắt được code không phải ES3
const bad = await c.callTool({ name: "ae_run_jsx", arguments: { code: "const x = [1].map((v) => v); return x;" } });
if (!bad.isError) { failed++; console.log("ES3 check: ERR — không bắt được code ES6"); } else console.log("ES3 check ok");

// Mọi tool phải có trong manifest.json và có lệnh gọi mẫu ở trên
const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const mNames = manifest.tools.map((x) => x.name);
const called = new Set(calls.map(([n]) => n));
for (const n of names) {
  if (!mNames.includes(n)) { failed++; console.log(`manifest.json thiếu tool ${n}`); }
  if (!called.has(n)) { failed++; console.log(`test chưa gọi tool ${n}`); }
}
for (const n of mNames) if (!names.includes(n)) { failed++; console.log(`manifest.json có tool không tồn tại: ${n}`); }
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (pkg.version !== manifest.version) { failed++; console.log(`version lệch: package ${pkg.version} ≠ manifest ${manifest.version}`); }

console.log(failed ? `\n${failed} lỗi` : "\nTất cả ok");
process.exit(failed ? 1 : 0);
