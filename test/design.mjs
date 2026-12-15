// Test ae_knowledge và ae_motion_pattern trên mô hình AE giả lập (test/ae-sim.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-claude-data-"));
process.env.AE_MCP_DATA_DIR = dataDir;

const { createTools } = await import("../server/tools.js");
const { createAe } = await import("./ae-sim.mjs");
const { KNOWLEDGE } = await import("../server/knowledge.js");

const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);
const P = (layer, ...p) => p.reduce((g, k) => g.property(k), layer);
const near = (a, b, e = 0.01) => assert.ok(Math.abs(a - b) < e, `${a} ≉ ${b}`);
// Chạy expression (cú pháp JS) tại thời điểm t: giá trị là biểu thức cuối cùng
let passed = 0;
async function test(name, fn) {
  const ae = createAe();
  const tools = Object.fromEntries(createTools({ runJsx: ae.runJsx, workDir: os.tmpdir() }).map((t) => [t.name, t]));
  const raw = (tool, args) => tools[tool].handler(z.object(tools[tool].shape).parse(args));
  const call = async (tool, args) => { const r = (await raw(tool, args)).content[0].text; try { return JSON.parse(r); } catch { return r; } };
  await fn({ ...ae, call, raw });
  passed++;
  console.log("ok -", name);
}
const byName = (comp, n) => comp.layers.find((l) => l.name === n);

await test("knowledge: list có 4 chủ đề sẵn, add lưu file người dùng, read ghép cả hai", async ({ call }) => {
  const l = await call("ae_knowledge", { action: "list" });
  eq(l.builtIn.map((t) => t.topic), Object.keys(KNOWLEDGE));
  assert.ok(Object.keys(KNOWLEDGE).includes("saas") && Object.keys(KNOWLEDGE).includes("explainer"));
  await call("ae_knowledge", { action: "add", topic: "saas", text: "Khách ACME: con trỏ màu cam." });
  const r = await call("ae_knowledge", { action: "read", topic: "saas" });
  assert.ok(r.includes(KNOWLEDGE.saas.body.slice(0, 40)) && r.includes("con trỏ màu cam"));
  await call("ae_knowledge", { action: "add", topic: "Brand Acme", text: "Font Inter." });
  const l2 = await call("ae_knowledge", { action: "list" });
  assert.ok(l2.yours.some((t) => t.topic === "brand-acme"));
  assert.ok((await call("ae_knowledge", { action: "read", topic: "Brand Acme" })).includes("Font Inter."));
  await assert.rejects(call("ae_knowledge", { action: "read", topic: "khong-co" }), /Không có chủ đề/);
});

// Giá trị slider tại thời điểm t: nội suy tuyến tính giữa key (đủ để kiểm tra expression đọc đúng slider)
const sliderAt = (layer, name, t) => {
  const p = P(layer, "ADBE Effect Parade").children.find((g) => g.name === name).property("ADBE Slider Control-0001");
  const k = p.keys;
  if (t <= k[0].time) return k[0].value;
  if (t >= k[k.length - 1].time) return k[k.length - 1].value;
  const i = k.findIndex((x) => x.time > t) - 1, f = (t - k[i].time) / (k[i + 1].time - k[i].time);
  return k[i].value + (k[i + 1].value - k[i].value) * f;
};
const evalWith = (expr, t, layer) => new Function("time", "effect", "return eval(arguments[2])")(t, (n) => () => sliderAt(layer, n, t), expr);

await test("counter: số chạy bằng keyframe trên Slider 'Value' (easing ở key), expression chỉ định dạng", async ({ comp, call }) => {
  await call("ae_motion_pattern", { pattern: "counter", from: 0, to: 12500, prefix: "$", suffix: "+", start: 1, duration: 2 });
  const l = byName(comp, "Counter");
  const sl = P(l, "ADBE Effect Parade").children.find((g) => g.name === "Value").property("ADBE Slider Control-0001");
  eq(sl.keys.map((k) => [k.time, k.value]), [[1, 0], [3, 12500]]);
  assert.equal(sl.keys[0].outType, 6613 /* BEZIER */);
  eq(sl.keys.map((k) => k.label), [9, 9], "lớp Vào (xanh lá)");
  const expr = P(l, "ADBE Text Properties", "ADBE Text Document").expression;
  eq([evalWith(expr, 0, l), evalWith(expr, 3, l), evalWith(expr, 2, l)], ["$0+", "$12,500+", "$6,250+"]);
});

await test("typing: số ký tự là keyframe trên Slider 'Characters', con trỏ nhấp nháy", async ({ comp, call }) => {
  await call("ae_motion_pattern", { pattern: "typing", text: "Hello", duration: 1 });
  const l = byName(comp, "Typing");
  const expr = P(l, "ADBE Text Properties", "ADBE Text Document").expression;
  eq([evalWith(expr, 0, l), evalWith(expr, 0.4, l), evalWith(expr, 1.2, l), evalWith(expr, 1.6, l)], ["|", "He|", "Hello|", "Hello "]);
});

await test("bar_chart: cột cao theo tỉ lệ, scale Y 0→100 lệch nhịp, có nhãn", async ({ comp, call }) => {
  await call("ae_motion_pattern", { pattern: "bar_chart", values: [5, 10], labels: ["A", "B"], region: [100, 100, 400, 200], start: 0, stagger: 0.1, duration: 0.5 });
  const b1 = byName(comp, "Bar 1"), b2 = byName(comp, "Bar 2");
  const size = (b) => P(b, "ADBE Root Vectors Group").property(1).property("ADBE Vectors Group").property("ADBE Vector Shape - Rect").property("ADBE Vector Rect Size").value;
  eq([size(b1)[1], size(b2)[1]], [100, 200]);
  eq(P(b2, "ADBE Transform Group", "ADBE Position").value.slice(0, 2), [400, 300]);
  const sc = P(b2, "ADBE Transform Group", "ADBE Scale");
  eq(sc.keys.map((k) => [Math.round(k.time * 100) / 100, k.value[1]]), [[0.1, 0], [0.6, 100]]);
  assert.ok(byName(comp, "Bar label 2"));
});

await test("zoom_to_region: vùng được đưa ra giữa khung, giữ rồi zoom ra", async ({ comp, addLayer, call }) => {
  const ui = addLayer("UI");
  P(ui, "ADBE Transform Group", "ADBE Position").value = [960, 540, 0];
  const r = await call("ae_motion_pattern", { pattern: "zoom_to_region", layer: "UI", region: [960, 540, 480, 270], start: 0, duration: 1, hold: 1 });
  const k = Math.min(1920 / (480 * 1.12), 1080 / (270 * 1.12));
  near(r.zoom, k);
  const pos = P(ui, "ADBE Transform Group", "ADBE Position"), sc = P(ui, "ADBE Transform Group", "ADBE Scale");
  eq(pos.keys.map((x) => x.time), [0, 1, 2, 3]);
  // tâm vùng (1200, 675) sau khi phóng k lần quanh vị trí layer phải về giữa comp
  const p1 = pos.keys[1].value;
  near(p1[0] + (1200 - 960) * k, 960, 0.1); near(p1[1] + (675 - 540) * k, 540, 0.1);
  near(sc.keys[1].value[0], 100 * k, 0.1);
  eq(pos.keys[3].value, pos.keys[0].value);
});

await test("cursor_click: con trỏ đi qua các điểm, click co 85%, gợn sóng mờ dần ở điểm cuối", async ({ comp, call }) => {
  const r = await call("ae_motion_pattern", { pattern: "cursor_click", points: [[200, 200], [800, 500]], start: 0, duration: 1 });
  const cur = byName(comp, "Cursor"), rp = byName(comp, "Click ripple");
  eq(P(cur, "ADBE Transform Group", "ADBE Position").keys.map((k) => k.value.slice(0, 2)), [[200, 200], [800, 500]]);
  eq(P(cur, "ADBE Transform Group", "ADBE Scale").keys.map((k) => k.value[0]), [100, 85, 100]);
  near(r.click, 1.2);
  eq(P(rp, "ADBE Transform Group", "ADBE Position").value.slice(0, 2), [800, 500]);
  eq(P(rp, "ADBE Transform Group", "ADBE Opacity").keys.map((k) => k.value), [60, 0]);
  assert.equal(comp.layers[0], cur, "con trỏ nằm trên cùng");
});

await test("toast + checklist + callout: tạo đủ layer, gắn parent, vẽ nét bằng Trim Paths", async ({ comp, call }) => {
  await call("ae_motion_pattern", { pattern: "toast", text: "Đã lưu", subtitle: "vừa xong", start: 0, hold: 1 });
  const card = byName(comp, "Toast");
  eq(["Toast title", "Toast subtitle", "Toast dot"].map((n) => byName(comp, n).parent === card), [true, true, true]);
  const tp = P(card, "ADBE Transform Group", "ADBE Position");
  eq(tp.keys.map((k) => k.time), [0, 0.5, 1.5, 1.8]);
  eq(tp.keys[1].value, tp.keys[2].value);
  await call("ae_motion_pattern", { pattern: "checklist", items: ["Nhanh", "Gọn"], stagger: 0.3 });
  const trim = P(byName(comp, "Tick 2"), "ADBE Root Vectors Group", "ADBE Vector Filter - Trim", "ADBE Vector Trim End");
  eq(trim.keys.map((k) => [Math.round(k.time * 100) / 100, k.value]), [[0.47, 0], [0.73, 100]]); // key đã làm tròn vào frame (30fps)
  await call("ae_motion_pattern", { pattern: "callout", region: [100, 100, 200, 50], text: "Mới" });
  assert.ok(byName(comp, "Callout box") && byName(comp, "Callout line") && byName(comp, "Callout label"));
});

await test("browser_frame / circle_reveal / shape_wipe", async ({ comp, addLayer, call }) => {
  const shot = addLayer("Shot", { rect: { left: 0, top: 0, width: 1000, height: 600 } });
  P(shot, "ADBE Transform Group", "ADBE Position").value = [960, 540, 0];
  P(shot, "ADBE Transform Group", "ADBE Anchor Point").value = [500, 300, 0];
  const f = await call("ae_motion_pattern", { pattern: "browser_frame", layer: "Shot" });
  const fr = byName(comp, "Shot frame");
  assert.equal(shot.parent, fr);
  eq(f.size, [1000, 628]);
  assert.equal(comp.layers.indexOf(fr), comp.layers.indexOf(shot) + 1, "khung nằm ngay dưới ảnh");
  await call("ae_motion_pattern", { pattern: "circle_reveal", layer: "Shot", point: [960, 540], duration: 1 });
  const m = P(shot, "ADBE Mask Parade").property(1);
  const off = m.property("ADBE Mask Offset");
  eq(off.keys[0].value, 0); near(off.keys[1].value, Math.hypot(500, 300), 0.5);
  const w = await call("ae_motion_pattern", { pattern: "shape_wipe", start: 2, duration: 1 });
  near(w.cutAt, 2.5);
  const wp = P(byName(comp, "Transition wipe"), "ADBE Transform Group", "ADBE Position");
  eq(wp.keys[1].value.slice(0, 2), [960, 540]);
});

fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`\n${passed} test design ok`);
