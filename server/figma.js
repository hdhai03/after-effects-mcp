// Lấy design từ Figma qua REST API (token cá nhân) và lập kế hoạch dựng lại trong After Effects:
// chữ → text layer sửa được, hình chữ nhật/ellipse màu phẳng → shape layer, phần còn lại (vector, ảnh, gradient,
// xoay, mask) → render PNG từ Figma rồi import. Dùng chung cho MCP server và panel.
import fs from "fs";
import path from "path";
import { httpGet } from "./net.js";
import { dataDir } from "./userdata.js";

export const figmaToken = () => (process.env.FIGMA_TOKEN || process.env.FIGMA_ACCESS_TOKEN || "").trim();
const apiBase = () => process.env.FIGMA_API_BASE || "https://api.figma.com";

/** Link Figma → { fileKey, nodeId } (node-id "12-34" → "12:34"; link branch dùng branchKey). */
export function parseFigmaUrl(link) {
  let u;
  try { u = new URL(String(link).trim()); } catch { throw new Error("Link Figma không hợp lệ."); }
  if (!/(^|\.)figma\.com$/.test(u.hostname)) throw new Error("Không phải link figma.com.");
  const parts = u.pathname.split("/").filter(Boolean);
  const i = parts.findIndex((p) => ["design", "file", "proto", "board"].includes(p));
  if (i < 0 || !parts[i + 1]) throw new Error("Link Figma không có mã file (dạng figma.com/design/<mã>/...).");
  let fileKey = parts[i + 1];
  if (parts[i + 2] === "branch" && parts[i + 3]) fileKey = parts[i + 3];
  const raw = u.searchParams.get("node-id");
  return { fileKey, nodeId: raw ? decodeURIComponent(raw).replace(/-/g, ":") : null };
}

async function api(pathname) {
  const token = figmaToken();
  if (!token) {
    throw new Error("Chưa có Figma token. Tạo ở Figma → Settings → Security → Personal access tokens (quyền File content: Read-only), rồi dán vào ⚙ của panel (hoặc phần cài đặt extension trong Claude Desktop).");
  }
  const r = await httpGet(apiBase() + pathname, { secretHeaders: { "X-Figma-Token": token } });
  const body = r.body.toString("utf8");
  if (r.status === 403 || r.status === 401) throw new Error("Figma từ chối: token không hợp lệ, hết hạn, hoặc không có quyền xem file này.");
  if (r.status === 404) throw new Error("Không tìm thấy file hoặc frame trên Figma (kiểm tra link).");
  if (r.status === 429) throw new Error("Figma tạm giới hạn số lần gọi. Thử lại sau ít phút.");
  if (r.status !== 200) throw new Error(`Figma trả về lỗi ${r.status}: ${body.slice(0, 200)}`);
  return JSON.parse(body);
}

/** Các frame cấp cao nhất của file (khi link không chỉ tới frame nào). */
export async function listFrames(fileKey) {
  const f = await api(`/v1/files/${fileKey}?depth=2`);
  const out = [];
  for (const page of f.document.children || []) {
    for (const n of page.children || []) {
      if (!["FRAME", "COMPONENT", "COMPONENT_SET", "SECTION", "GROUP", "INSTANCE"].includes(n.type)) continue;
      const b = n.absoluteBoundingBox || {};
      out.push({ page: page.name, id: n.id, name: n.name, type: n.type, size: [Math.round(b.width || 0), Math.round(b.height || 0)] });
    }
  }
  return { file: f.name, frames: out };
}

export async function getNode(fileKey, nodeId) {
  const r = await api(`/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}`);
  const n = r.nodes && r.nodes[nodeId];
  if (!n || !n.document) throw new Error(`Không tìm thấy node ${nodeId} trong file.`);
  return { file: r.name, node: n.document };
}

/** Render PNG các node từ Figma và tải về `dir`; trả về id → đường dẫn file. */
export async function renderNodes(fileKey, ids, dir, scale = 2) {
  const out = {};
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const r = await api(`/v1/images/${fileKey}?ids=${encodeURIComponent(chunk.join(","))}&format=png&scale=${scale}`);
    if (r.err) throw new Error(`Figma không render được ảnh: ${r.err}`);
    for (const id of chunk) {
      const url = r.images && r.images[id];
      if (!url) continue; // node rỗng / không render được
      const img = await httpGet(url);
      if (img.status !== 200) throw new Error(`Tải ảnh từ Figma lỗi ${img.status}.`);
      const file = path.join(dir, id.replace(/[^\w-]+/g, "_") + ".png");
      fs.writeFileSync(file, img.body);
      out[id] = file;
    }
  }
  return out;
}

export const figmaDir = (fileKey) => path.join(dataDir(), "figma", fileKey);

// ---------- Lập kế hoạch layer ----------
const visible = (p) => p && p.visible !== false;
const solid = (fills) => (fills || []).filter(visible).filter((f) => f.type === "SOLID");
const rgb = (c) => [c.r, c.g, c.b].map((v) => Math.round(v * 1000) / 1000);
const VECTORISH = new Set(["VECTOR", "BOOLEAN_OPERATION", "STAR", "LINE", "POLYGON", "REGULAR_POLYGON"]);
const CONTAINER = new Set(["FRAME", "GROUP", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SECTION"]);

function rotated(n) {
  const t = n.relativeTransform;
  return !!(t && Math.abs(t[0][1]) > 1e-3) || !!(n.rotation && Math.abs(n.rotation) > 1e-3);
}
function hasComplexPaint(n) {
  const fills = (n.fills || []).filter(visible);
  return fills.some((f) => f.type !== "SOLID") || fills.length > 1 || (n.strokes || []).filter(visible).some((s) => s.type !== "SOLID");
}
const hasEffects = (n) => (n.effects || []).some(visible);

/**
 * @param {any} frame node Figma (frame/group…) cần dựng
 * @param {{ mode?: "layers" | "flat", maxLayers?: number }} opts
 * @returns {{ width: number, height: number, layers: any[], rasterIds: string[], notes: string[] }}
 */
export function planFrame(frame, { mode = "layers", maxLayers = 300 } = {}) {
  const box = frame.absoluteBoundingBox;
  if (!box) throw new Error("Node này không có kích thước (không phải frame/group?).");
  const ox = box.x, oy = box.y;
  const W = Math.round(box.width), H = Math.round(box.height);
  const layers = [], rasterIds = [], notes = new Set();
  const geo = (n) => {
    const b = n.absoluteBoundingBox;
    return { x: b.x - ox, y: b.y - oy, w: b.width, h: b.height };
  };
  const raster = (n, op, why) => {
    layers.push({ kind: "image", name: n.name, nodeId: n.id, opacity: op, ...geo(n) });
    rasterIds.push(n.id);
    if (why) notes.add(why);
  };
  if (mode === "flat") {
    raster(frame, 1);
    return { width: W, height: H, layers, rasterIds, notes: [] };
  }

  const walk = (n, op, isRoot) => {
    if (!visible(n) || !n.absoluteBoundingBox) return;
    if (layers.length >= maxLayers) { notes.add(`Frame có quá nhiều phần tử: chỉ dựng ${maxLayers} layer đầu (dùng mode "flat" hoặc chọn frame nhỏ hơn).`); return; }
    const o = op * (n.opacity ?? 1);
    if (n.type === "TEXT") {
      if (rotated(n)) return raster(n, o, "Chữ bị xoay được chuyển thành ảnh.");
      const s = n.style || {};
      const fill = solid(n.fills)[0];
      if (n.styleOverrideTable && Object.keys(n.styleOverrideTable).length) notes.add("Chữ có nhiều kiểu (đậm/màu riêng từng đoạn): dựng theo kiểu chính, cần chỉnh tay.");
      if (hasEffects(n)) notes.add("Bỏ qua bóng đổ/blur trên chữ.");
      let text = n.characters || "";
      if (s.textCase === "UPPER") text = text.toUpperCase();
      if (s.textCase === "LOWER") text = text.toLowerCase();
      layers.push({
        kind: "text", name: n.name, opacity: o, ...geo(n), text,
        font: s.fontPostScriptName || `${(s.fontFamily || "").replace(/\s+/g, "")}-${(s.fontStyle || "Regular").replace(/\s+/g, "")}`,
        family: s.fontFamily, style: s.fontStyle, size: s.fontSize || 16,
        color: fill ? rgb(fill.color) : [0, 0, 0], colorOpacity: fill ? (fill.opacity ?? 1) * (fill.color.a ?? 1) : 1,
        align: { CENTER: "center", RIGHT: "right", JUSTIFIED: "left" }[s.textAlignHorizontal] || "left",
        tracking: s.letterSpacing && s.fontSize ? Math.round((s.letterSpacing / s.fontSize) * 1000) : 0,
        leading: s.lineHeightPx || null,
        box: n.textAutoResize !== "WIDTH_AND_HEIGHT",
      });
      return;
    }
    if (VECTORISH.has(n.type) || rotated(n)) return raster(n, o, "Vector / phần tử xoay được chuyển thành ảnh PNG từ Figma.");
    if ((n.type === "RECTANGLE" || n.type === "ELLIPSE") && !hasComplexPaint(n)) {
      const fill = solid(n.fills)[0], stroke = solid(n.strokes)[0];
      if (!fill && !stroke) return;
      if (hasEffects(n)) notes.add("Bỏ qua bóng đổ/blur trên hình khối.");
      layers.push({
        kind: n.type === "ELLIPSE" ? "ellipse" : "rect", name: n.name, opacity: o, ...geo(n),
        radius: n.cornerRadius || (n.rectangleCornerRadii ? Math.max(...n.rectangleCornerRadii) : 0),
        fill: fill ? rgb(fill.color) : null, fillOpacity: fill ? (fill.opacity ?? 1) * (fill.color.a ?? 1) : 0,
        stroke: stroke ? rgb(stroke.color) : null, strokeWidth: stroke ? n.strokeWeight || 1 : 0,
      });
      return;
    }
    if (n.type === "RECTANGLE" || n.type === "ELLIPSE") return raster(n, o, "Hình có ảnh / gradient được chuyển thành ảnh PNG.");
    if (CONTAINER.has(n.type)) {
      const kids = (n.children || []).filter(visible);
      if (kids.some((k) => k.isMask)) return raster(n, o, "Nhóm có mask được chuyển thành ảnh.");
      const fills = (n.fills || []).filter(visible);
      if (fills.length) {
        if (hasComplexPaint(n)) {
          // nền ảnh/gradient: render riêng frame này thì sẽ dính cả con → dựng cả nhóm thành ảnh
          return raster(n, o, "Frame có nền ảnh/gradient được chuyển thành ảnh (kèm nội dung bên trong).");
        }
        const f = fills[0];
        if (hasEffects(n)) notes.add("Bỏ qua bóng đổ của frame/card.");
        layers.push({
          kind: "rect", name: isRoot ? `${n.name} (nền)` : n.name, opacity: o, ...geo(n),
          radius: n.cornerRadius || 0, fill: rgb(f.color), fillOpacity: (f.opacity ?? 1) * (f.color.a ?? 1), stroke: null, strokeWidth: 0,
        });
      }
      for (const k of kids) walk(k, o, false);
      return;
    }
    raster(n, o);
  };
  walk(frame, 1, true);
  return { width: W, height: H, layers, rasterIds, notes: [...notes] };
}
