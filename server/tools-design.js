// Kiến thức design (ae_knowledge) và mẫu chuyển động dựng sẵn cho video SaaS / explainer (ae_motion_pattern).
import { z } from "zod";
import fs from "fs";
import path from "path";
import { KNOWLEDGE } from "./knowledge.js";
import { knowledgeDir, recipeSlug } from "./userdata.js";
import { resolveCurve, bezierExpressionFn } from "./easing.js";

const L = (v) => JSON.stringify(v);
const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });

function userTopics() {
  const dir = knowledgeDir();
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => {
    const body = fs.readFileSync(path.join(dir, f), "utf8");
    return { topic: f.replace(/\.md$/, ""), title: (body.match(/^#\s+(.+)$/m) || [])[1] || f, file: path.join(dir, f), chars: body.length };
  });
}

export const PATTERNS = {
  counter: "số đếm chạy từ from tới to (prefix/suffix, số lẻ, dấu phân cách nghìn) — số liệu, KPI",
  bar_chart: "biểu đồ cột mọc từ đáy lệch nhịp (values, labels, region)",
  zoom_to_region: "zoom vào một vùng của layer UI/ảnh chụp (layer, region) rồi giữ và zoom ra",
  cursor_click: "con trỏ chuột di chuyển cong qua các điểm (points) rồi click có gợn sóng",
  callout: "khung viền vẽ ra quanh một vùng (region) + nhãn chữ (text) + đường nối",
  toast: "thẻ thông báo trượt vào từ góc (text, subtitle), giữ rồi trượt ra",
  typing: "chữ gõ từng ký tự với con trỏ nhấp nháy (text)",
  checklist: "danh sách mục hiện lần lượt với dấu tích vẽ ra (items)",
  browser_frame: "khung cửa sổ trình duyệt bo góc quanh một layer ảnh chụp UI (layer), layer được gắn vào khung",
  shape_wipe: "chuyển cảnh: khối màu quét ngang che màn hình rồi mở ra (đổi cảnh ở giữa)",
  circle_reveal: "chuyển cảnh: layer hiện ra qua vòng tròn nở từ một điểm (layer, point)",
};

/**
 * @param {Function} def
 * @param {{ runJsx: Function, compArg: any, layerArg: any, curveArg: any }} h
 */
export function addDesignTools(def, { runJsx, compArg, layerArg, curveArg }) {
  def(
    "ae_knowledge",
    "Kiến thức design & motion để làm đúng nghề: design (bố cục, lưới, chữ, màu, nhịp), saas (video giới thiệu phần mềm: cấu trúc, diễn hoạ UI, thông số micro-interaction, style Stripe/Linear/Apple…), explainer (cấu trúc, storyboard, minh hoạ, kinetic type, chuyển cảnh liền mạch), workflow (brief → xuất file), cộng các chủ đề người dùng tự thêm. ĐỌC chủ đề liên quan trước khi lên kế hoạch một video SaaS/explainer. add: lưu kiến thức mới người dùng dạy (vd từ khoá học, quy chuẩn công ty) vào chủ đề của họ.",
    {
      action: z.enum(["list", "read", "add"]).default("list"),
      topic: z.string().optional().describe("design | saas | explainer | workflow | chủ đề người dùng"),
      text: z.string().optional().describe("add: nội dung markdown cần lưu"),
    },
    async (a) => {
      if (a.action === "list") {
        return text({
          builtIn: Object.entries(KNOWLEDGE).map(([k, v]) => ({ topic: k, title: v.title, summary: v.summary })),
          yours: userTopics().map(({ topic, title, chars }) => ({ topic, title, chars })),
          folder: knowledgeDir(),
        });
      }
      if (!a.topic) throw new Error("Thiếu topic.");
      const slug = KNOWLEDGE[a.topic] ? a.topic : recipeSlug(a.topic);
      const file = path.join(knowledgeDir(), slug + ".md");
      if (a.action === "add") {
        if (!a.text) throw new Error("Thiếu text.");
        fs.mkdirSync(knowledgeDir(), { recursive: true });
        const head = fs.existsSync(file) ? "" : `# ${KNOWLEDGE[slug] ? KNOWLEDGE[slug].title + " — ghi chú thêm" : a.topic}\n\n`;
        fs.appendFileSync(file, head + a.text.trim() + "\n\n");
        return text({ saved: file });
      }
      const built = KNOWLEDGE[slug];
      const mine = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
      if (!built && !mine) throw new Error(`Không có chủ đề "${a.topic}". Có: ${[...Object.keys(KNOWLEDGE), ...userTopics().map((t) => t.topic)].join(", ")}`);
      return text([built ? built.body : "", mine ? `\n\n---\n## Kiến thức người dùng thêm (ưu tiên hơn phần trên)\n\n${mine}` : ""].join(""));
    }
  );

  const pt = z.array(z.number()).length(2);
  def(
    "ae_motion_pattern",
    `Dựng sẵn một mẫu chuyển động hay dùng cho video SaaS / explainer, đã có easing và nhịp chuẩn (xem ae_knowledge saas/explainer). pattern: ${Object.entries(PATTERNS).map(([k, v]) => `${k} = ${v}`).join("; ")}. Toạ độ theo comp (px); region = [x, y, w, h]. Màu dạng #RRGGBB. Các layer tạo ra có tên rõ ràng để chỉnh tiếp.`,
    {
      comp: compArg,
      pattern: z.enum(Object.keys(PATTERNS)),
      start: z.number().min(0).default(0).describe("giây bắt đầu"),
      duration: z.number().positive().optional().describe("thời lượng chuyển động chính (mặc định theo mẫu)"),
      curve: curveArg,
      layer: layerArg.optional().describe("zoom_to_region, browser_frame, circle_reveal"),
      region: z.array(z.number()).length(4).optional().describe("[x, y, w, h]"),
      points: z.array(pt).min(1).optional().describe("cursor_click: các điểm con trỏ đi qua (điểm cuối = chỗ click)"),
      point: pt.optional().describe("circle_reveal: tâm vòng tròn"),
      position: pt.optional().describe("vị trí (counter, typing: tâm/gốc chữ; checklist: góc trên-trái)"),
      text: z.string().optional(),
      subtitle: z.string().optional(),
      items: z.array(z.string()).optional(),
      values: z.array(z.number()).optional(),
      labels: z.array(z.string()).optional(),
      from: z.number().default(0),
      to: z.number().optional(),
      decimals: z.number().int().min(0).max(4).default(0),
      prefix: z.string().default(""),
      suffix: z.string().default(""),
      separator: z.string().default(","),
      hold: z.number().min(0).default(1.5).describe("giây giữ (zoom_to_region, toast)"),
      zoomOut: z.boolean().default(true),
      corner: z.enum(["top-right", "top-center", "bottom-right", "bottom-center"]).default("top-right"),
      side: z.enum(["right", "left", "top", "bottom"]).default("right"),
      direction: z.enum(["left", "right"]).default("right"),
      stagger: z.number().min(0).optional(),
      fontSize: z.number().positive().optional(),
      font: z.string().optional().describe("PostScript name"),
      accent: z.string().default("#6366F1"),
      color: z.string().default("#FFFFFF").describe("màu chữ / con trỏ"),
      background: z.string().default("#FFFFFF").describe("nền thẻ (toast) / khung (browser_frame)"),
    },
    async (a) => {
      const C = (name) => resolveCurve(a.curve ?? name);
      const P = a.pattern;
      const need = (k) => { if (a[k] === undefined) throw new Error(`Mẫu ${P} cần tham số ${k}.`); };
      let body;
      const head = `
  var c = findComp(${L(a.comp)}), t0 = ${a.start}, made = [];
  function T(l) { return l.property("ADBE Transform Group"); }
  function keys(p, times, vals, curve) {
    var ks = [];
    for (var i = 0; i < times.length; i++) { var k = p.addKey(__snapT(c, times[i])); p.setValueAtKey(k, vals[i]); }
    for (var j = 0; j < times.length; j++) ks.push(p.nearestKeyIndex(__snapT(c, times[j])));
    if (curve) __curveKeys(p, ks, curve);
  }
  function slider(l, name, times, vals, curve) {
    var fx = l.property("ADBE Effect Parade").addProperty("ADBE Slider Control");
    fx.name = name;
    keys(l.property("ADBE Effect Parade").property(name).property("ADBE Slider Control-0001"), times, vals, curve);
  }
  function shapeLayer(name) {
    var l = c.layers.addShape(); l.name = name; made.push(name);
    l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
    return l;
  }
  function grp(l) { return l.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group"); }
  function addRect(l, size, radius, fill, stroke, sw) {
    grp(l).addProperty("ADBE Vector Shape - Rect");
    if (stroke) grp(l).addProperty("ADBE Vector Graphic - Stroke");
    if (fill) grp(l).addProperty("ADBE Vector Graphic - Fill");
    var g = grp(l), r = g.property("ADBE Vector Shape - Rect");
    r.property("ADBE Vector Rect Size").setValue(size);
    if (radius) r.property("ADBE Vector Rect Roundness").setValue(radius);
    if (fill) g.property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue(rgb(fill));
    if (stroke) { var st = g.property("ADBE Vector Graphic - Stroke"); st.property("ADBE Vector Stroke Color").setValue(rgb(stroke)); st.property("ADBE Vector Stroke Width").setValue(sw || 4); }
    return grp(l);
  }
  function addEllipse(l, d, fill) {
    grp(l).addProperty("ADBE Vector Shape - Ellipse"); grp(l).addProperty("ADBE Vector Graphic - Fill");
    var g = grp(l);
    g.property("ADBE Vector Shape - Ellipse").property("ADBE Vector Ellipse Size").setValue([d, d]);
    g.property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue(rgb(fill));
    return g;
  }
  function addPath(l, verts, closed, stroke, sw, fill) {
    grp(l).addProperty("ADBE Vector Shape - Group");
    if (stroke) grp(l).addProperty("ADBE Vector Graphic - Stroke");
    if (fill) grp(l).addProperty("ADBE Vector Graphic - Fill");
    var g = grp(l), s = new Shape(), z = [];
    for (var i = 0; i < verts.length; i++) z.push([0, 0]);
    s.vertices = verts; s.inTangents = z; s.outTangents = z; s.closed = closed;
    g.property("ADBE Vector Shape - Group").property("ADBE Vector Shape").setValue(s);
    if (stroke) { var st = g.property("ADBE Vector Graphic - Stroke"); st.property("ADBE Vector Stroke Color").setValue(rgb(stroke)); st.property("ADBE Vector Stroke Width").setValue(sw); st.property("ADBE Vector Stroke Line Cap").setValue(2); st.property("ADBE Vector Stroke Line Join").setValue(2); }
    if (fill) g.property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue(rgb(fill));
    return grp(l);
  }
  function drawOn(l, t, d, curve) {
    l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Filter - Trim");
    var e = l.property("ADBE Root Vectors Group").property("ADBE Vector Filter - Trim").property("ADBE Vector Trim End");
    keys(e, [t, t + d], [0, 100], curve);
  }
  function textLayer(name, str, size, color, just) {
    var l = c.layers.addText(str); l.name = name; made.push(name);
    var tp = l.property("ADBE Text Properties").property("ADBE Text Document"), d = tp.value;
    d.resetCharStyle(); d.fontSize = size; d.fillColor = rgb(color); d.applyFill = true;
    ${a.font ? `d.font = ${L(a.font)};` : ""}
    d.justification = just === "left" ? ParagraphJustification.LEFT_JUSTIFY : ParagraphJustification.CENTER_JUSTIFY;
    tp.setValue(d);
    return l;
  }
  function popIn(l, t, d) {
    keys(T(l).property("ADBE Scale"), [t, t + d], [[0, 0], [100, 100]], ${L(resolveCurve("easeOutBack"))});
  }
  function fadeIn(l, t, d) { keys(T(l).property("ADBE Opacity"), [t, t + d], [0, 100], ${L(resolveCurve("easeOutCubic"))}); }
`;
      if (P === "counter") {
        need("to");
        const d = a.duration ?? 1.4;
        // số chạy bằng KEYFRAME trên Slider "Value" (sửa nhịp/easing ngay trên timeline); expression chỉ định dạng số
        const expr = `var v = effect("Value")("ADBE Slider Control-0001");
var s = v.toFixed(${a.decimals}).split(".");
s[0] = s[0].replace(/\\B(?=(\\d{3})+(?!\\d))/g, ${L(a.separator)});
${L(a.prefix)} + s.join(".") + ${L(a.suffix)}`;
        body = `
  var l = textLayer("Counter", ${L(a.prefix + a.to + a.suffix)}, ${a.fontSize ?? 160}, ${L(a.color)}, "center");
  T(l).property("ADBE Position").setValue(${a.position ? L(a.position) : "[c.width / 2, c.height / 2]"});
  slider(l, "Value", [t0, t0 + ${d}], [${a.from}, ${a.to}], ${L(C("easeOutExpo"))});
  l.property("ADBE Text Properties").property("ADBE Text Document").expression = ${L(expr)};
  fadeIn(l, t0, 0.3);
  return { pattern: "counter", layers: made, from: t0, to: t0 + ${d}, control: "Slider 'Value' (keyframe)" };`;
      } else if (P === "bar_chart") {
        need("values");
        const d = a.duration ?? 0.7, st = a.stagger ?? 0.08;
        body = `
  var vals = ${L(a.values)}, labels = ${L(a.labels || [])}, max = 0;
  for (var i = 0; i < vals.length; i++) if (vals[i] > max) max = vals[i];
  var R = ${a.region ? L(a.region) : "[c.width * 0.2, c.height * 0.25, c.width * 0.6, c.height * 0.5]"};
  var n = vals.length, slot = R[2] / n, bw = slot * 0.6;
  for (var b = 0; b < n; b++) {
    var h = max ? vals[b] / max * R[3] : 0, l = shapeLayer("Bar " + (b + 1));
    var g = addRect(l, [bw, h], Math.min(12, bw / 4), ${L(a.accent)});
    g.property("ADBE Vector Shape - Rect").property("ADBE Vector Rect Position").setValue([0, -h / 2]);
    T(l).property("ADBE Position").setValue([R[0] + slot * (b + 0.5), R[1] + R[3]]);
    keys(T(l).property("ADBE Scale"), [t0 + b * ${st}, t0 + b * ${st} + ${d}], [[100, 0], [100, 100]], ${L(C("easeOutQuart"))});
    if (labels[b]) {
      var tl = textLayer("Bar label " + (b + 1), labels[b], ${a.fontSize ?? 32}, ${L(a.color)}, "center");
      T(tl).property("ADBE Position").setValue([R[0] + slot * (b + 0.5), R[1] + R[3] + ${(a.fontSize ?? 32) * 1.4}]);
      fadeIn(tl, t0 + b * ${st}, 0.4);
    }
  }
  return { pattern: "bar_chart", layers: made, from: t0, to: t0 + (n - 1) * ${st} + ${d} };`;
      } else if (P === "zoom_to_region") {
        need("layer"); need("region");
        const d = a.duration ?? 0.8;
        body = `
  var l = findLayer(c, ${L(a.layer)}), R = ${L(a.region)}, m = 1.12;
  var pos = T(l).property("ADBE Position"), sc = T(l).property("ADBE Scale");
  var p0 = pos.numKeys ? pos.valueAtTime(t0, true) : pos.value, s0 = sc.numKeys ? sc.valueAtTime(t0, true) : sc.value;
  var k = Math.min(c.width / (R[2] * m), c.height / (R[3] * m));
  var cx = R[0] + R[2] / 2, cy = R[1] + R[3] / 2;
  var p1 = p0.slice(0); p1[0] = c.width / 2 - (cx - p0[0]) * k; p1[1] = c.height / 2 - (cy - p0[1]) * k;
  var s1 = s0.slice(0); s1[0] = s0[0] * k; s1[1] = s0[1] * k;
  var cv = ${L(C("easeInOutCubic"))}, t1 = t0 + ${d}, t2 = t1 + ${a.hold}, t3 = t2 + ${d};
  if (${L(a.zoomOut)}) { keys(pos, [t0, t1, t2, t3], [p0, p1, p1, p0], cv); keys(sc, [t0, t1, t2, t3], [s0, s1, s1, s0], cv); }
  else { keys(pos, [t0, t1], [p0, p1], cv); keys(sc, [t0, t1], [s0, s1], cv); }
  return { pattern: "zoom_to_region", layer: l.name, zoom: Math.round(k * 100) / 100, from: t0, to: ${L(a.zoomOut)} ? t3 : t1 };`;
      } else if (P === "cursor_click") {
        need("points");
        const d = a.duration ?? 0.8;
        body = `
  var pts = ${L(a.points)};
  if (pts.length === 1) pts.unshift([pts[0][0] + c.width * 0.18, pts[0][1] + c.height * 0.22]);
  var cur = shapeLayer("Cursor");
  addPath(cur, [[0, 0], [0, 34], [9, 26], [16, 41], [22, 38], [15, 24], [27, 24]], true, "#000000", 2.5, ${L(a.color)});
  var segT = ${d} / (pts.length - 1), times = [], i;
  for (i = 0; i < pts.length; i++) times.push(t0 + i * segT);
  var pp = T(cur).property("ADBE Position");
  keys(pp, times, pts, ${L(C("easeInOutCubic"))});
  // đường cong nhẹ: tiếp tuyến không gian lệch vuông góc để con trỏ không đi thẳng tuyệt đối
  for (i = 1; i <= pp.numKeys; i++) {
    if (i < pp.numKeys) {
      var a0 = pp.keyValue(i), a1 = pp.keyValue(i + 1), dx = a1[0] - a0[0], dy = a1[1] - a0[1], q = 0.25;
      try { pp.setSpatialTangentsAtKey(i, pp.keyInSpatialTangent(i), [dx / 3 - dy * q, dy / 3 + dx * q, 0]); pp.setSpatialTangentsAtKey(i + 1, [-dx / 3 - dy * q, -dy / 3 + dx * q, 0], pp.keyOutSpatialTangent(i + 1)); } catch (e) {}
    }
  }
  var tc = t0 + ${d} + 0.2, last = pts[pts.length - 1];
  keys(T(cur).property("ADBE Scale"), [tc, tc + 0.08, tc + 0.22], [[100, 100], [85, 85], [100, 100]], ${L(resolveCurve("easeOutCubic"))});
  var rp = shapeLayer("Click ripple");
  var rg = addEllipse(rp, 70, ${L(a.accent)});
  T(rp).property("ADBE Position").setValue(last);
  keys(T(rp).property("ADBE Scale"), [tc, tc + 0.4], [[0, 0], [100, 100]], ${L(resolveCurve("easeOutCubic"))});
  keys(T(rp).property("ADBE Opacity"), [tc, tc + 0.4], [60, 0], ${L(resolveCurve("easeOutQuad"))});
  cur.moveToBeginning();
  return { pattern: "cursor_click", layers: made, click: Math.round(tc * 1000) / 1000, from: t0, to: tc + 0.4 };`;
      } else if (P === "callout") {
        need("region");
        const d = a.duration ?? 0.6;
        body = `
  var R = ${L(a.region)}, side = ${L(a.side)}, pad = 8;
  var box = shapeLayer("Callout box");
  addRect(box, [R[2] + pad * 2, R[3] + pad * 2], 12, null, ${L(a.accent)}, 4);
  T(box).property("ADBE Position").setValue([R[0] + R[2] / 2, R[1] + R[3] / 2]);
  drawOn(box, t0, ${d}, ${L(C("easeInOutCubic"))});
  var gap = 90, ax, ay, lx, ly;
  if (side === "right") { ax = R[0] + R[2] + pad; ay = R[1] + R[3] / 2; lx = ax + gap; ly = ay; }
  else if (side === "left") { ax = R[0] - pad; ay = R[1] + R[3] / 2; lx = ax - gap; ly = ay; }
  else if (side === "top") { ax = R[0] + R[2] / 2; ay = R[1] - pad; lx = ax; ly = ay - gap; }
  else { ax = R[0] + R[2] / 2; ay = R[1] + R[3] + pad; lx = ax; ly = ay + gap; }
  var line = shapeLayer("Callout line");
  T(line).property("ADBE Position").setValue([0, 0]);
  addPath(line, [[ax, ay], [lx, ly]], false, ${L(a.accent)}, 3);
  drawOn(line, t0 + ${d} * 0.6, 0.3, ${L(resolveCurve("easeOutCubic"))});
  ${a.text ? `
  var lab = textLayer("Callout label", ${L(a.text)}, ${a.fontSize ?? 36}, ${L(a.color)}, side === "left" ? "center" : "left");
  var r = lab.sourceRectAtTime(t0, false), off = 14;
  var px = side === "right" ? lx + off - r.left : side === "left" ? lx - off - (r.left + r.width) : lx - (r.left + r.width / 2);
  var py = side === "top" ? ly - off - (r.top + r.height) : side === "bottom" ? ly + off - r.top : ly - (r.top + r.height / 2);
  T(lab).property("ADBE Position").setValue([px, py]);
  fadeIn(lab, t0 + ${d} * 0.6 + 0.2, 0.35);` : ""}
  return { pattern: "callout", layers: made, from: t0, to: t0 + ${d} + 0.55 };`;
      } else if (P === "toast") {
        need("text");
        const d = a.duration ?? 0.5, W = 440, H = a.subtitle ? 104 : 76;
        body = `
  var W = ${W}, H = ${H}, corner = ${L(a.corner)}, mg = 48;
  var x = corner.indexOf("right") >= 0 ? c.width - mg - W / 2 : c.width / 2;
  var y = corner.indexOf("top") === 0 ? mg + H / 2 : c.height - mg - H / 2;
  var card = shapeLayer("Toast");
  addRect(card, [W, H], 16, ${L(a.background)});
  T(card).property("ADBE Position").setValue([x, y]);
  var dot = c.layers.addShape(); dot.name = "Toast dot"; made.push("Toast dot");
  dot.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
  addEllipse(dot, 14, ${L(a.accent)});
  T(dot).property("ADBE Position").setValue([x - W / 2 + 28, y - H / 2 + (H > 80 ? 32 : H / 2)]);
  var tt = textLayer("Toast title", ${L(a.text)}, 26, "#111318", "left");
  T(tt).property("ADBE Position").setValue([x - W / 2 + 48, y - H / 2 + (H > 80 ? 41 : H / 2 + 9)]);
  ${a.subtitle ? `var ts = textLayer("Toast subtitle", ${L(a.subtitle)}, 21, "#5B6070", "left"); T(ts).property("ADBE Position").setValue([x - W / 2 + 48, y - H / 2 + 76]); ts.parent = card;` : ""}
  dot.parent = card; tt.parent = card;
  var off = corner.indexOf("right") >= 0 ? [x + W + mg * 2, y] : (corner.indexOf("top") === 0 ? [x, -H] : [x, c.height + H]);
  var tIn = t0 + ${d}, tOut = tIn + ${a.hold};
  keys(T(card).property("ADBE Position"), [t0, tIn, tOut, tOut + 0.3], [off, [x, y], [x, y], off], null);
  var pk = T(card).property("ADBE Position");
  __curveSegment(pk, 1, 2, ${L(C("easeOutBack"))}); __curveSegment(pk, 3, 4, ${L(resolveCurve("easeInCubic"))});
  return { pattern: "toast", layers: made, from: t0, to: tOut + 0.3 };`;
      } else if (P === "typing") {
        need("text");
        const cps = 18, n = a.text.length, d = a.duration ?? n / cps;
        // số ký tự hiện ra là KEYFRAME trên Slider "Characters" (tuyến tính = gõ đều); expression chỉ cắt chuỗi + con trỏ nhấp nháy
        const expr = `var full = ${L(a.text)};
var n = Math.max(0, Math.min(full.length, Math.floor(effect("Characters")("ADBE Slider Control-0001") + 0.0001)));
var blink = Math.floor((time - ${a.start}) * 2) % 2 === 0;
full.substr(0, n) + ((n < full.length || blink) ? "|" : " ")`;
        body = `
  var l = textLayer("Typing", ${L(a.text + "|")}, ${a.fontSize ?? 48}, ${L(a.color)}, "left");
  T(l).property("ADBE Position").setValue(${a.position ? L(a.position) : "[c.width * 0.25, c.height / 2]"});
  slider(l, "Characters", [t0, t0 + ${d}], [0, ${n}], null);
  l.property("ADBE Text Properties").property("ADBE Text Document").expression = ${L(expr)};
  return { pattern: "typing", layers: made, from: t0, to: t0 + ${d}, control: "Slider 'Characters' (keyframe)" };`;
      } else if (P === "checklist") {
        need("items");
        const st = a.stagger ?? 0.3, fs_ = a.fontSize ?? 40;
        body = `
  var items = ${L(a.items)}, P0 = ${a.position ? L(a.position) : "[c.width * 0.3, c.height * 0.3]"}, gap = ${fs_ * 1.8}, sz = ${fs_ * 0.9};
  for (var i = 0; i < items.length; i++) {
    var y = P0[1] + i * gap, t = t0 + i * ${st};
    var dot = c.layers.addShape(); dot.name = "Check " + (i + 1); made.push(dot.name);
    dot.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
    addEllipse(dot, sz, ${L(a.accent)});
    T(dot).property("ADBE Position").setValue([P0[0] + sz / 2, y]);
    popIn(dot, t, 0.35);
    var mk = shapeLayer("Tick " + (i + 1));
    T(mk).property("ADBE Position").setValue([P0[0] + sz / 2, y]);
    addPath(mk, [[-sz * 0.22, 0], [-sz * 0.05, sz * 0.18], [sz * 0.24, -sz * 0.16]], false, "#FFFFFF", Math.max(3, sz * 0.1));
    drawOn(mk, t + 0.18, 0.25, ${L(resolveCurve("easeOutCubic"))});
    var tl = textLayer("Item " + (i + 1), items[i], ${fs_}, ${L(a.color)}, "left");
    var r = tl.sourceRectAtTime(t, false);
    var tx = P0[0] + sz + 24 - r.left, ty = y - (r.top + r.height / 2);
    keys(T(tl).property("ADBE Position"), [t + 0.1, t + 0.5], [[tx + 20, ty], [tx, ty]], ${L(C("easeOutQuint"))});
    fadeIn(tl, t + 0.1, 0.35);
  }
  return { pattern: "checklist", layers: made, from: t0, to: t0 + (items.length - 1) * ${st} + 0.6 };`;
      } else if (P === "browser_frame") {
        need("layer");
        body = `
  var l = findLayer(c, ${L(a.layer)}), r = l.sourceRectAtTime(t0, false), s = T(l).property("ADBE Scale").value, p = T(l).property("ADBE Position").value, an = T(l).property("ADBE Anchor Point").value;
  var w = r.width * s[0] / 100, h = r.height * s[1] / 100;
  var left = p[0] + (r.left - an[0]) * s[0] / 100, top = p[1] + (r.top - an[1]) * s[1] / 100, bar = Math.max(28, Math.round(w * 0.028));
  var fr = shapeLayer(l.name + " frame");
  var g = addRect(fr, [w, h + bar], Math.max(10, Math.round(w * 0.008)), ${L(a.background)});
  T(fr).property("ADBE Position").setValue([left + w / 2, top - bar + (h + bar) / 2]);
  var d0 = Math.max(8, bar * 0.32);
  for (var k = 0; k < 3; k++) {
    fr.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
    var gg = fr.property("ADBE Root Vectors Group").property(fr.property("ADBE Root Vectors Group").numProperties).property("ADBE Vectors Group");
    gg.addProperty("ADBE Vector Shape - Ellipse"); gg.addProperty("ADBE Vector Graphic - Fill");
    gg = fr.property("ADBE Root Vectors Group").property(fr.property("ADBE Root Vectors Group").numProperties).property("ADBE Vectors Group");
    gg.property("ADBE Vector Shape - Ellipse").property("ADBE Vector Ellipse Size").setValue([d0, d0]);
    gg.property("ADBE Vector Shape - Ellipse").property("ADBE Vector Ellipse Position").setValue([-w / 2 + bar * 0.6 + k * d0 * 1.7, -(h + bar) / 2 + bar / 2]);
    gg.property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue(rgb(["#FF5F57", "#FEBC2E", "#28C840"][k]));
  }
  fr.moveAfter(l);
  l.parent = fr;
  return { pattern: "browser_frame", layers: made, frame: fr.name, size: [Math.round(w), Math.round(h + bar)], note: "Animate layer khung để cả cửa sổ chuyển động cùng nội dung." };`;
      } else if (P === "shape_wipe") {
        const d = a.duration ?? 0.9;
        body = `
  var l = shapeLayer("Transition wipe");
  addRect(l, [c.width * 1.2, c.height * 1.2], 0, ${L(a.accent)});
  var dir = ${L(a.direction)} === "right" ? 1 : -1, W = c.width * 1.2, y = c.height / 2;
  keys(T(l).property("ADBE Position"), [t0, t0 + ${d} / 2, t0 + ${d}], [[c.width / 2 - dir * W, y], [c.width / 2, y], [c.width / 2 + dir * W, y]], null);
  var p = T(l).property("ADBE Position");
  __curveSegment(p, 1, 2, ${L(C("easeInQuart"))}); __curveSegment(p, 2, 3, ${L(resolveCurve("easeOutQuart"))});
  l.inPoint = t0; l.outPoint = t0 + ${d};
  l.moveToBeginning();
  return { pattern: "shape_wipe", layers: made, cutAt: Math.round((t0 + ${d} / 2) * 1000) / 1000, note: "Đổi cảnh (cắt layer cảnh cũ / bắt đầu cảnh mới) đúng lúc cutAt, khi khối màu che kín màn hình." };`;
      } else if (P === "circle_reveal") {
        need("layer");
        const d = a.duration ?? 0.8;
        body = `
  var l = findLayer(c, ${L(a.layer)}), pt = ${a.point ? L(a.point) : "[c.width / 2, c.height / 2]"};
  var r = l.sourceRectAtTime(t0, false), an = T(l).property("ADBE Anchor Point").value, pp = T(l).property("ADBE Position").value, sc = T(l).property("ADBE Scale").value;
  var lx = an[0] + (pt[0] - pp[0]) * 100 / sc[0], ly = an[1] + (pt[1] - pp[1]) * 100 / sc[1];
  l.property("ADBE Mask Parade").addProperty("ADBE Mask Atom");
  var m = l.property("ADBE Mask Parade").property(l.property("ADBE Mask Parade").numProperties);
  m.name = "Circle reveal";
  var s = new Shape(), k = 0.5523;
  s.vertices = [[lx, ly - 1], [lx + 1, ly], [lx, ly + 1], [lx - 1, ly]];
  s.inTangents = [[-k, 0], [0, -k], [k, 0], [0, k]]; s.outTangents = [[k, 0], [0, k], [-k, 0], [0, -k]]; s.closed = true;
  m.property("ADBE Mask Shape").setValue(s);
  var far = Math.sqrt(Math.pow(Math.max(lx - r.left, r.left + r.width - lx), 2) + Math.pow(Math.max(ly - r.top, r.top + r.height - ly), 2));
  keys(m.property("ADBE Mask Offset"), [t0, t0 + ${d}], [0, far], ${L(C("easeInOutCubic"))});
  return { pattern: "circle_reveal", layer: l.name, from: t0, to: t0 + ${d} };`;
      }
      // tô màu lớp chuyển động cho mọi key vừa tạo (layer mới: đoạn đầu = vào, đoạn quay về giá trị ban đầu = ra)
      const ROLE = { zoom_to_region: "camera", cursor_click: "action", shape_wipe: "transition", circle_reveal: "transition" }[P] || null;
      const wrapped = `${head}
  var __res = (function () {${body}
  })();
  var __ls = [];
  for (var mi = 0; mi < made.length; mi++) __ls.push(c.layer(made[mi]));
  if (__res.layer) __ls.push(c.layer(__res.layer));
  for (var li = 0; li < __ls.length; li++) {
    var LL = __ls[li];
    __walkProps(LL, function (p) {
      if (!p.numKeys || p.matchName === "ADBE Marker") return;
      for (var k = 1; k <= p.numKeys; k++) {
        if (__keyLabelOf(p, k)) continue;
        var role = ${L(ROLE)};
        if (!role) role = (k <= 2 && p.numKeys > 1) ? "in" : (k === p.numKeys && __valEq(p.keyValue(k), p.keyValue(1)) ? "out" : (k === p.numKeys - 1 && p.numKeys > 3 && __valEq(p.keyValue(p.numKeys), p.keyValue(1)) ? "out" : "action"));
        __setKeyRole(p, k, role);
      }
    }, 8);
  }
  return __res;`;
      return text(await runJsx(wrapped, { undoName: `Claude: ${P}` }));
    }
  );
}
