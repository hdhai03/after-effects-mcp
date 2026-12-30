// Danh sách tool dùng chung cho MCP server (server/index.js) và panel trong AE (panel/).
// Mỗi tool sinh một đoạn ExtendScript; ctx.runJsx chạy nó trong AE (qua osascript hoặc CEP evalScript).
import { z } from "zod";
import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";
import { addMotionTools } from "./tools-motion.js";
import { ARG } from "./descriptions.js";
import { resolveCurve } from "./easing.js";
import { SHORT, PARAMS, GROUPS } from "./descriptions.js";
import { zodToJsonSchema } from "zod-to-json-schema";
import { addDesignTools } from "./tools-design.js";
import { addKeyTools } from "./tools-keys.js";
import { addLinkTools } from "./tools-link.js";
import { addReviewTools } from "./tools-review.js";
import { addRefMotionTools } from "./tools-refmotion.js";
import { addProTools, startAerenderJob, convertToGif } from "./tools-pro.js";
import { addFigmaTools } from "./tools-figma.js";

const L = (v) => JSON.stringify(v); // nhúng giá trị JS thành literal ExtendScript an toàn
const expandHome = (p) => p.replace(/^~(?=$|[\\/])/, os.homedir());
const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, (e, out) => (e ? rej(e) : res(out))));
let counter = 0;

// Tool chỉ đọc (không sửa project): dùng cho chế độ read-only và MCP annotation readOnlyHint.
export const READ_ONLY_TOOLS = new Set([
  "ae_get_project_info", "ae_get_layer_properties", "ae_preview_frame", "ae_get_selection", "ae_describe_comp",
  "ae_get_keyframes", "ae_find_expression_errors", "ae_find_fonts", "ae_compare_reference", "ae_library_list", "ae_render_status", "ae_list_media", "ae_open_link",
]);
// Không gộp được vào ae_batch / ae_try_change: có xử lý phía Node, hoặc tự quản lý undo.
const NOT_BATCHABLE = new Set([
  "ae_preview_frame", "ae_render", "ae_save_project", "ae_undo", "ae_batch", "ae_try_change", "ae_self_test",
  "ae_reference_frames", "ae_compare_reference", "ae_library_save", "ae_library_list", "ae_motion_notes", "ae_render_status", "ae_learn_animation", "ae_list_media", "ae_save_reference_study",
  "ae_reference_scan", "ae_style_profile", "ae_snapshot_animation", "ae_learn_from_edits", "ae_figma_import", "ae_knowledge", "ae_notes_compact", "ae_review", "ae_open_link", "ae_reference_motion", "ae_apply_reference_motion", "ae_compare_motion", "ae_clean_keyframes",
]);

/** Lọc danh sách tool theo cấu hình: readOnly chỉ giữ tool đọc; allowRunJsx=false bỏ ae_run_jsx. */
export function filterTools(list, { readOnly = false, allowRunJsx = true } = {}) {
  return list.filter((t) => (!readOnly || READ_ONLY_TOOLS.has(t.name)) && (allowRunJsx || t.name !== "ae_run_jsx"));
}

/** Đọc cấu hình lọc tool từ biến môi trường (AE_MCP_READONLY, AE_MCP_ALLOW_RUN_JSX). */
export function toolOptionsFromEnv(env = process.env) {
  const on = (v) => /^(1|true|yes|on)$/i.test(String(v || "").trim());
  const off = (v) => /^(0|false|no|off)$/i.test(String(v || "").trim());
  return { readOnly: on(env.AE_MCP_READONLY), allowRunJsx: !off(env.AE_MCP_ALLOW_RUN_JSX) };
}

/**
 * @param {{ runJsx: (body: string, opts?: { undoName?: string, timeoutMs?: number }) => Promise<any>, workDir: string, dryRun?: boolean }} ctx
 * @returns {{ name: string, description: string, shape: Record<string, import("zod").ZodTypeAny>, handler: (args: any) => Promise<any> }[]}
 */
export function createTools(ctx) {
  const { runJsx, workDir: WORK } = ctx;
  const list = [];
  const def = (name, description, shape, handler) => list.push({ name, description, shape, handler, readOnly: READ_ONLY_TOOLS.has(name) });

  // mô tả tham số dùng chung: tiếng Anh ngắn (gửi kèm mỗi lượt → tiết kiệm token)
  const compArg = z.string().optional().describe(ARG.comp);
  const layerArg = z.union([z.string(), z.number()]).describe(ARG.layer);
  const propPathArg = z.array(z.union([z.string(), z.number()])).describe(ARG.propertyPath);
  const vec = z.union([z.number(), z.array(z.number()), z.string()]).describe(ARG.value);
  const position = z.array(z.number()).min(2).max(3);
  // tên easing là chuỗi (kiểm tra trong resolveCurve, lỗi kèm danh sách tên) — không liệt kê enum 29 tên trong mọi tool
  const curveArg = z.union([z.string(), z.array(z.number()).length(4)]).optional().describe(ARG.curve);
  const JUSTIFY = { left: "ParagraphJustification.LEFT_JUSTIFY", center: "ParagraphJustification.CENTER_JUSTIFY", right: "ParagraphJustification.RIGHT_JUSTIFY" };
  const aeText = (s) => s.replace(/\r\n|\n/g, "\r"); // AE dùng \r để xuống dòng

  // 1. Đọc project
  def(
    "ae_get_project_info",
    "Xem project After Effects đang mở: tên file, danh sách comp (kích thước, fps, thời lượng), layer của từng comp, footage đã import và comp/layer đang chọn. Nên gọi đầu tiên.",
    { includeLayers: z.boolean().default(true), includeFootage: z.boolean().default(true) },
    (async ({ includeLayers, includeFootage }) =>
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
  def(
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
    (async (a) =>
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
  def(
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
    (async (a) =>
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
  def(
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
    (async (a) => {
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
  def(
    "ae_add_layer",
    "Thêm solid, null, adjustment layer, camera hoặc light.",
    {
      comp: compArg,
      kind: z.enum(["solid", "null", "adjustment", "camera", "light"]),
      name: z.string().optional(),
      color: z.string().default("#808080").describe("cho solid / màu light"),
      lightType: z.enum(["point", "spot", "parallel", "ambient"]).default("point").describe("cho light"),
    },
    (async (a) =>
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
  def(
    "ae_set_keyframes",
    "Đặt keyframe cho một property. easing: linear | easy (easy ease, F9) | easeIn | easeOut | hold. influence (0.1–100) chỉnh độ mượt, mặc định 33 như F9; tăng lên 70–90 cho kiểu ease mạnh. `curve` cho đường cong chính xác giữa các key (easeOutExpo, easeInOutCubic, easeOutBack… hoặc cubic-bezier). Màu dùng '#RRGGBB'.",
    {
      comp: compArg,
      layer: layerArg,
      propertyPath: propPathArg,
      keyframes: z.array(z.object({ time: z.number().describe("giây"), value: vec })).min(1),
      easing: z.enum(["linear", "easy", "easeIn", "easeOut", "hold"]).default("easy"),
      influence: z.number().min(0.1).max(100).default(33.33),
      clearExisting: z.boolean().default(false),
      curve: curveArg,
      role: z.enum(["auto", "none", "in", "out", "action", "camera", "secondary", "loop", "transition"]).default("auto").describe("lớp chuyển động = màu nhãn keyframe (auto: đoán theo giá trị/thời điểm)"),
    },
    (async (a) =>
      text(
        await runJsx(`
    var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
    var p = findProp(l, ${L(a.propertyPath)});
    var ROLE = ${L(a.role)};
    var curve = ${L(a.curve === undefined ? null : resolveCurve(a.curve))};
    if (p.propertyType !== PropertyType.PROPERTY || !p.canVaryOverTime) throw new Error("Property '" + p.name + "' không đặt keyframe được.");
    if (${L(a.clearExisting)}) while (p.numKeys > 0) p.removeKey(1);
    var kfs = ${L(a.keyframes)}, mode = ${L(a.easing)}, inf = ${a.influence};
    // key luôn nằm đúng frame (keyframe sạch)
    for (var i = 0; i < kfs.length; i++) p.setValueAtTime(__snapT(c, kfs[i].time), toAeValue(p, kfs[i].value));
    var idx = [];
    for (var i = 0; i < kfs.length; i++) idx.push(p.nearestKeyIndex(__snapT(c, kfs[i].time)));
    idx.sort(function (x, y) { return x - y; });
    if (curve) __curveKeys(p, idx, curve);
    else for (var i = 0; i < idx.length; i++) __applyEase(p, idx[i], mode, inf);
    if (ROLE === "auto") __labelProp(l, p, false, undefined, p.keyTime(idx[0]), p.keyTime(idx[idx.length - 1]));
    else if (ROLE !== "none") for (var r = 0; r < idx.length; r++) __setKeyRole(p, idx[r], ROLE);
    return { property: p.name, numKeys: p.numKeys };
  `)
      )
    )
  );

  // 7. Đặt giá trị tĩnh
  def(
    "ae_set_property",
    "Đặt giá trị (không tạo keyframe mới) cho một hoặc nhiều property của layer, vd Scale [50,50], Opacity 80, Rotation 45, màu effect '#ff0000', Source Text 'abc'. Nếu property đã có keyframe thì giá trị được đặt tại thời điểm hiện tại của comp (sửa/thêm key ở đó).",
    {
      comp: compArg,
      layer: layerArg,
      properties: z.array(z.object({ propertyPath: propPathArg, value: vec })).min(1),
    },
    (async (a) =>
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
  def(
    "ae_get_layer_properties",
    "Xem cây property của layer (tên, matchName, giá trị, keyframe, expression) để biết cần chỉnh gì và đường dẫn propertyPath đúng. Có thể bắt đầu từ một nhánh, vd ['Effects'] hoặc ['Contents'].",
    {
      comp: compArg,
      layer: layerArg,
      propertyPath: propPathArg.optional().describe("Nhánh bắt đầu; bỏ trống = cả layer"),
      depth: z.number().int().min(0).max(8).default(2),
    },
    (async (a) =>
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
  def(
    "ae_set_expression",
    "Gán (hoặc xoá, khi expression rỗng) expression cho một property. Trả về lỗi expression nếu có.",
    { comp: compArg, layer: layerArg, propertyPath: propPathArg, expression: z.string() },
    (async (a) =>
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
  def(
    "ae_add_effect",
    "Thêm effect vào layer (tên hiển thị hoặc matchName, vd 'Gaussian Blur' / 'ADBE Gaussian Blur 2', 'Glow', 'Fill'). params: {tên hoặc matchName tham số: giá trị}, màu dạng '#RRGGBB'. Trả về danh sách tham số có sẵn.",
    {
      comp: compArg,
      layer: layerArg,
      effect: z.string(),
      name: z.string().optional().describe("đổi tên effect sau khi thêm"),
      params: z.record(z.union([z.number(), z.string(), z.boolean(), z.array(z.number())])).optional(),
    },
    (async (a) =>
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
  def(
    "ae_modify_layer",
    "Đổi các thuộc tính cơ bản của layer: tên, in/out point, start time, parent, 3D, blend mode, track matte, đổi text, enabled, solo, locked, motion blur, shy.",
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
      trackMatte: z.union([z.string(), z.number(), z.null()]).optional().describe("layer dùng làm track matte; null để bỏ"),
      trackMatteType: z.enum(["alpha", "alphaInverted", "luma", "lumaInverted"]).default("alpha"),
    },
    (async (a) =>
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
    ${a.trackMatte !== undefined ? `
    var __tm = TrackMatteType.${{ alpha: "ALPHA", alphaInverted: "ALPHA_INVERTED", luma: "LUMA", lumaInverted: "LUMA_INVERTED" }[a.trackMatteType]};
    ${a.trackMatte === null
      ? `if (typeof l.removeTrackMatte === "function") l.removeTrackMatte(); else l.trackMatteType = TrackMatteType.NO_TRACK_MATTE;`
      : `var __m = findLayer(c, ${L(a.trackMatte)});
    if (typeof l.setTrackMatte === "function") l.setTrackMatte(__m, __tm);
    else { __m.moveBefore(l); l.trackMatteType = __tm; }`}` : ""}
    ${a.newName ? `l.name = ${L(a.newName)};` : ""}
    ${a.locked === true ? `l.locked = true;` : ""}
    return layerInfo(l);
  `)
      )
    )
  );

  // 12. Thao tác layer: xoá, nhân bản, sắp xếp, precompose
  def(
    "ae_layer_action",
    "Thao tác trên một hoặc nhiều layer: delete, duplicate, moveToTop, moveToBottom, moveBefore/moveAfter (cần target), precompose (gom các layer vào comp mới, cần newCompName), sequence (xếp nối tiếp theo thứ tự đã cho, `overlap` giây chồng lên nhau; âm = khoảng trống).",
    {
      comp: compArg,
      layers: z.array(z.union([z.string(), z.number()])).min(1),
      action: z.enum(["delete", "duplicate", "moveToTop", "moveToBottom", "moveBefore", "moveAfter", "precompose", "sequence"]),
      target: z.union([z.string(), z.number()]).optional().describe("layer mốc cho moveBefore/moveAfter"),
      newCompName: z.string().optional().describe("tên comp mới khi precompose"),
      startAt: z.number().optional().describe("sequence: thời điểm bắt đầu (mặc định inPoint của layer đầu)"),
      overlap: z.number().default(0).describe("sequence: số giây layer sau chồng lên layer trước"),
    },
    (async (a) =>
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
    if (act === "sequence") {
      var t = ${a.startAt !== undefined ? a.startAt : "ls[0].inPoint"}, seq = [];
      for (var i = 0; i < ls.length; i++) {
        ls[i].startTime += t - ls[i].inPoint;
        seq.push({ name: ls[i].name, inPoint: ls[i].inPoint, outPoint: ls[i].outPoint });
        t = ls[i].outPoint - ${a.overlap};
      }
      return { sequenced: seq };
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
  def(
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
    (async (a) => {
      const file = expandHome(a.path);
      if (!ctx.dryRun && !fs.existsSync(file)) throw new Error(`Không tìm thấy file: ${file}`);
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

  // 14. Xem trước frame (một hoặc nhiều thời điểm)
  def(
    "ae_preview_frame",
    "Render frame của comp thành ảnh PNG để Claude tự xem kết quả. Truyền `times` (tối đa 8) hoặc `count` để xem một dải frame (filmstrip) và đánh giá chuyển động — timing, easing, stagger — chứ không chỉ một khung hình.",
    {
      comp: compArg,
      time: z.number().min(0).default(0).describe("giây (khi xem một frame)"),
      times: z.array(z.number().min(0)).min(1).max(8).optional().describe("nhiều thời điểm (giây)"),
      count: z.number().int().min(2).max(8).optional().describe("số frame trải đều trên work area"),
      maxSize: z.number().int().min(64).max(4096).optional().describe("cạnh dài tối đa (px); mặc định 1280 cho một frame, 640 cho nhiều frame"),
    },
    (async (a) => {
      const id = `${Date.now()}-${counter++}`;
      const r = await runJsx(`
    var c = findComp(${L(a.comp)});
    var times = ${L(a.times || null)}, count = ${L(a.count || null)}, out = [];
    if (!times && count) {
      times = [];
      var ws = c.workAreaStart, wd = c.workAreaDuration - c.frameDuration;
      for (var i = 0; i < count; i++) times.push(ws + wd * i / (count - 1));
    }
    if (!times) times = [${a.time}];
    for (var j = 0; j < times.length; j++) {
      var t = Math.min(times[j], c.duration - c.frameDuration);
      var f = new File(${L(WORK)} + "/frame-${id}-" + j + ".png");
      c.saveFrameToPng(t, f);
      out.push({ time: Math.round(t * 1000) / 1000, file: f.fsName });
    }
    return out;
  `, { undoName: null });
      if (r && r.dryRun) return text(r);
      const many = r.length > 1;
      const maxSize = a.maxSize || (many ? 640 : 1280);
      const content = [];
      for (const fr of r) {
        // saveFrameToPng chạy bất đồng bộ: chờ file xuất hiện và kích thước ổn định
        let last = -1;
        for (let i = 0; i < 150; i++) {
          const size = fs.existsSync(fr.file) ? fs.statSync(fr.file).size : 0;
          if (size > 0 && size === last) break;
          last = size;
          await new Promise((res) => setTimeout(res, 200));
        }
        if (!fs.existsSync(fr.file) || fs.statSync(fr.file).size === 0) throw new Error("AE không xuất được frame (cần AE 2022 trở lên).");
        if (process.platform === "darwin") { try { await run("sips", ["-Z", String(maxSize), fr.file]); } catch {} }
        content.push({ type: "text", text: `Frame tại ${fr.time}s` });
        content.push({ type: "image", data: fs.readFileSync(fr.file).toString("base64"), mimeType: "image/png" });
        fs.unlinkSync(fr.file);
      }
      return { content };
    })
  );

  // 15. Render queue
  // Chọn output module template theo định dạng từ danh sách template có trong AE (tên khác nhau giữa các phiên bản)
  const FORMAT_JSX = `
    function __pickTemplate(om, fmt) {
      var t = om.templates, re = { mp4: /H\\.264/i, gif: /H\\.264/i, mov: /^High Quality$/i, mov_alpha: /High Quality with Alpha/i, png_sequence: /PNG/i }[fmt];
      for (var i = 0; i < t.length; i++) if (re.test(t[i])) return t[i];
      if (fmt === "mov" || fmt === "mov_alpha") for (var j = 0; j < t.length; j++) if (/Lossless/i.test(t[j]) && (fmt === "mov" || /Alpha/i.test(t[j]))) return t[j];
      throw new Error("AE không có output module template cho " + fmt + ". Có: " + t.join(", "));
    }`;
  const EXT = { mp4: ".mp4", gif: ".mp4", mov: ".mov", mov_alpha: ".mov", png_sequence: "_[#####].png" };
  def(
    "ae_render",
    "Render comp ra file. format: mp4 (H.264), mov (High Quality), mov_alpha (có kênh alpha), png_sequence, gif (render MP4 rồi chuyển bằng ffmpeg — cần cài ffmpeg). Hoặc outputModuleTemplate tuỳ ý. background=true: render nền bằng aerender (AE không bị đứng, cần lưu project trước — tool tự lưu), theo dõi bằng ae_render_status. Mặc định render trong AE và chặn tới khi xong; chỉ render comp này, các item khác trong queue giữ nguyên.",
    {
      comp: compArg,
      outputPath: z.string().describe("Đường dẫn file đầu ra, vd ~/Movies/out.mp4 (đuôi được chỉnh theo format)"),
      format: z.enum(["mp4", "mov", "mov_alpha", "png_sequence", "gif"]).optional(),
      outputModuleTemplate: z.string().optional(),
      renderSettingsTemplate: z.string().optional().describe("vd 'Best Settings', 'Draft Settings'"),
      workAreaOnly: z.boolean().default(false).describe("chỉ render work area thay vì cả comp"),
      background: z.boolean().default(false),
      timeoutMinutes: z.number().positive().default(60),
    },
    (async (a) => {
      let out = expandHome(a.outputPath);
      let gif = null;
      if (a.format) {
        const base = out.replace(/(_\[#+\])?\.[A-Za-z0-9]+$/, "");
        if (a.format === "gif") gif = base + ".gif";
        out = base + EXT[a.format];
      }
      if (a.background) {
        const info = await runJsx(
          `
    ${FORMAT_JSX}
    var c = findComp(${L(a.comp)});
    if (!app.project.file) throw new Error("Render nền cần project đã lưu: gọi ae_save_project với path trước.");
    app.project.save();
    var tmpl = ${L(a.outputModuleTemplate || null)};
    if (!tmpl && ${L(a.format || null)}) { var rq = app.project.renderQueue.items.add(c); tmpl = __pickTemplate(rq.outputModule(1), ${L(a.format || "mp4")}); rq.remove(); }
    var win = $.os.indexOf("Windows") >= 0;
    var ae = win ? new File(Folder.appPackage.fsName + "/aerender.exe") : new File(Folder.appPackage.parent.fsName + "/aerender");
    if (!ae.exists) throw new Error("Không thấy aerender tại " + ae.fsName);
    var f = new File(${L(out)}); if (!f.parent.exists) f.parent.create();
    return { project: app.project.file.fsName, aerender: ae.fsName, comp: c.name, template: tmpl, frames: Math.round((${L(a.workAreaOnly)} ? c.workAreaDuration : c.duration) * c.frameRate) };
  `,
          { undoName: null }
        );
        if (info && info.dryRun) return text(info);
        const job = startAerenderJob({ aerender: info.aerender, project: info.project, comp: info.comp, output: out, omTemplate: info.template, rsTemplate: a.renderSettingsTemplate, totalFrames: info.frames, gif });
        return text({ jobId: job.id, status: "running", output: gif || out, note: "Render nền đang chạy. Xem tiến độ bằng ae_render_status." });
      }
      const res = await runJsx(
          `
    ${FORMAT_JSX}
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
    ${a.outputModuleTemplate ? `om.applyTemplate(${L(a.outputModuleTemplate)});` : a.format ? `om.applyTemplate(__pickTemplate(om, ${L(a.format)}));` : ""}
    var f = new File(${L(out)});
    if (!f.parent.exists) f.parent.create();
    om.file = f;
    var err = null;
    try { q.render(); } catch (e) { err = e.toString(); }
    for (var j = 0; j < paused.length; j++) { try { paused[j].render = true; } catch (e) {} }
    if (err) throw new Error("Render lỗi: " + err);
    return { rendered: om.file.fsName, template: om.name, status: rq.status === RenderQueueItemStatus.DONE ? "done" : String(rq.status), elapsedSeconds: rq.elapsedSeconds };
  `,
          { undoName: "Claude MCP render", timeoutMs: a.timeoutMinutes * 60000 }
        );
      if (res && res.dryRun) return text(res);
      if (gif) { res.gif = await convertToGif(res.rendered, gif); }
      return text(res);
    })
  );

  // 16. Lưu project
  def(
    "ae_save_project",
    "Lưu project hiện tại. Truyền path để 'Save As' (bắt buộc nếu project chưa từng được lưu).",
    { path: z.string().optional().describe("vd ~/Desktop/my-project.aep") },
    (async (a) => {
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

  // 17–29. Đọc/sửa animation, motion preset, marker, mask, audio, preset, font, undo
  addMotionTools(def, { runJsx, compArg, layerArg, propPathArg, vec, curveArg });

  // v1.6: tự kiểm tra, video ref, thư viện, ghi chú, chữ, shape, gradient, khung hình, dữ liệu, render nền
  addProTools(def, { runJsx, workDir: WORK, dryRun: ctx.dryRun, compArg, layerArg, curveArg });

  // v1.9: dựng design từ link Figma
  addFigmaTools(def, { runJsx, dryRun: ctx.dryRun });
  addDesignTools(def, { runJsx, compArg, layerArg, curveArg });
  addKeyTools(def, { runJsx, compArg });
  addLinkTools(def, { dryRun: ctx.dryRun });
  addReviewTools(def, { runJsx, workDir: ctx.workDir, dryRun: ctx.dryRun, compArg });
  addRefMotionTools(def, { runJsx, workDir: ctx.workDir, dryRun: ctx.dryRun, compArg, layerArg });

  // 30. Script tuỳ ý
  def(
    "ae_run_jsx",
    "Chạy ExtendScript (ES3) tuỳ ý trong After Effects cho mọi việc các tool khác chưa làm được. Code là thân một function: dùng `return` để trả giá trị (sẽ được chuyển thành JSON). KHÔNG dùng let/const, arrow function, template literal, JSON, map/forEach/indexOf. Có sẵn helper: findComp(name), findLayer(comp, nameOrIndex), findProp(layer, [path]), rgb('#hex'), toAeValue(prop, v), propValue(prop), dumpProp(prop, depth), layerInfo(layer). Toàn bộ nằm trong một undo group nên người dùng có thể Cmd+Z.",
    { code: z.string(), undoName: z.string().optional(), timeoutSeconds: z.number().positive().optional() },
    (async ({ code, undoName, timeoutSeconds }) =>
      text(await runJsx(code, { undoName: undoName || "Claude MCP script", timeoutMs: timeoutSeconds ? timeoutSeconds * 1000 : undefined }))
    )
  );

  // ---- Gộp nhiều lệnh: ae_batch, ae_try_change ----
  const stepsArg = z
    .array(z.object({ tool: z.string().describe("tên tool, vd ae_animate"), args: z.record(z.any()).default({}) }))
    .min(1)
    .max(50);

  /** Lấy đoạn JSX của từng bước (gọi handler với runJsx ghi lại thay vì chạy) rồi ghép thành một script. */
  async function compileSteps(steps, stopOnError) {
    let captured = [];
    const recorder = createTools({ ...ctx, runJsx: async (body) => { captured.push(body); return { batched: true }; } });
    const byName = new Map(recorder.map((t) => [t.name, t]));
    const parts = [];
    for (let i = 0; i < steps.length; i++) {
      const { tool, args } = steps[i];
      const t = byName.get(tool);
      if (!t) throw new Error(`Bước ${i + 1}: không có tool ${tool}.`);
      if (NOT_BATCHABLE.has(tool)) throw new Error(`Bước ${i + 1}: ${tool} không gộp được (chạy riêng).`);
      const parsed = z.object(t.shape).safeParse(args);
      if (!parsed.success) throw new Error(`Bước ${i + 1} (${tool}): tham số không hợp lệ: ${parsed.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ")}`);
      captured = [];
      await t.handler(parsed.data);
      if (captured.length !== 1) throw new Error(`Bước ${i + 1}: ${tool} không gộp được.`);
      const onErr = stopOnError
        ? `throw new Error(${L(`Bước ${i + 1} (${tool}) lỗi: `)} + e.toString() + ${L(i ? " — các bước trước đã chạy (ae_undo 1 bước để hoàn tác cả lô)." : "")});`
        : `__out.push({ step: ${i + 1}, tool: ${L(tool)}, error: e.toString() });`;
      parts.push(`  try { __out.push({ step: ${i + 1}, tool: ${L(tool)}, result: (function () {\n${captured[0]}\n  })() }); } catch (e) { ${onErr} }`);
    }
    return `var __out = [];\n${parts.join("\n")}\n  return __out;`;
  }

  def(
    "ae_batch",
    "Chạy nhiều lệnh tool liên tiếp trong MỘT lần gọi và MỘT bước Undo (nhanh hơn gọi lẻ). steps: [{tool, args}] với args giống hệt khi gọi tool đó. Không gộp được: ae_preview_frame, ae_render, ae_save_project, ae_undo. stopOnError=false để chạy tiếp khi một bước lỗi.",
    { steps: stepsArg, stopOnError: z.boolean().default(true), undoName: z.string().optional() },
    async (a) => text(await runJsx(await compileSteps(a.steps, a.stopOnError), { undoName: a.undoName || `Claude: ${a.steps.length} bước` }))
  );

  def(
    "ae_try_change",
    "Thử một thay đổi rồi xem: chụp frame TRƯỚC, chạy steps (như ae_batch) trong một bước Undo, chụp frame SAU, rồi tự hoàn tác (trừ khi keep=true). Dùng để so sánh vài phương án trước khi chọn một; chạy lại phương án tốt nhất với keep=true.",
    {
      comp: compArg,
      steps: stepsArg,
      times: z.array(z.number().min(0)).min(1).max(4).optional().describe("thời điểm cần xem (giây); mặc định 3 frame trải đều work area"),
      keep: z.boolean().default(false),
      compareBefore: z.boolean().default(true),
    },
    async (a) => {
      const preview = list.find((t) => t.name === "ae_preview_frame");
      const shot = async (label) => {
        const r = await preview.handler(z.object(preview.shape).parse({ comp: a.comp, times: a.times, count: a.times ? undefined : 3, maxSize: 640 }));
        return r.content.map((c) => (c.type === "text" ? { ...c, text: `${label} — ${c.text}` } : c));
      };
      if (a.steps.every((st) => READ_ONLY_TOOLS.has(st.tool))) {
        throw new Error("ae_try_change cần ít nhất một bước sửa project (các bước chỉ đọc không tạo bước Undo, hoàn tác sẽ đụng vào thao tác trước đó của người dùng).");
      }
      const body = await compileSteps(a.steps, true);
      const before = a.compareBefore ? await shot("TRƯỚC") : [];
      let results, error = null;
      try {
        results = await runJsx(body, { undoName: "Claude: thử thay đổi" });
      } catch (e) {
        error = e;
      }
      const after = error ? [] : await shot("SAU");
      // Chỉ Undo khi chắc chắn đã có thay đổi: lỗi ở bước 1 thì undo group rỗng, Undo sẽ hoàn tác nhầm thao tác trước đó của người dùng.
      const failedStep = error ? Number((/Bước (\d+)/.exec(error.message) || [])[1] || 1) : 0;
      if (!a.keep && failedStep !== 1) await runJsx("app.executeCommand(16); return true;", { undoName: null });
      if (error) {
        const note = a.keep ? "" : failedStep === 1 ? "\nBước 1 lỗi nên không hoàn tác (nếu bước 1 đã kịp sửa một phần, dùng ae_undo)." : "\nĐã hoàn tác các bước đã chạy.";
        throw new Error(error.message + note);
      }
      const summary = { kept: a.keep, steps: results, note: a.keep ? "Đã giữ thay đổi (một bước Undo)." : "Đã hoàn tác: project như trước khi thử." };
      return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }, ...before, ...after] };
    }
  );

  // Tool luôn gửi kèm: mô tả tiếng Anh ngắn; bản đầy đủ giữ ở `details` (ae_tool_help trả về)
  for (const t of list) {
    t.details = t.description;
    if (SHORT[t.name]) t.description = SHORT[t.name];
    for (const [k, v] of Object.entries(t.shape)) {
      const d = PARAMS[`${t.name}.${k}`];
      if (d) t.shape[k] = v.describe(d);
    }
  }
  return list;
}

// ---------- Gửi ít tool hơn mỗi lượt (tiết kiệm token) ----------
export const CORE_TOOLS = new Set(Object.keys(SHORT));
const GROUP_OF = Object.fromEntries(Object.entries(GROUPS).flatMap(([g, v]) => Object.keys(v.tools).map((n) => [n, g])));

/** JSON schema gọn của một tool (không $schema / additionalProperties). */
export function compactSchema(shape) {
  const js = zodToJsonSchema(z.object(shape), { $refStrategy: "none" });
  const strip = (o) => {
    if (Array.isArray(o)) return o.map(strip);
    if (!o || typeof o !== "object") return o;
    const r = {};
    for (const [k, v] of Object.entries(o)) if (k !== "$schema" && k !== "additionalProperties") r[k] = strip(v);
    return r;
  };
  return strip(js);
}

/**
 * Danh sách tool đưa cho Claude: tool cốt lõi + ae_tool_help + ae_call (gọi mọi tool còn lại).
 * all = true: đưa đủ mọi tool như trước (tốn token hơn). Gọi SAU filterTools.
 */
export function exposeTools(list, { all = false, proxy = false } = {}) {
  if (all && !proxy) return list;
  const core = list.filter((t) => CORE_TOOLS.has(t.name));
  const extra = list.filter((t) => !CORE_TOOLS.has(t.name));
  if (!extra.length) return all ? list : core;
  const byName = new Map(extra.map((t) => [t.name, t]));
  const catalog = Object.entries(GROUPS)
    .map(([g, v]) => {
      const ts = Object.entries(v.tools).filter(([n]) => byName.has(n));
      return ts.length ? `${g} (${v.title}): ${ts.map(([n, d]) => `${n} — ${d}`).join("; ")}` : "";
    })
    .filter(Boolean)
    .join("\n");
  const orphan = extra.filter((t) => !GROUP_OF[t.name]).map((t) => t.name);
  const help = {
    name: "ae_tool_help",
    description: "Full description + parameter schema of tools reached through ae_call (by names or group). Call once before using a tool you have not used in this chat.",
    shape: {
      tools: z.array(z.string()).optional().describe("tool names"),
      group: z.enum(Object.keys(GROUPS)).optional(),
    },
    readOnly: true,
    handler: async (a) => {
      const names = a.tools ?? (a.group ? Object.keys(GROUPS[a.group].tools) : []);
      if (!names.length) throw new Error("Pass tools or group.");
      const out = names.map((n) => {
        const t = byName.get(n);
        if (!t) return { name: n, error: `unknown or disabled. Available: ${[...byName.keys()].join(", ")}` };
        return { name: n, description: t.details || t.description, parameters: compactSchema(t.shape) };
      });
      return { content: [{ type: "text", text: JSON.stringify(out) }] };
    },
  };
  const call = {
    name: "ae_call",
    description: `Call one of the tools below (not listed directly, to save tokens). Check its parameters with ae_tool_help first.\n${catalog}${orphan.length ? `\nother: ${orphan.join(", ")}` : ""}`,
    shape: {
      tool: z.enum([...byName.keys()]),
      args: z.record(z.any()).default({}).describe("the tool's arguments"),
    },
    readOnly: extra.every((t) => t.readOnly),
    handler: async (a) => {
      const t = byName.get(a.tool);
      const parsed = z.object(t.shape).safeParse(a.args ?? {});
      if (!parsed.success) {
        const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(args)"}: ${i.message}`).join("; ");
        throw new Error(`Invalid args for ${a.tool}: ${issues}. Parameters: ${JSON.stringify(compactSchema(t.shape))}`);
      }
      return t.handler(parsed.data);
    },
  };
  return all ? [...list, help, call] : [...core, help, call];
}

/** Đọc cấu hình: AE_MCP_ALL_TOOLS=1 đưa đủ mọi tool. */
export const allToolsFromEnv = (env = process.env) => /^(1|true|yes|on)$/i.test(String(env.AE_MCP_ALL_TOOLS || "").trim());
