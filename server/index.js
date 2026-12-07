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
const PKG = JSON.parse(fs.readFileSync(path.join(HERE, "..", "package.json"), "utf8"));
const L = (v) => JSON.stringify(v); // nhúng giá trị JS thành literal ExtendScript an toàn
const expandHome = (p) => p.replace(/^~(?=$|\/)/, os.homedir());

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
let es3Parse; // chỉ dùng khi dry run: kiểm tra JSX sinh ra là ES3 hợp lệ
async function checkSyntax(script) {
  if (es3Parse === undefined) {
    try { es3Parse = (await import("acorn")).parse; } catch { es3Parse = null; }
  }
  if (es3Parse) es3Parse(script, { ecmaVersion: 3, allowReserved: true });
  else new Function(script);
}

const ES3_HINT =
  "\nGợi ý: ExtendScript là ES3 — không dùng let/const, arrow function, template literal, JSON, " +
  "Array.prototype.map/forEach/indexOf, destructuring, class.";

async function runJsx(body, { undoName = "Claude MCP", timeoutMs } = {}) {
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
  const cleanup = () => { for (const f of [jsxPath, outPath]) try { fs.unlinkSync(f); } catch {} };
  if (process.env.AE_DRY_RUN) {
    try { await checkSyntax(script); } catch (e) { throw new Error(`JSX sinh ra không hợp lệ: ${e.message}`); }
    return { dryRun: true };
  }
  fs.writeFileSync(jsxPath, script, "utf8");
  const appName = findAeApp();
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const ms = timeoutMs || Number(process.env.AE_TIMEOUT_MS || 120000);
  // AppleScript mặc định chỉ chờ Apple Event 120 giây → bọc "with timeout" để lệnh dài (render) không bị cắt.
  const osa =
    `with timeout of ${Math.ceil(ms / 1000) + 5} seconds\n` +
    `tell application "${esc(appName)}" to DoScriptFile "${esc(jsxPath)}"\n` +
    `end timeout`;
  try {
    try {
      await run("osascript", ["-e", osa], { timeout: ms + 10000 });
    } catch (e) {
      throw new Error(
        `Không gửi được lệnh sang ${appName}: ${e.killed ? `quá thời gian ${Math.round(ms / 1000)}s` : e.stderr || e.message}\n` +
          `Kiểm tra: After Effects đang mở; macOS đã cho phép Claude điều khiển After Effects ` +
          `(System Settings → Privacy & Security → Automation); không có hộp thoại nào đang chặn trong AE.`
      );
    }
    if (!fs.existsSync(outPath)) {
      throw new Error(
        "After Effects chạy script nhưng không ghi được kết quả. Bật: Settings → Scripting & Expressions → " +
          "“Allow Scripts to Write Files and Access Network”, và đóng mọi hộp thoại đang mở trong AE."
      );
    }
    const res = JSON.parse(fs.readFileSync(outPath, "utf8"));
    if (!res.ok) {
      const syntax = /SyntaxError|Syntax error|Expected:/i.test(res.error);
      throw new Error(`Lỗi ExtendScript${res.line ? ` (dòng ${res.line})` : ""}: ${res.error}${syntax ? ES3_HINT : ""}`);
    }
    return res.result;
  } finally {
    cleanup();
  }
}

const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e.message || e) }] });
const tool = (fn) => async (args) => { try { return await fn(args); } catch (e) { return fail(e); } };

const server = new McpServer({ name: "after-effects", version: PKG.version });

const compArg = z.string().optional().describe("Tên comp. Bỏ trống = comp đang mở.");
const layerArg = z.union([z.string(), z.number()]).describe("Tên layer hoặc index (bắt đầu từ 1).");
const propPathArg = z
  .array(z.union([z.string(), z.number()]))
  .describe("Đường dẫn property từ layer xuống, tên hoặc matchName, vd ['Transform','Position'], ['Opacity'], ['Effects','Gaussian Blur','Blurriness'].");
const vec = z.union([z.number(), z.array(z.number()), z.string()]).describe("số, mảng số, '#RRGGBB' cho màu, hoặc chuỗi cho Source Text");
const position = z.array(z.number()).min(2).max(3);
const JUSTIFY = { left: "ParagraphJustification.LEFT_JUSTIFY", center: "ParagraphJustification.CENTER_JUSTIFY", right: "ParagraphJustification.RIGHT_JUSTIFY" };
const aeText = (s) => s.replace(/\r\n|\n/g, "\r"); // AE dùng \r để xuống dòng

// 1. Đọc project
server.tool(
  "ae_get_project_info",
  "Xem project After Effects đang mở: tên file, danh sách comp (kích thước, fps, thời lượng), layer của từng comp, footage đã import và comp/layer đang chọn. Nên gọi đầu tiên.",
  { includeLayers: z.boolean().default(true), includeFootage: z.boolean().default(true) },
  tool(async ({ includeLayers, includeFootage }) =>
    text(
      await runJsx(`
  var p = app.project, comps = [], footage = [];
  for (var i = 1; i <= p.numItems; i++) {
    var it = p.item(i);
    if (it instanceof CompItem) {
      var c = { name: it.name, width: it.width, height: it.height, fps: it.frameRate, duration: it.duration, numLayers: it.numLayers };
      if (${L(includeLayers)}) { c.layers = []; for (var j = 1; j <= it.numLayers; j++) c.layers.push(layerInfo(it.layer(j))); }
      comps.push(c);
    } else if (${L(includeFootage)} && it instanceof FootageItem) {
      var f = { name: it.name, width: it.width, height: it.height, duration: it.duration, hasVideo: it.hasVideo, hasAudio: it.hasAudio };
      try { if (it.file) f.file = it.file.fsName; } catch (e) {}
      try { if (it.mainSource instanceof SolidSource) f.solid = true; } catch (e) {}
      footage.push(f);
    }
  }
  var a = p.activeItem, sel = [];
  if (a && a instanceof CompItem) for (var k = 0; k < a.selectedLayers.length; k++) sel.push(a.selectedLayers[k].name);
  return { file: p.file ? p.file.fsName : "(chưa lưu)", aeVersion: app.version, comps: comps, footage: ${L(includeFootage)} ? footage : undefined,
           activeComp: (a && a instanceof CompItem) ? a.name : null, currentTime: (a && a instanceof CompItem) ? a.time : null, selectedLayers: sel };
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
    width: z.number().int().min(4).max(30000).default(1920),
    height: z.number().int().min(4).max(30000).default(1080),
    duration: z.number().positive().default(10).describe("giây"),
    fps: z.number().positive().max(999).default(30),
    bgColor: z.string().default("#000000"),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = app.project.items.addComp(${L(a.name)}, ${a.width}, ${a.height}, 1, ${a.duration}, ${a.fps});
  c.bgColor = rgb(${L(a.bgColor)});
  c.openInViewer();
  return { created: c.name, width: c.width, height: c.height, duration: c.duration, fps: c.frameRate };
`)
    )
  )
);

// 3. Text layer
server.tool(
  "ae_add_text_layer",
  "Thêm text layer. font phải là PostScript name (vd 'Montserrat-Bold'); bỏ trống để dùng font mặc định. Xuống dòng bằng \\n.",
  {
    comp: compArg,
    text: z.string(),
    name: z.string().optional(),
    font: z.string().optional(),
    fontSize: z.number().positive().default(100),
    color: z.string().default("#FFFFFF"),
    strokeColor: z.string().optional(),
    strokeWidth: z.number().min(0).default(2),
    tracking: z.number().optional(),
    leading: z.number().optional().describe("khoảng cách dòng (px); bỏ trống = auto"),
    justify: z.enum(["left", "center", "right"]).default("center"),
    position: position.optional().describe("[x,y] pixel; bỏ trống = giữa comp"),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)});
  var l = c.layers.addText(${L(aeText(a.text))});
  ${a.name ? `l.name = ${L(a.name)};` : ""}
  var tp = l.property("ADBE Text Properties").property("ADBE Text Document");
  var d = tp.value;
  d.resetCharStyle(); d.fontSize = ${a.fontSize}; d.fillColor = rgb(${L(a.color)}); d.applyFill = true;
  ${a.font ? `d.font = ${L(a.font)};` : ""}
  ${a.strokeColor ? `d.applyStroke = true; d.strokeColor = rgb(${L(a.strokeColor)}); d.strokeWidth = ${a.strokeWidth}; d.strokeOverFill = false;` : ""}
  ${a.tracking !== undefined ? `d.tracking = ${a.tracking};` : ""}
  ${a.leading !== undefined ? `d.autoLeading = false; d.leading = ${a.leading};` : ""}
  d.justification = ${JUSTIFY[a.justify]};
  tp.setValue(d);
  l.property("ADBE Transform Group").property("ADBE Position").setValue(${a.position ? L(a.position) : "[c.width/2, c.height/2]"});
  var info = layerInfo(l);
  info.font = tp.value.font;
  ${a.font ? `if (tp.value.font !== ${L(a.font)}) info.warning = "Không tìm thấy font " + ${L(a.font)} + ", AE đang dùng " + tp.value.font;` : ""}
  return info;
`)
    )
  )
);

// 4. Shape layer
server.tool(
  "ae_add_shape_layer",
  "Thêm shape layer hình chữ nhật hoặc ellipse, có fill và (tuỳ chọn) stroke. fill = 'none' để chỉ có viền.",
  {
    comp: compArg,
    shape: z.enum(["rect", "ellipse"]).default("rect"),
    name: z.string().optional(),
    size: z.array(z.number()).length(2).default([400, 400]),
    roundness: z.number().min(0).default(0),
    fill: z.string().default("#FFFFFF"),
    stroke: z.string().optional(),
    strokeWidth: z.number().min(0).default(4),
    position: position.optional(),
  },
  tool(async (a) => {
    const fill = a.fill && a.fill.toLowerCase() !== "none" ? a.fill : null;
    return text(
      await runJsx(`
  var c = findComp(${L(a.comp)});
  var l = c.layers.addShape();
  ${a.name ? `l.name = ${L(a.name)};` : ""}
  l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
  function __grp() { return l.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group"); }
  __grp().addProperty(${L(a.shape === "ellipse" ? "ADBE Vector Shape - Ellipse" : "ADBE Vector Shape - Rect")});
  ${a.stroke ? `__grp().addProperty("ADBE Vector Graphic - Stroke");` : ""}
  ${fill ? `__grp().addProperty("ADBE Vector Graphic - Fill");` : ""}
  var v = __grp();
  var s = v.property(1);
  ${a.shape === "ellipse"
    ? `s.property("ADBE Vector Ellipse Size").setValue(${L(a.size)});`
    : `s.property("ADBE Vector Rect Size").setValue(${L(a.size)}); s.property("ADBE Vector Rect Roundness").setValue(${a.roundness});`}
  ${fill ? `v.property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue(rgb(${L(fill)}));` : ""}
  ${a.stroke ? `var st = v.property("ADBE Vector Graphic - Stroke"); st.property("ADBE Vector Stroke Color").setValue(rgb(${L(a.stroke)})); st.property("ADBE Vector Stroke Width").setValue(${a.strokeWidth});` : ""}
  l.property("ADBE Transform Group").property("ADBE Position").setValue(${a.position ? L(a.position) : "[c.width/2, c.height/2]"});
  return layerInfo(l);
`)
    );
  })
);

// 5. Solid / Null / Camera / Light
server.tool(
  "ae_add_layer",
  "Thêm solid, null, adjustment layer, camera hoặc light.",
  {
    comp: compArg,
    kind: z.enum(["solid", "null", "adjustment", "camera", "light"]),
    name: z.string().optional(),
    color: z.string().default("#808080").describe("cho solid / màu light"),
    lightType: z.enum(["point", "spot", "parallel", "ambient"]).default("point").describe("cho light"),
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
  else {
    l = c.layers.addLight(${L(a.name || "Light")}, [c.width/2, c.height/2]);
    l.lightType = LightType.${a.lightType.toUpperCase()};
    l.property("ADBE Light Options Group").property("ADBE Light Color").setValue(rgb(${L(a.kind === "light" && a.color === "#808080" ? "#FFFFFF" : a.color)}));
  }
  ${a.name ? `l.name = ${L(a.name)};` : ""}
  return layerInfo(l);
`)
    )
  )
);

// 6. Keyframes
server.tool(
  "ae_set_keyframes",
  "Đặt keyframe cho một property. easing: linear | easy (easy ease, F9) | easeIn | easeOut | hold. influence (0.1–100) chỉnh độ mượt, mặc định 33 như F9; tăng lên 70–90 cho kiểu ease mạnh. Màu dùng '#RRGGBB'.",
  {
    comp: compArg,
    layer: layerArg,
    propertyPath: propPathArg,
    keyframes: z.array(z.object({ time: z.number().describe("giây"), value: vec })).min(1),
    easing: z.enum(["linear", "easy", "easeIn", "easeOut", "hold"]).default("easy"),
    influence: z.number().min(0.1).max(100).default(33.33),
    clearExisting: z.boolean().default(false),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var p = findProp(l, ${L(a.propertyPath)});
  if (p.propertyType !== PropertyType.PROPERTY || !p.canVaryOverTime) throw new Error("Property '" + p.name + "' không đặt keyframe được.");
  if (${L(a.clearExisting)}) while (p.numKeys > 0) p.removeKey(1);
  var kfs = ${L(a.keyframes)}, mode = ${L(a.easing)}, inf = ${a.influence};
  for (var i = 0; i < kfs.length; i++) p.setValueAtTime(kfs[i].time, toAeValue(p, kfs[i].value));
  var dims = 1, t = p.propertyValueType;
  if (t === PropertyValueType.TwoD) dims = 2; else if (t === PropertyValueType.ThreeD) dims = 3;
  for (var i = 0; i < kfs.length; i++) {
    var idx = p.nearestKeyIndex(kfs[i].time);
    if (mode === "linear") { p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.LINEAR); continue; }
    if (mode === "hold") { p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.HOLD); continue; }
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

// 7. Đặt giá trị tĩnh
server.tool(
  "ae_set_property",
  "Đặt giá trị (không tạo keyframe mới) cho một hoặc nhiều property của layer, vd Scale [50,50], Opacity 80, Rotation 45, màu effect '#ff0000', Source Text 'abc'. Nếu property đã có keyframe thì giá trị được đặt tại thời điểm hiện tại của comp (sửa/thêm key ở đó).",
  {
    comp: compArg,
    layer: layerArg,
    properties: z.array(z.object({ propertyPath: propPathArg, value: vec })).min(1),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var items = ${L(a.properties)}, done = [];
  for (var i = 0; i < items.length; i++) {
    var p = findProp(l, items[i].propertyPath);
    if (p.propertyType !== PropertyType.PROPERTY) throw new Error("'" + p.name + "' là group, không phải property có giá trị.");
    var v = toAeValue(p, items[i].value);
    if (p.numKeys > 0) p.setValueAtTime(c.time, v); else p.setValue(v);
    done.push({ property: p.name, value: propValue(p), keyframed: p.numKeys > 0 });
  }
  return done;
`)
    )
  )
);

// 8. Đọc property của layer
server.tool(
  "ae_get_layer_properties",
  "Xem cây property của layer (tên, matchName, giá trị, keyframe, expression) để biết cần chỉnh gì và đường dẫn propertyPath đúng. Có thể bắt đầu từ một nhánh, vd ['Effects'] hoặc ['Contents'].",
  {
    comp: compArg,
    layer: layerArg,
    propertyPath: propPathArg.optional().describe("Nhánh bắt đầu; bỏ trống = cả layer"),
    depth: z.number().int().min(0).max(8).default(2),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var root = ${a.propertyPath && a.propertyPath.length ? `findProp(l, ${L(a.propertyPath)})` : "l"};
  var out = dumpProp(root, ${a.depth});
  if (root === l) { out.layer = layerInfo(l); }
  return out;
`)
    )
  )
);

// 9. Expression
server.tool(
  "ae_set_expression",
  "Gán (hoặc xoá, khi expression rỗng) expression cho một property. Trả về lỗi expression nếu có.",
  { comp: compArg, layer: layerArg, propertyPath: propPathArg, expression: z.string() },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var p = findProp(l, ${L(a.propertyPath)});
  if (!p.canSetExpression) throw new Error("Property '" + p.name + "' không nhận expression.");
  p.expression = ${L(a.expression)};
  return { property: p.name, expressionEnabled: p.expressionEnabled, error: p.expressionError || null };
`)
    )
  )
);

// 10. Effect
server.tool(
  "ae_add_effect",
  "Thêm effect vào layer (tên hiển thị hoặc matchName, vd 'Gaussian Blur' / 'ADBE Gaussian Blur 2', 'Glow', 'Fill'). params: {tên hoặc matchName tham số: giá trị}, màu dạng '#RRGGBB'. Trả về danh sách tham số có sẵn.",
  {
    comp: compArg,
    layer: layerArg,
    effect: z.string(),
    name: z.string().optional().describe("đổi tên effect sau khi thêm"),
    params: z.record(z.union([z.number(), z.string(), z.boolean(), z.array(z.number())])).optional(),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var parade = l.property("ADBE Effect Parade");
  if (!parade) throw new Error("Layer '" + l.name + "' không nhận effect (camera/light?).");
  if (!parade.canAddProperty(${L(a.effect)})) throw new Error("Không có effect '" + ${L(a.effect)} + "'. Thử tên tiếng Anh hoặc matchName (vd 'ADBE Gaussian Blur 2').");
  var fx = parade.addProperty(${L(a.effect)});
  var fxIndex = fx.propertyIndex;
  ${a.name ? `fx.name = ${L(a.name)};` : ""}
  fx = parade.property(fxIndex);
  var ps = ${L(a.params || {})}, set = [];
  for (var k in ps) {
    var pr = fx.property(k);
    if (!pr) throw new Error("Effect '" + fx.name + "' không có tham số '" + k + "'. Có: " + __childNames(fx).join(", "));
    pr.setValue(toAeValue(pr, ps[k])); set.push(k);
  }
  var names = [];
  for (var i = 1; i <= fx.numProperties; i++) {
    var q = fx.property(i);
    if (q.propertyValueType !== PropertyValueType.NO_VALUE) names.push(q.name);
  }
  return { effect: fx.name, matchName: fx.matchName, set: set, availableParams: names };
`)
    )
  )
);

// 11. Chỉnh layer
server.tool(
  "ae_modify_layer",
  "Đổi các thuộc tính cơ bản của layer: tên, in/out point, start time, parent, 3D, blend mode, đổi text, enabled, solo, locked, motion blur, shy.",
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
    solo: z.boolean().optional(),
    locked: z.boolean().optional(),
    shy: z.boolean().optional(),
    motionBlur: z.boolean().optional(),
    text: z.string().optional(),
    blendMode: z.string().optional().describe("vd ADD, SCREEN, MULTIPLY, OVERLAY, NORMAL"),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  ${a.locked === false ? `l.locked = false;` : ""}
  ${a.startTime !== undefined ? `l.startTime = ${a.startTime};` : ""}
  ${a.inPoint !== undefined ? `l.inPoint = ${a.inPoint};` : ""}
  ${a.outPoint !== undefined ? `l.outPoint = ${a.outPoint};` : ""}
  ${a.parent !== undefined ? (a.parent === null ? `l.parent = null;` : `l.parent = findLayer(c, ${L(a.parent)});`) : ""}
  ${a.threeD !== undefined ? `l.threeDLayer = ${L(a.threeD)};` : ""}
  ${a.enabled !== undefined ? `l.enabled = ${L(a.enabled)};` : ""}
  ${a.solo !== undefined ? `l.solo = ${L(a.solo)};` : ""}
  ${a.shy !== undefined ? `l.shy = ${L(a.shy)};` : ""}
  ${a.motionBlur !== undefined ? `l.motionBlur = ${L(a.motionBlur)};` : ""}
  ${a.blendMode ? `var __bm = BlendingMode[${L(a.blendMode.toUpperCase().replace(/[\s-]+/g, "_"))}]; if (__bm === undefined) throw new Error("Blend mode không hợp lệ: " + ${L(a.blendMode)}); l.blendingMode = __bm;` : ""}
  ${a.text !== undefined ? `var tp = l.property("ADBE Text Properties"); if (!tp) throw new Error("Layer '" + l.name + "' không phải text layer."); tp = tp.property("ADBE Text Document"); var d = tp.value; d.text = ${L(aeText(a.text))}; tp.setValue(d);` : ""}
  ${a.newName ? `l.name = ${L(a.newName)};` : ""}
  ${a.locked === true ? `l.locked = true;` : ""}
  return layerInfo(l);
`)
    )
  )
);

// 12. Thao tác layer: xoá, nhân bản, sắp xếp, precompose
server.tool(
  "ae_layer_action",
  "Thao tác trên một hoặc nhiều layer: delete, duplicate, moveToTop, moveToBottom, moveBefore/moveAfter (cần target), precompose (gom các layer vào comp mới, cần newCompName).",
  {
    comp: compArg,
    layers: z.array(z.union([z.string(), z.number()])).min(1),
    action: z.enum(["delete", "duplicate", "moveToTop", "moveToBottom", "moveBefore", "moveAfter", "precompose"]),
    target: z.union([z.string(), z.number()]).optional().describe("layer mốc cho moveBefore/moveAfter"),
    newCompName: z.string().optional().describe("tên comp mới khi precompose"),
  },
  tool(async (a) =>
    text(
      await runJsx(`
  var c = findComp(${L(a.comp)}), refs = ${L(a.layers)}, ls = [], act = ${L(a.action)}, out = [];
  for (var i = 0; i < refs.length; i++) ls.push(findLayer(c, refs[i]));
  if (act === "precompose") {
    var idx = [];
    for (var i = 0; i < ls.length; i++) idx.push(ls[i].index);
    var nc = c.layers.precompose(idx, ${L(a.newCompName || "Pre-comp")}, true);
    return { precomp: nc.name, width: nc.width, height: nc.height, layerInComp: layerInfo(c.layer(Math.min.apply(null, idx))) };
  }
  var tgt = ${a.target !== undefined ? `findLayer(c, ${L(a.target)})` : "null"};
  if ((act === "moveBefore" || act === "moveAfter") && !tgt) throw new Error("Cần target cho " + act);
  for (var i = 0; i < ls.length; i++) {
    var l = ls[i];
    if (act === "delete") { out.push(l.name); l.remove(); }
    else if (act === "duplicate") out.push(layerInfo(l.duplicate()));
    else if (act === "moveToTop") { l.moveToBeginning(); }
    else if (act === "moveToBottom") { l.moveToEnd(); }
    else if (act === "moveBefore") { l.moveBefore(tgt); }
    else if (act === "moveAfter") { l.moveAfter(tgt); }
  }
  if (act === "delete") return { deleted: out };
  if (act === "duplicate") return { duplicated: out };
  var order = [];
  for (var j = 1; j <= c.numLayers; j++) order.push(j + ":" + c.layer(j).name);
  return { order: order };
`)
    )
  )
);

// 13. Import file
server.tool(
  "ae_import_file",
  "Import ảnh / video / audio / PSD / AI vào project, tuỳ chọn thêm luôn vào comp. Có thể import chuỗi ảnh (image sequence).",
  {
    path: z.string().describe("Đường dẫn file tuyệt đối, cho phép ~"),
    addToComp: z.boolean().default(true),
    comp: compArg,
    sequence: z.boolean().default(false).describe("import dạng image sequence"),
    importAs: z.enum(["footage", "comp", "compCroppedLayers"]).default("footage").describe("cho PSD/AI"),
    position: position.optional(),
    fitToComp: z.boolean().default(false).describe("scale vừa khung comp (giữ tỉ lệ)"),
  },
  tool(async (a) => {
    const file = expandHome(a.path);
    if (!process.env.AE_DRY_RUN && !fs.existsSync(file)) throw new Error(`Không tìm thấy file: ${file}`);
    const asType = { footage: "FOOTAGE", comp: "COMP", compCroppedLayers: "COMP_CROPPED_LAYERS" }[a.importAs];
    return text(
      await runJsx(`
  var io = new ImportOptions(new File(${L(file)}));
  ${a.sequence ? "io.sequence = true;" : ""}
  if (io.canImportAs(ImportAsType.${asType})) io.importAs = ImportAsType.${asType};
  var item = app.project.importFile(io);
  var res = { imported: item.name, type: item.typeName, width: item.width, height: item.height, duration: item.duration };
  if (${L(a.addToComp)}) {
    var c = findComp(${L(a.comp)});
    var l = c.layers.add(item);
    ${a.position ? `l.property("ADBE Transform Group").property("ADBE Position").setValue(${L(a.position)});` : ""}
    if (${L(a.fitToComp)} && item.width && item.height) {
      var s = Math.min(c.width / item.width, c.height / item.height) * 100;
      l.property("ADBE Transform Group").property("ADBE Scale").setValue([s, s]);
    }
    res.layer = layerInfo(l);
  }
  return res;
`)
    );
  })
);

// 14. Xem trước frame
server.tool(
  "ae_preview_frame",
  "Render một frame của comp thành ảnh PNG và trả về để Claude xem kết quả (dùng sau khi dựng/animate để tự kiểm tra).",
  { comp: compArg, time: z.number().min(0).default(0).describe("giây"), maxSize: z.number().int().min(64).max(4096).default(1280) },
  tool(async (a) => {
    const png = path.join(WORK, `frame-${Date.now()}-${counter++}.png`);
    const r = await runJsx(`
  var c = findComp(${L(a.comp)});
  if (${a.time} > c.duration) throw new Error("time vượt quá thời lượng comp (" + c.duration + "s).");
  c.saveFrameToPng(${a.time}, new File(${L(png)}));
  return true;
`);
    if (r && r.dryRun) return text(r);
    // saveFrameToPng chạy bất đồng bộ: chờ file xuất hiện và kích thước ổn định
    let last = -1;
    for (let i = 0; i < 150; i++) {
      const size = fs.existsSync(png) ? fs.statSync(png).size : 0;
      if (size > 0 && size === last) break;
      last = size;
      await new Promise((res) => setTimeout(res, 200));
    }
    if (!fs.existsSync(png) || fs.statSync(png).size === 0) throw new Error("AE không xuất được frame (cần AE 2022 trở lên).");
    try { await run("sips", ["-Z", String(a.maxSize), png]); } catch {}
    const data = fs.readFileSync(png).toString("base64");
    fs.unlinkSync(png);
    return { content: [{ type: "image", data, mimeType: "image/png" }, { type: "text", text: `Frame tại ${a.time}s` }] };
  })
);

// 15. Render queue
server.tool(
  "ae_render",
  "Render comp ra file qua Render Queue (chỉ render comp này, các item khác trong queue được giữ nguyên). outputModuleTemplate có sẵn trong AE, vd 'H.264 - Match Render Settings - 15 Mbps', 'High Quality', 'High Quality with Alpha'. Lệnh chặn AE tới khi render xong.",
  {
    comp: compArg,
    outputPath: z.string().describe("Đường dẫn file đầu ra, vd ~/Movies/out.mp4"),
    outputModuleTemplate: z.string().optional(),
    renderSettingsTemplate: z.string().optional().describe("vd 'Best Settings', 'Draft Settings'"),
    workAreaOnly: z.boolean().default(false).describe("chỉ render work area thay vì cả comp"),
    timeoutMinutes: z.number().positive().default(60),
  },
  tool(async (a) => {
    const out = expandHome(a.outputPath);
    return text(
      await runJsx(
        `
  var c = findComp(${L(a.comp)});
  var q = app.project.renderQueue, paused = [];
  for (var i = 1; i <= q.numItems; i++) {
    var it = q.item(i);
    if (it.status === RenderQueueItemStatus.QUEUED) { it.render = false; paused.push(it); }
  }
  var rq = q.items.add(c);
  ${a.renderSettingsTemplate ? `rq.applyTemplate(${L(a.renderSettingsTemplate)});` : ""}
  if (!${L(a.workAreaOnly)}) { rq.timeSpanStart = 0; rq.timeSpanDuration = c.duration; }
  var om = rq.outputModule(1);
  ${a.outputModuleTemplate ? `om.applyTemplate(${L(a.outputModuleTemplate)});` : ""}
  var f = new File(${L(out)});
  if (!f.parent.exists) f.parent.create();
  om.file = f;
  var err = null;
  try { q.render(); } catch (e) { err = e.toString(); }
  for (var j = 0; j < paused.length; j++) { try { paused[j].render = true; } catch (e) {} }
  if (err) throw new Error("Render lỗi: " + err);
  return { rendered: om.file.fsName, status: rq.status === RenderQueueItemStatus.DONE ? "done" : String(rq.status), elapsedSeconds: rq.elapsedSeconds };
`,
        { undoName: "Claude MCP render", timeoutMs: a.timeoutMinutes * 60000 }
      )
    );
  })
);

// 16. Lưu project
server.tool(
  "ae_save_project",
  "Lưu project hiện tại. Truyền path để 'Save As' (bắt buộc nếu project chưa từng được lưu).",
  { path: z.string().optional().describe("vd ~/Desktop/my-project.aep") },
  tool(async (a) => {
    const file = a.path ? expandHome(a.path) : null;
    return text(
      await runJsx(`
  ${file
    ? `var f = new File(${L(file)}); if (!f.parent.exists) f.parent.create(); app.project.save(f);`
    : `if (!app.project.file) throw new Error("Project chưa có file, hãy truyền path."); app.project.save();`}
  return { saved: app.project.file.fsName };
`)
    );
  })
);

// 17. Script tuỳ ý
server.tool(
  "ae_run_jsx",
  "Chạy ExtendScript (ES3) tuỳ ý trong After Effects cho mọi việc các tool khác chưa làm được. Code là thân một function: dùng `return` để trả giá trị (sẽ được chuyển thành JSON). KHÔNG dùng let/const, arrow function, template literal, JSON, map/forEach/indexOf. Có sẵn helper: findComp(name), findLayer(comp, nameOrIndex), findProp(layer, [path]), rgb('#hex'), toAeValue(prop, v), propValue(prop), dumpProp(prop, depth), layerInfo(layer). Toàn bộ nằm trong một undo group nên người dùng có thể Cmd+Z.",
  { code: z.string(), undoName: z.string().optional(), timeoutSeconds: z.number().positive().optional() },
  tool(async ({ code, undoName, timeoutSeconds }) =>
    text(await runJsx(code, { undoName: undoName || "Claude MCP script", timeoutMs: timeoutSeconds ? timeoutSeconds * 1000 : undefined }))
  )
);

await server.connect(new StdioServerTransport());
