// Dựng design từ Figma: phân tích link, lập kế hoạch layer, gọi Figma API giả lập, dựng comp trên mô hình AE giả lập.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-figma-data-"));
process.env.AE_MCP_DATA_DIR = dataDir;
const { parseFigmaUrl, planFrame } = await import("../server/figma.js");
const { createTools } = await import("../server/tools.js");
const { createAe } = await import("./ae-sim.mjs");

const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);
let passed = 0;
const ok = (n) => { passed++; console.log("ok -", n); };

// ---- Link ----
eq(parseFigmaUrl("https://www.figma.com/design/AbC123/Landing-Page?node-id=12-34&t=x"), { fileKey: "AbC123", nodeId: "12:34" });
eq(parseFigmaUrl("https://figma.com/file/KEY9/x"), { fileKey: "KEY9", nodeId: null });
eq(parseFigmaUrl("https://www.figma.com/design/MAIN/branch/BR77/Name?node-id=1%3A2"), { fileKey: "BR77", nodeId: "1:2" });
assert.throws(() => parseFigmaUrl("https://example.com/design/x"), /Không phải link figma/);
assert.throws(() => parseFigmaUrl("hello"), /không hợp lệ/);
ok("phân tích link Figma (design, file, branch, node-id 12-34 → 12:34)");

// ---- Một frame Figma mẫu (cấu trúc theo REST API) ----
const bb = (x, y, w, h) => ({ x: 1000 + x, y: 500 + y, width: w, height: h });
const FRAME = {
  id: "1:1", name: "Hero", type: "FRAME", absoluteBoundingBox: bb(0, 0, 1920, 1080),
  fills: [{ type: "SOLID", color: { r: 0.05, g: 0.05, b: 0.1, a: 1 } }],
  children: [
    { id: "1:2", name: "Card", type: "RECTANGLE", absoluteBoundingBox: bb(100, 200, 600, 400), cornerRadius: 24, fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 0.5 }], effects: [{ type: "DROP_SHADOW", visible: true }] },
    { id: "1:3", name: "Tiêu đề", type: "TEXT", absoluteBoundingBox: bb(140, 240, 520, 80), characters: "Xin chào", textAutoResize: "HEIGHT",
      style: { fontFamily: "Inter", fontPostScriptName: "Inter-Bold", fontStyle: "Bold", fontSize: 64, textAlignHorizontal: "CENTER", letterSpacing: -1.28, lineHeightPx: 72, textCase: "UPPER" },
      fills: [{ type: "SOLID", color: { r: 1, g: 0.35, b: 0.12, a: 1 } }] },
    { id: "1:4", name: "Logo", type: "VECTOR", absoluteBoundingBox: bb(1700, 40, 120, 120), fills: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }] },
    { id: "1:5", name: "Ảnh", type: "RECTANGLE", absoluteBoundingBox: bb(800, 200, 900, 600), fills: [{ type: "IMAGE", imageRef: "x" }] },
    { id: "1:6", name: "Ẩn", type: "RECTANGLE", visible: false, absoluteBoundingBox: bb(0, 0, 10, 10), fills: [] },
    { id: "1:7", name: "Nhóm nút", type: "GROUP", absoluteBoundingBox: bb(140, 500, 200, 56), opacity: 0.8, fills: [], children: [
      { id: "1:8", name: "Nút", type: "RECTANGLE", absoluteBoundingBox: bb(140, 500, 200, 56), cornerRadius: 28, fills: [{ type: "SOLID", color: { r: 1, g: 0.35, b: 0.12, a: 1 } }], strokes: [{ type: "SOLID", color: { r: 1, g: 1, b: 1, a: 1 } }], strokeWeight: 2 },
      { id: "1:9", name: "Chấm", type: "ELLIPSE", absoluteBoundingBox: bb(150, 510, 36, 36), opacity: 0.5, fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }] },
    ] },
  ],
};

const plan = planFrame(FRAME);
eq([plan.width, plan.height], [1920, 1080]);
eq(plan.layers.map((l) => [l.kind, l.name]), [["rect", "Hero (nền)"], ["rect", "Card"], ["text", "Tiêu đề"], ["image", "Logo"], ["image", "Ảnh"], ["rect", "Nút"], ["ellipse", "Chấm"]]);
const t = plan.layers[2];
eq([t.x, t.y, t.text, t.font, t.size, t.align, t.tracking, t.leading, t.box], [140, 240, "XIN CHÀO", "Inter-Bold", 64, "center", -20, 72, true]);
eq([plan.layers[1].radius, plan.layers[1].fillOpacity], [24, 0.5]);
eq([plan.layers[5].opacity, plan.layers[5].stroke, plan.layers[6].opacity], [0.8, [1, 1, 1], 0.4]); // độ mờ nhóm nhân xuống con
eq(plan.rasterIds, ["1:4", "1:5"]);
assert.ok(plan.notes.some((n) => /bóng đổ/.test(n)) && plan.notes.some((n) => /Vector/.test(n)));
eq(planFrame(FRAME, { mode: "flat" }).layers.map((l) => [l.kind, l.nodeId]), [["image", "1:1"]]);
ok("lập kế hoạch: nền, shape (bo góc, độ mờ, viền), text (font, căn giữa, giãn chữ, chữ hoa), vector/ảnh → PNG, bỏ layer ẩn, độ mờ nhóm");

// ---- Toàn bộ tool với Figma API giả lập ----
const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64");
const seen = [];
const img = http.createServer((req, res) => { seen.push({ host: "img", url: req.url, token: req.headers["x-figma-token"] || null }); res.writeHead(200, { "Content-Type": "image/png" }); res.end(PNG1); });
await new Promise((r) => img.listen(0, "127.0.0.1", r));
const api = http.createServer((req, res) => {
  seen.push({ host: "api", url: req.url, token: req.headers["x-figma-token"] || null });
  if (req.headers["x-figma-token"] !== "figd_test") { res.writeHead(403); return res.end("{}"); }
  const u = new URL(req.url, "http://x");
  res.writeHead(200, { "Content-Type": "application/json" });
  if (u.pathname === "/v1/files/KEY1/nodes") return res.end(JSON.stringify({ name: "Landing", nodes: { [u.searchParams.get("ids")]: { document: FRAME } } }));
  if (u.pathname === "/v1/files/KEY1") return res.end(JSON.stringify({ name: "Landing", document: { children: [{ name: "Page 1", children: [{ id: "1:1", name: "Hero", type: "FRAME", absoluteBoundingBox: bb(0, 0, 1920, 1080) }, { id: "2:1", name: "Mobile", type: "FRAME", absoluteBoundingBox: bb(0, 0, 390, 844) }] }] } }));
  if (u.pathname === "/v1/images/KEY1") {
    const ids = u.searchParams.get("ids").split(",");
    return res.end(JSON.stringify({ images: Object.fromEntries(ids.map((id) => [id, `http://127.0.0.1:${img.address().port}/render/${encodeURIComponent(id)}.png`])) }));
  }
  res.end("{}");
});
await new Promise((r) => api.listen(0, "127.0.0.1", r));
process.env.FIGMA_API_BASE = `http://127.0.0.1:${api.address().port}`;

try {
  const ae = createAe();
  const tools = Object.fromEntries(createTools({ runJsx: ae.runJsx, workDir: os.tmpdir() }).map((x) => [x.name, x]));
  const call = async (args) => JSON.parse((await tools.ae_figma_import.handler(z.object(tools.ae_figma_import.shape).parse(args))).content[0].text);

  delete process.env.FIGMA_TOKEN;
  await assert.rejects(call({ url: "https://www.figma.com/design/KEY1/x?node-id=1-1" }), /Chưa có Figma token/);
  process.env.FIGMA_TOKEN = "sai";
  await assert.rejects(call({ url: "https://www.figma.com/design/KEY1/x?node-id=1-1" }), /token không hợp lệ/);
  process.env.FIGMA_TOKEN = "figd_test";

  // link không có node-id → danh sách frame để chọn
  const choose = await call({ url: "https://www.figma.com/design/KEY1/Landing" });
  eq(choose.frames.map((f) => [f.name, f.id, f.size]), [["Hero", "1:1", [1920, 1080]], ["Mobile", "2:1", [390, 844]]]);

  const r = await call({ url: "https://www.figma.com/design/KEY1/Landing", frame: "hero" });
  eq([r.comp, r.size, r.layers, r.frame], ["Hero", [1920, 1080], 7, "Hero"]);
  eq(r.kinds, { rect: 3, text: 1, image: 2, ellipse: 1 });
  const comp = ae.items.find((c) => c.name === "Hero");
  // AE: layer 1 ở trên cùng → ngược thứ tự Figma (phần tử vẽ sau nằm trên)
  eq(comp.layers.map((l) => l.name), ["Chấm", "Nút", "Ảnh", "Logo", "Tiêu đề", "Card", "Hero (nền)"]);
  const P = (l, ...p) => p.reduce((g, k) => g.property(k), l);
  const card = comp.layer("Card");
  eq(P(card, "ADBE Transform Group", "ADBE Position").value.slice(0, 2), [400, 400]); // tâm hình
  const cardGrp = P(card, "ADBE Root Vectors Group", 1, "ADBE Vectors Group");
  eq([cardGrp.property("ADBE Vector Shape - Rect").property("ADBE Vector Rect Roundness").value, cardGrp.property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Opacity").value], [24, 50]);
  const title = comp.layer("Tiêu đề");
  const doc = P(title, "ADBE Text Properties", "ADBE Text Document").value;
  eq([doc.text, doc.font, doc.fontSize, doc.tracking, doc.leading, doc.justification, title.boxSize], ["XIN CHÀO", "Inter-Bold", 64, -20, 72, "C", [522, 82]]);
  eq(P(title, "ADBE Transform Group", "ADBE Position").value.slice(0, 2), [140, 248.2]); // góc trên-trái khớp Figma (bù khung chữ AE)
  eq(P(comp.layer("Nút"), "ADBE Transform Group", "ADBE Opacity").value, 80);
  const logo = comp.layer("Logo");
  eq([logo.source.file.fsName.startsWith(path.join(dataDir, "figma", "KEY1")), P(logo, "ADBE Transform Group", "ADBE Scale").value.slice(0, 2)], [true, [60, 60]]);
  assert.ok(fs.existsSync(path.join(dataDir, "figma", "KEY1", "1_4.png")), "ảnh render được lưu lâu dài để AE dùng");
  // token chỉ gửi cho Figma API, không gửi cho máy chủ ảnh
  assert.ok(seen.filter((x) => x.host === "img").every((x) => x.token === null));
  assert.ok(seen.some((x) => x.host === "api" && /\/v1\/images\/KEY1\?ids=1%3A4%2C1%3A5&format=png&scale=2/.test(x.url)));
  assert.ok(r.notes.some((n) => /bóng đổ/.test(n)));
  ok("ae_figma_import: lỗi token rõ ràng, danh sách frame, dựng comp đúng thứ tự/vị trí/kiểu chữ, ảnh PNG, token không lộ sang máy chủ ảnh");
} finally {
  api.close(); img.close();
  delete process.env.FIGMA_API_BASE; delete process.env.FIGMA_TOKEN;
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log(`\n${passed} test Figma ok`);
