import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const t = new StdioClientTransport({ command: "node", args: [new URL("../server/index.js", import.meta.url).pathname], env: { ...process.env, AE_DRY_RUN: "1" } });
const c = new Client({ name: "t", version: "1" }); await c.connect(t);
const { tools } = await c.listTools(); console.log(tools.map(x => x.name).join(", "));
const calls = [
 ["ae_get_project_info", {}],
 ["ae_create_comp", { name: "Tết \"2027\"" }],
 ["ae_add_text_layer", { text: "Chúc mừng\nnăm mới", font: "Montserrat-Bold" }],
 ["ae_add_shape_layer", { shape: "ellipse", stroke: "#ff0000" }],
 ["ae_add_shape_layer", { fill: "#00ff00", roundness: 20 }],
 ["ae_add_layer", { kind: "adjustment" }],
 ["ae_set_keyframes", { layer: 1, propertyPath: ["Transform","Position"], keyframes: [{time:0,value:[0,0]},{time:1,value:[960,540]}], easing: "easeOut", influence: 80 }],
 ["ae_set_expression", { layer: "Text", propertyPath: ["Transform","Rotation"], expression: "wiggle(2,10)" }],
 ["ae_add_effect", { layer: 1, effect: "Gaussian Blur", params: { Blurriness: 20 } }],
 ["ae_modify_layer", { layer: 1, parent: null, text: "hi", blendMode: "add" }],
 ["ae_render", { outputPath: "~/Movies/a.mp4" }],
 ["ae_run_jsx", { code: "return app.version;" }],
];
for (const [n, a] of calls) { const r = await c.callTool({ name: n, arguments: a }); console.log(n, r.isError ? "ERR " + r.content[0].text : "ok"); }
process.exit(0);
