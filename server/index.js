#!/usr/bin/env node
// AE MCP — MCP server điều khiển Adobe After Effects trên macOS qua AppleScript (DoScriptFile).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME = fs.readFileSync(path.join(HERE, "runtime.jsx"), "utf8");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "ae-mcp-"));
const L = (v) => JSON.stringify(v); // nhúng giá trị JS thành literal ExtendScript an toàn

// ---------- Tìm After Effects ----------
function findAeApp() {
  if (process.env.AE_APP_NAME && process.env.AE_APP_NAME.trim()) return process.env.AE_APP_NAME.trim();
  const dirs = fs.readdirSync("/Applications").filter((d) => /^Adobe After Effects/.test(d)).sort();
  for (const d of dirs.reverse()) {
    const full = path.join("/Applications", d);
    if (d.endsWith(".app")) return d.replace(/\.app$/, "");
    try {
      const app = fs.readdirSync(full).find((f) => /^Adobe After Effects.*\.app$/.test(f));
      if (app) return app.replace(/\.app$/, "");
    } catch {}
  }
  throw new Error("Không tìm thấy Adobe After Effects trong /Applications. Hãy điền tên app trong phần cài đặt của extension.");
}

// ---------- Chạy ExtendScript trong AE ----------
let counter = 0;
async function runJsx(body, { undoName = "Claude MCP" } = {}) {
  const id = `${Date.now()}-${counter++}`;
  const jsxPath = path.join(WORK, `cmd-${id}.jsx`);
  const outPath = path.join(WORK, `out-${id}.json`);
  const script = `${RUNTIME}
(function () {
  var __res;
  try {
    app.beginUndoGroup(${L(undoName)});
    __res = { ok: true, result: (function () {
${body}
    })() };
  } catch (e) {
    __res = { ok: false, error: e.toString(), line: e.line };
  } finally {
    try { app.endUndoGroup(); } catch (e2) {}
  }
  var __f = new File(${L(outPath)});
  __f.encoding = "UTF-8";
  __f.open("w"); __f.write(__aeJson(__res)); __f.close();
})();
`;
  fs.writeFileSync(jsxPath, script, "utf8");
  if (process.env.AE_DRY_RUN) { new Function(script); return { dryRun: true, jsx: jsxPath }; }
  const appName = findAeApp();
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  try {
    await run("osascript", ["-e", `tell application "${esc(appName)}" to DoScriptFile "${esc(jsxPath)}"`], {
      timeout: Number(process.env.AE_TIMEOUT_MS || 120000),
    });
  } catch (e) {
    throw new Error(
      `Không gửi được lệnh sang ${appName}: ${e.stderr || e.message}\n` +
        `Kiểm tra: After Effects đang mở; macOS đã cho phép Claude điều khiển After Effects ` +
        `(System Settings → Privacy & Security → Automation); không có hộp thoại nào đang chặn trong AE.`
    );
  }
  if (!fs.existsSync(outPath)) {
    throw new Error(
      "After Effects chạy script nhưng không ghi được kết quả. Bật: Settings → Scripting & Expressions → " +
        "“Allow Scripts to Write Files and Access Network”."
    );
  }
  const res = JSON.parse(fs.readFileSync(outPath, "utf8"));
  try { fs.unlinkSync(jsxPath); fs.unlinkSync(outPath); } catch {}
  if (!res.ok) throw new Error(`Lỗi ExtendScript${res.line ? ` (dòng ${res.line})` : ""}: ${res.error}`);
  return res.result;
}

const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e.message || e) }] });
const tool = (fn) => async (args) => { try { return await fn(args); } catch (e) { return fail(e); } };

const server = new McpServer({ name: "after-effects", version: "1.0.0" });

const compArg = z.string().optional().describe("Tên comp. Bỏ trống = comp đang mở.");
const layerArg = z.union([z.string(), z.number()]).describe("Tên layer hoặc index (bắt đầu từ 1).");
const vec = z.union([z.number(), z.array(z.number())]);

// 1. Đọc project
server.tool(
  "ae_get_project_info",
  "Xem project After Effects đang mở: tên file, danh sách comp (kích thước, fps, thời lượng), layer của từng comp và comp/layer đang chọn. Nên gọi đầu tiên.",
  { includeLayers: z.boolean().default(true) },
  tool(async ({ includeLayers }) =>
    text(
      await runJsx(`
  var p = app.project, comps = [];
  for (var i = 1; i <= p.numItems; i++) {
    var it = p.item(i);
    if (!(it instanceof CompItem)) continue;
    var c = { name: it.name, width: it.width, height: it.height, fps: it.frameRate, duration: it.duration, numLayers: it.numLayers };
    if (${L(includeLayers)}) { c.layers = []; for (var j = 1; j <= it.numLayers; j++) c.layers.push(layerInfo(it.layer(j))); }
    comps.push(c);
  }
  var a = p.activeItem, sel = [];
  if (a && a instanceof CompItem) for (var k = 0; k < a.selectedLayers.length; k++) sel.push(a.selectedLayers[k].name);
  return { file: p.file ? p.file.fsName : "(chưa lưu)", aeVersion: app.version, comps: comps,
           activeComp: (a && a instanceof CompItem) ? a.name : null, selectedLayers: sel };
`)
    )
  )
);

// 2. Tạo comp
server.tool(
  "ae_create_comp",
  "Tạo composition mới và mở nó trong viewer.",
  {
    name: z.string(),
    width: z.number().int().default(1920),
    height: z.number().int().default(1080),
    duration: z.number().default(10).describe("giây"),
    fps: z.number().default(30),
    bgColor: z.string().default("#000000"),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = app.project.items.addComp(${L(a.name)}, ${a.width}, ${a.height}, 1, ${a.duration}, ${a.fps});
  c.bgColor = rgb(${L(a.bgColor)});
  c.openInViewer();
  return { created: c.name };
`)
    )
  )
);

// 3. Text layer
server.tool(
  "ae_add_text_layer",
  "Thêm text layer. font phải là PostScript name (vd 'Montserrat-Bold'); bỏ trống để dùng font mặc định.",
  {
    comp: compArg,
    text: z.string(),
    name: z.string().optional(),
    font: z.string().optional(),
    fontSize: z.number().default(100),
    color: z.string().default("#FFFFFF"),
    justify: z.enum(["left", "center", "right"]).default("center"),
    position: z.array(z.number()).optional().describe("[x,y] pixel; bỏ trống = giữa comp"),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)});
  var l = c.layers.addText(${L(a.text)});
  ${a.name ? `l.name = ${L(a.name)};` : ""}
  var tp = l.property("ADBE Text Properties").property("ADBE Text Document");
  var d = tp.value;
  d.resetCharStyle(); d.fontSize = ${a.fontSize}; d.fillColor = rgb(${L(a.color)}); d.applyFill = true;
  ${a.font ? `d.font = ${L(a.font)};` : ""}
  d.justification = ${{ left: "ParagraphJustification.LEFT_JUSTIFY", center: "ParagraphJustification.CENTER_JUSTIFY", right: "ParagraphJustification.RIGHT_JUSTIFY" }[a.justify]};
  tp.setValue(d);
  l.property("ADBE Transform Group").property("ADBE Position").setValue(${a.position ? L(a.position) : "[c.width/2, c.height/2]"});
  return layerInfo(l);
`)
    )
  )
);

// 4. Shape layer
server.tool(
  "ae_add_shape_layer",
  "Thêm shape layer hình chữ nhật hoặc ellipse, có fill và (tuỳ chọn) stroke.",
  {
    comp: compArg,
    shape: z.enum(["rect", "ellipse"]).default("rect"),
    name: z.string().optional(),
    size: z.array(z.number()).default([400, 400]),
    roundness: z.number().default(0),
    fill: z.string().optional().default("#FFFFFF"),
    stroke: z.string().optional(),
    strokeWidth: z.number().default(4),
    position: z.array(z.number()).optional(),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)});
  var l = c.layers.addShape();
  ${a.name ? `l.name = ${L(a.name)};` : ""}
  l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
  function __grp() { return l.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group"); }
  __grp().addProperty(${L(a.shape === "ellipse" ? "ADBE Vector Shape - Ellipse" : "ADBE Vector Shape - Rect")});
  ${a.stroke ? `__grp().addProperty("ADBE Vector Graphic - Stroke");` : ""}
  ${a.fill ? `__grp().addProperty("ADBE Vector Graphic - Fill");` : ""}
  var v = l.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group");
  var s = v.property(1);
  ${a.shape === "ellipse"
    ? `s.property("ADBE Vector Ellipse Size").setValue(${L(a.size)});`
    : `s.property("ADBE Vector Rect Size").setValue(${L(a.size)}); s.property("ADBE Vector Rect Roundness").setValue(${a.roundness});`}
  ${a.fill ? `v.property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue(rgb(${L(a.fill)}));` : ""}
  ${a.stroke ? `var st = v.property("ADBE Vector Graphic - Stroke"); st.property("ADBE Vector Stroke Color").setValue(rgb(${L(a.stroke)})); st.property("ADBE Vector Stroke Width").setValue(${a.strokeWidth});` : ""}
  l.property("ADBE Transform Group").property("ADBE Position").setValue(${a.position ? L(a.position) : "[c.width/2, c.height/2]"});
  return layerInfo(l);
`)
    )
  )
);

// 5. Solid / Null / Camera / Light
server.tool(
  "ae_add_layer",
  "Thêm solid, null, adjustment layer, camera hoặc light.",
  {
    comp: compArg,
    kind: z.enum(["solid", "null", "adjustment", "camera", "light"]),
    name: z.string().optional(),
    color: z.string().default("#808080").describe("cho solid"),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l;
  var k = ${L(a.kind)};
  if (k === "solid" || k === "adjustment") {
    l = c.layers.addSolid(rgb(${L(a.color)}), ${L(a.name || (a.kind === "solid" ? "Solid" : "Adjustment"))}, c.width, c.height, 1);
    if (k === "adjustment") l.adjustmentLayer = true;
  } else if (k === "null") l = c.layers.addNull();
  else if (k === "camera") l = c.layers.addCamera(${L(a.name || "Camera")}, [c.width/2, c.height/2]);
  else l = c.layers.addLight(${L(a.name || "Light")}, [c.width/2, c.height/2]);
  ${a.name ? `l.name = ${L(a.name)};` : ""}
  return layerInfo(l);
`)
    )
  )
);

// 6. Keyframes
server.tool(
  "ae_set_keyframes",
  "Đặt keyframe cho một property. propertyPath là chuỗi tên/matchName từ layer xuống, vd ['Transform','Position'], ['Transform','Opacity'], ['Effects','Gaussian Blur','Blurriness']. easing: linear | easy (easy ease) | easeIn | easeOut. influence (0–100) chỉnh độ mượt, mặc định 33 như F9; tăng lên 70–90 cho kiểu ease mạnh.",
  {
    comp: compArg,
    layer: layerArg,
    propertyPath: z.array(z.string()),
    keyframes: z.array(z.object({ time: z.number().describe("giây"), value: vec })),
    easing: z.enum(["linear", "easy", "easeIn", "easeOut"]).default("easy"),
    influence: z.number().min(0.1).max(100).default(33.33),
    clearExisting: z.boolean().default(false),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var p = findProp(l, ${L(a.propertyPath)});
  if (${L(a.clearExisting)}) while (p.numKeys > 0) p.removeKey(1);
  var kfs = ${L(a.keyframes)}, mode = ${L(a.easing)}, inf = ${a.influence};
  for (var i = 0; i < kfs.length; i++) p.setValueAtTime(kfs[i].time, kfs[i].value);
  for (var i = 0; i < kfs.length; i++) {
    var idx = p.nearestKeyIndex(kfs[i].time);
    if (mode === "linear") { p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.LINEAR); continue; }
    var dims = 1;
    var t = p.propertyValueType;
    if (t === PropertyValueType.TwoD) dims = 2; else if (t === PropertyValueType.ThreeD) dims = 3;
    var easeOn = new KeyframeEase(0, inf), lin = new KeyframeEase(0, 0.1);
    var inE = [], outE = [];
    for (var d = 0; d < dims; d++) {
      inE.push(mode === "easeOut" ? lin : easeOn);
      outE.push(mode === "easeIn" ? lin : easeOn);
    }
    p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.BEZIER);
    p.setTemporalEaseAtKey(idx, inE, outE);
  }
  return { property: p.name, numKeys: p.numKeys };
`)
    )
  )
);

// 7. Expression
server.tool(
  "ae_set_expression",
  "Gán (hoặc xoá, khi expression rỗng) expression cho một property.",
  { comp: compArg, layer: layerArg, propertyPath: z.array(z.string()), expression: z.string() },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var p = findProp(l, ${L(a.propertyPath)});
  p.expression = ${L(a.expression)};
  return { property: p.name, expressionEnabled: p.expressionEnabled, error: p.expressionError || null };
`)
    )
  )
);

// 8. Effect
server.tool(
  "ae_add_effect",
  "Thêm effect vào layer (tên hiển thị hoặc matchName, vd 'Gaussian Blur' / 'ADBE Gaussian Blur 2', 'Glow', 'Fill'). params: {tên tham số: giá trị}, màu dạng '#RRGGBB'.",
  {
    comp: compArg,
    layer: layerArg,
    effect: z.string(),
    params: z.record(z.union([z.number(), z.string(), z.boolean(), z.array(z.number())])).optional(),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var fx = l.property("ADBE Effect Parade").addProperty(${L(a.effect)});
  var ps = ${L(a.params || {})}, set = [];
  for (var k in ps) {
    var v = ps[k];
    if (typeof v === "string" && v.charAt(0) === "#") v = rgb(v);
    if (typeof v === "boolean") v = v ? 1 : 0;
    fx.property(k).setValue(v); set.push(k);
  }
  var names = [];
  for (var i = 1; i <= fx.numProperties; i++) names.push(fx.property(i).name);
  return { effect: fx.name, set: set, availableParams: names };
`)
    )
  )
);

// 9. Chỉnh layer
server.tool(
  "ae_modify_layer",
  "Đổi các thuộc tính cơ bản của layer: tên, in/out point, start time, parent, 3D, blend mode, đổi text, enabled.",
  {
    comp: compArg,
    layer: layerArg,
    newName: z.string().optional(),
    inPoint: z.number().optional(),
    outPoint: z.number().optional(),
    startTime: z.number().optional(),
    parent: z.union([z.string(), z.number(), z.null()]).optional().describe("null để bỏ parent"),
    threeD: z.boolean().optional(),
    enabled: z.boolean().optional(),
    text: z.string().optional(),
    blendMode: z.string().optional().describe("vd ADD, SCREEN, MULTIPLY, OVERLAY"),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  ${a.startTime !== undefined ? `l.startTime = ${a.startTime};` : ""}
  ${a.inPoint !== undefined ? `l.inPoint = ${a.inPoint};` : ""}
  ${a.outPoint !== undefined ? `l.outPoint = ${a.outPoint};` : ""}
  ${a.parent !== undefined ? (a.parent === null ? `l.parent = null;` : `l.parent = findLayer(c, ${L(a.parent)});`) : ""}
  ${a.threeD !== undefined ? `l.threeDLayer = ${L(a.threeD)};` : ""}
  ${a.enabled !== undefined ? `l.enabled = ${L(a.enabled)};` : ""}
  ${a.blendMode ? `l.blendingMode = BlendingMode[${L(a.blendMode.toUpperCase())}];` : ""}
  ${a.text !== undefined ? `var tp = l.property("ADBE Text Properties").property("ADBE Text Document"); var d = tp.value; d.text = ${L(a.text)}; tp.setValue(d);` : ""}
  ${a.newName ? `l.name = ${L(a.newName)};` : ""}
  return layerInfo(l);
`)
    )
  )
);

// 10. Xem trước frame
server.tool(
  "ae_preview_frame",
  "Render một frame của comp thành ảnh PNG và trả về để Claude xem kết quả (dùng sau khi dựng/animate để tự kiểm tra).",
  { comp: compArg, time: z.number().default(0).describe("giây"), maxSize: z.number().int().default(1280) },
  tool(async (a) => {
    const png = path.join(WORK, `frame-${Date.now()}.png`);
    await runJsx(`
  var c = findComp(${L(a.comp)});
  c.saveFrameToPng(${a.time}, new File(${L(png)}));
  return true;
`);
    for (let i = 0; i < 100 && !(fs.existsSync(png) && fs.statSync(png).size > 0); i++) await new Promise((r) => setTimeout(r, 200));
    if (!fs.existsSync(png)) throw new Error("AE không xuất được frame (cần AE 2022 trở lên).");
    await new Promise((r) => setTimeout(r, 300));
    try { await run("sips", ["-Z", String(a.maxSize), png]); } catch {}
    const data = fs.readFileSync(png).toString("base64");
    fs.unlinkSync(png);
    return { content: [{ type: "image", data, mimeType: "image/png" }, { type: "text", text: `Frame tại ${a.time}s` }] };
  })
);

// 11. Render queue
server.tool(
  "ae_render",
  "Đưa comp vào Render Queue và render ra file (dùng output module template có sẵn, vd 'H.264 - Match Render Settings - 15 Mbps', 'High Quality'). Lệnh chặn AE tới khi render xong.",
  {
    comp: compArg,
    outputPath: z.string().describe("Đường dẫn file đầu ra, vd ~/Movies/out.mp4"),
    outputModuleTemplate: z.string().optional(),
  },
  tool(async (a) => {
    const out = a.outputPath.replace(/^~/, os.homedir());
    return text(
      await runJsx(`
  var c = findComp(${L(a.comp)});
  var rq = app.project.renderQueue.items.add(c);
  var om = rq.outputModule(1);
  ${a.outputModuleTemplate ? `om.applyTemplate(${L(a.outputModuleTemplate)});` : ""}
  om.file = new File(${L(out)});
  app.project.renderQueue.render();
  return { rendered: om.file.fsName };
`)
    );
  })
);

// 12. Script tuỳ ý
server.tool(
  "ae_run_jsx",
  "Chạy ExtendScript (ES3) tuỳ ý trong After Effects cho mọi việc các tool khác chưa làm được. Code là thân một function: dùng `return` để trả giá trị (sẽ được chuyển thành JSON). Có sẵn helper: findComp(name), findLayer(comp, nameOrIndex), findProp(layer, [path]), rgb('#hex'), layerInfo(layer). Toàn bộ nằm trong một undo group nên người dùng có thể Cmd+Z.",
  { code: z.string(), undoName: z.string().optional() },
  tool(async ({ code, undoName }) => text(await runJsx(code, { undoName: undoName || "Claude MCP script" })))
);

await server.connect(new StdioServerTransport());
