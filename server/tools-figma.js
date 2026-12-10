// Tool lấy design từ link Figma và dựng thành comp After Effects (layer sửa được, đặt tên theo Figma).
import { z } from "zod";
import { parseFigmaUrl, listFrames, getNode, renderNodes, planFrame, figmaDir } from "./figma.js";

const L = (v) => JSON.stringify(v);
const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });

/** JSX dựng comp từ kế hoạch (planFrame) — tách riêng để test trên mô hình AE giả lập. */
export function buildFigmaJsx({ compName, width, height, fps, duration, layers, files }) {
  return `
  var plan = ${L(layers)}, files = ${L(files)};
  var c = app.project.items.addComp(${L(compName)}, ${Math.max(4, Math.round(width))}, ${Math.max(4, Math.round(height))}, 1, ${duration}, ${fps});
  c.bgColor = [1, 1, 1];
  var made = 0, missingFonts = [], imported = {};
  function setOpacity(l, o) { if (o < 0.999) l.property("ADBE Transform Group").property("ADBE Opacity").setValue(Math.round(o * 1000) / 10); }
  for (var i = 0; i < plan.length; i++) {
    var p = plan[i], l = null;
    if (p.kind === "rect" || p.kind === "ellipse") {
      l = c.layers.addShape();
      l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
      var G = function () { return l.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group"); };
      G().addProperty(p.kind === "ellipse" ? "ADBE Vector Shape - Ellipse" : "ADBE Vector Shape - Rect");
      if (p.stroke) G().addProperty("ADBE Vector Graphic - Stroke");
      if (p.fill) G().addProperty("ADBE Vector Graphic - Fill");
      var g = G(), sh = g.property(1);
      if (p.kind === "ellipse") sh.property("ADBE Vector Ellipse Size").setValue([p.w, p.h]);
      else { sh.property("ADBE Vector Rect Size").setValue([p.w, p.h]); if (p.radius) sh.property("ADBE Vector Rect Roundness").setValue(p.radius); }
      if (p.fill) {
        var fl = g.property("ADBE Vector Graphic - Fill");
        fl.property("ADBE Vector Fill Color").setValue(p.fill);
        if (p.fillOpacity < 0.999) fl.property("ADBE Vector Fill Opacity").setValue(p.fillOpacity * 100);
      }
      if (p.stroke) {
        var st = g.property("ADBE Vector Graphic - Stroke");
        st.property("ADBE Vector Stroke Color").setValue(p.stroke);
        st.property("ADBE Vector Stroke Width").setValue(p.strokeWidth);
      }
      l.property("ADBE Transform Group").property("ADBE Position").setValue([p.x + p.w / 2, p.y + p.h / 2]);
    } else if (p.kind === "text") {
      l = p.box ? c.layers.addBoxText([Math.ceil(p.w) + 2, Math.ceil(p.h) + 2], p.text.replace(/\\n/g, "\\r")) : c.layers.addText(p.text.replace(/\\n/g, "\\r"));
      var tp = l.property("ADBE Text Properties").property("ADBE Text Document"), d = tp.value;
      d.resetCharStyle();
      d.fontSize = p.size; d.fillColor = p.color; d.applyFill = true;
      d.font = p.font;
      d.justification = p.align === "center" ? ParagraphJustification.CENTER_JUSTIFY : p.align === "right" ? ParagraphJustification.RIGHT_JUSTIFY : ParagraphJustification.LEFT_JUSTIFY;
      if (p.tracking) d.tracking = p.tracking;
      if (p.leading) { d.autoLeading = false; d.leading = p.leading; }
      tp.setValue(d);
      if (tp.value.font !== p.font) missingFonts.push(p.font);
      // đặt đúng góc trên-trái như Figma: dời theo khung chữ thật AE tính
      var r = l.sourceRectAtTime(0, false);
      l.property("ADBE Transform Group").property("ADBE Position").setValue([p.x - r.left, p.y - r.top]);
      if (p.colorOpacity < 0.999) p.opacity = p.opacity * p.colorOpacity;
    } else if (p.kind === "image") {
      var f = files[p.nodeId];
      if (!f) continue;
      var item = imported[f];
      if (!item) item = imported[f] = app.project.importFile(new ImportOptions(new File(f)));
      l = c.layers.add(item);
      var sc = p.w / item.width * 100;
      l.property("ADBE Transform Group").property("ADBE Scale").setValue([sc, sc]);
      l.property("ADBE Transform Group").property("ADBE Position").setValue([p.x + p.w / 2, p.y + p.h / 2]);
    }
    if (!l) continue;
    l.name = p.name;
    setOpacity(l, p.opacity);
    made++;
  }
  c.openInViewer();
  var uniq = [], seen = {};
  for (var m = 0; m < missingFonts.length; m++) if (!seen[missingFonts[m]]) { seen[missingFonts[m]] = 1; uniq.push(missingFonts[m]); }
  return { comp: c.name, size: [c.width, c.height], layers: made, missingFonts: uniq };
`;
}

/**
 * @param {Function} def
 * @param {{ runJsx: Function, dryRun?: boolean }} h
 */
export function addFigmaTools(def, { runJsx, dryRun }) {
  def(
    "ae_figma_import",
    "Lấy design từ link Figma (figma.com/design/…?node-id=…) và dựng thành comp After Effects cùng kích thước: chữ → text layer sửa được (font, cỡ, màu, căn lề, giãn chữ), hình chữ nhật/ellipse màu phẳng → shape layer, vector/ảnh/gradient/phần xoay/mask → ảnh PNG render từ Figma. Layer đặt tên theo Figma, thứ tự chồng giữ nguyên, sẵn sàng để animate. Link không có node-id → trả về danh sách frame để chọn (truyền frame là id hoặc tên). mode 'flat' = cả frame thành một ảnh. Cần Figma token (cài đặt của panel / extension).",
    {
      url: z.string().describe("link Figma"),
      frame: z.string().optional().describe("id (12:34) hoặc tên frame, khi link không có node-id"),
      mode: z.enum(["layers", "flat"]).default("layers"),
      compName: z.string().optional(),
      fps: z.number().positive().default(30),
      duration: z.number().positive().default(10),
      scale: z.number().min(1).max(4).default(2).describe("độ nét ảnh render từ Figma (2 = Retina)"),
    },
    async (a) => {
      const { fileKey, nodeId: linkNode } = parseFigmaUrl(a.url);
      if (dryRun) {
        const plan = { width: 1920, height: 1080, layers: [{ kind: "rect", name: "BG", x: 0, y: 0, w: 1920, h: 1080, radius: 0, fill: [1, 1, 1], fillOpacity: 1, stroke: null, strokeWidth: 0, opacity: 1 }, { kind: "text", name: "Title", x: 100, y: 100, w: 400, h: 60, text: "Hi", font: "Inter-Bold", size: 48, color: [0, 0, 0], colorOpacity: 1, align: "left", tracking: 0, leading: null, box: true, opacity: 1 }, { kind: "image", name: "Logo", nodeId: "1:2", x: 10, y: 10, w: 50, h: 50, opacity: 1 }] };
        return text(await runJsx(buildFigmaJsx({ compName: "Figma", width: 1920, height: 1080, fps: a.fps, duration: a.duration, layers: plan.layers, files: { "1:2": "/tmp/x.png" } }), { undoName: "Claude: Figma" }));
      }
      let nodeId = linkNode;
      if (!nodeId || a.frame) {
        const { file, frames } = await listFrames(fileKey);
        if (a.frame) {
          const want = a.frame.replace(/-/g, ":");
          const hit = frames.find((f) => f.id === want) || frames.find((f) => f.name.toLowerCase() === a.frame.toLowerCase());
          if (!hit) return text({ file, error: `Không có frame "${a.frame}".`, frames });
          nodeId = hit.id;
        } else if (!nodeId) {
          if (frames.length === 1) nodeId = frames[0].id;
          else return text({ file, chooseFrame: "Link không chỉ tới frame nào: hỏi người dùng chọn frame rồi gọi lại với frame.", frames });
        }
      }
      const { file, node } = await getNode(fileKey, nodeId);
      const plan = planFrame(node, { mode: a.mode });
      const files = plan.rasterIds.length ? await renderNodes(fileKey, plan.rasterIds, figmaDir(fileKey), a.scale) : {};
      const res = await runJsx(
        buildFigmaJsx({ compName: a.compName || node.name, width: plan.width, height: plan.height, fps: a.fps, duration: a.duration, layers: plan.layers, files }),
        { undoName: `Claude: Figma ${node.name}` }
      );
      return text({
        ...res, figmaFile: file, frame: node.name,
        kinds: plan.layers.reduce((m, l) => ((m[l.kind] = (m[l.kind] || 0) + 1), m), {}),
        imagesSavedIn: plan.rasterIds.length ? figmaDir(fileKey) : undefined,
        notes: [...plan.notes, ...(res.missingFonts?.length ? [`Thiếu font trên máy (AE dùng font thay thế): ${res.missingFonts.join(", ")}`] : [])],
      });
    }
  );
}
