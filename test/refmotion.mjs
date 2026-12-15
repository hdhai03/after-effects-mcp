// Test v1.12: đo chuyển động video ref → keyframe sạch → so lại; lớp chuyển động (màu key); dọn keyframe.
// Chạy JSX thật trên mô hình AE giả lập; "video" là ảnh tổng hợp cấp qua setFrameSource.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-claude-data-"));
process.env.AE_MCP_DATA_DIR = dataDir;
const { createTools } = await import("../server/tools.js");
const { createAe, loadPng, KeyframeInterpolationType: KIT } = await import("./ae-sim.mjs");
const { bezierAt } = await import("../server/vision.js");
const { EASINGS } = await import("../server/easing.js");
await loadPng();

const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);
const near = (a, b, e, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} ≉ ${b} (±${e})`);
const P = (layer, ...p) => p.reduce((g, k) => g.property(k), layer);
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-work-"));
let passed = 0;
async function test(name, fn) {
  const ae = createAe();
  // video ref 1920×1080, 30fps, 3s
  const imp = ae.ctx.app.project.importFile;
  ae.ctx.app.project.importFile = (io) => Object.assign(imp(io), { width: 1920, height: 1080, frameRate: 30, duration: 3 });
  const tools = Object.fromEntries(createTools({ runJsx: ae.runJsx, workDir }).map((t) => [t.name, t]));
  const call = async (tool, args) => JSON.parse((await tools[tool].handler(z.object(tools[tool].shape).parse(args))).content[0].text);
  await fn({ ...ae, call });
  passed++;
  console.log("ok -", name);
}

// Cảnh tổng hợp (toạ độ chuẩn hoá 0..1): thẻ có hoạ tiết trượt từ trái vào, easeOutBack, 0.5s bắt đầu ở t=1s
const ease = (n, p) => bezierAt(EASINGS[n], Math.max(0, Math.min(1, p)));
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
function scene(w, h, t, { delay = 0, amp = 1 } = {}) {
  const p = (t - 1 - delay) / 0.5, cx = (0.6 - 0.2 * amp * (1 - ease("easeOutBack", p))) * w, cy = 0.5 * h;
  const hw = 0.09 * w, hh = 0.1 * h, data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = 40;
    const u = (x - cx) / hw, q = (y - cy) / hh;
    if (Math.abs(u) <= 1 && Math.abs(q) <= 1) v = 220 - 120 * smooth(0.1, 0.5, Math.sin(u * 9) * Math.sin(q * 6));
    data[y * w + x] = v;
  }
  return { w, h, data };
}

let motionFile;
await test("ae_reference_motion: đo phần tử trượt vào có overshoot → 3 key, đúng thời điểm, lưu file", async ({ call, setFrameSource }) => {
  setFrameSource((comp, t) => scene(comp.width, comp.height, t));
  fs.writeFileSync(path.join(dataDir, "ref.mp4"), "x");
  const r = await call("ae_reference_motion", { path: path.join(dataDir, "ref.mp4"), start: 1, end: 1.5, pad: 0.2 });
  motionFile = r.motionFile;
  assert.ok(fs.existsSync(motionFile));
  eq([r.refSize, r.fps, r.sampledEvery], [[1920, 1080], 30, 0.033]);
  const e = r.elements[0];
  assert.match(e.summary, /vị trí .*: 3 key/);
  const m = JSON.parse(fs.readFileSync(motionFile, "utf8"));
  const k = m.elements[0].position.keys;
  near(k[0].t, 1, 0.04); near(k[2].t, 1.5, 0.12);
  near(k[0].value[0], -384, 12, "quãng đường px video gốc"); near(k[0].value[1], 0, 6);
  assert.ok(k[1].value[0] > 15, "đỉnh overshoot vượt vị trí cuối");
  assert.equal(m.elements[0].rest, "end");
});

await test("ae_apply_reference_motion: keyframe sạch (3 key đúng frame, bezier, đường thẳng, màu lớp) quanh vị trí nghỉ", async ({ addLayer, call }) => {
  const card = addLayer("Card");
  await call("ae_set_property", { layer: "Card", properties: [{ propertyPath: ["Position"], value: [1152, 540, 0] }] });
  const r = await call("ae_apply_reference_motion", { motionFile, element: "e1", layer: "Card" });
  eq(r.properties.map((p) => [p.property, p.keys]), [["Position", 3]]);
  const pos = P(card, "ADBE Transform Group", "ADBE Position");
  const ks = pos.keys;
  for (const k of ks) near(k.time * 30, Math.round(k.time * 30), 1e-6, "đúng frame");
  near(ks[0].value[0], 1152 - 384, 12); eq(ks[2].value, [1152, 540, 0]);
  eq([ks[0].outType, ks[1].inType, ks[1].outType, ks[2].inType], [KIT.BEZIER, KIT.BEZIER, KIT.BEZIER, KIT.BEZIER]);
  eq(ks.map((k) => k.label), [2, 2, 2], "thẻ có sẵn trong khung rồi trượt tới = chuyển động chính (vàng)");
  eq(ks.map((k) => k.outTan), [[0, 0, 0], [0, 0, 0], [0, 0, 0]]);
  const m = JSON.parse(fs.readFileSync(motionFile, "utf8"));
  eq(m.applied.e1.layer, "Card");
});

await test("ae_compare_motion: đo bản dựng chậm 0.1s, biên độ 90% → báo đúng; autoFix dời key sớm hơn và tăng biên độ", async ({ addLayer, call, setFrameSource }) => {
  const card = addLayer("Card");
  await call("ae_set_property", { layer: "Card", properties: [{ propertyPath: ["Position"], value: [1152, 540, 0] }] });
  await call("ae_apply_reference_motion", { motionFile, element: "e1", layer: "Card" });
  const before = P(card, "ADBE Transform Group", "ADBE Position").keys.map((k) => ({ t: k.time, x: k.value[0] }));
  // "render" của comp Main: giống ref nhưng chậm 0.1s và chỉ đi 90% quãng đường
  setFrameSource((comp, t) => scene(comp.width, comp.height, t, { delay: 0.1, amp: 0.9 }));
  const r = await call("ae_compare_motion", { motionFile, comp: "Main" });
  const pos = r.final[0].properties.position;
  near(pos.startOffset, 0.1, 0.04); near(pos.amplitudeRatio, 0.9, 0.05); near(pos.durationRatio, 1, 0.15);
  assert.ok(r.final[0].score < 95, String(r.final[0].score));
  const fixed = await call("ae_compare_motion", { motionFile, comp: "Main", autoFix: 1 });
  assert.equal(fixed.rounds, 2);
  const after = P(card, "ADBE Transform Group", "ADBE Position").keys.map((k) => ({ t: k.time, x: k.value[0] }));
  near(after[0].t, before[0].t - 0.1, 0.04, "key đầu sớm hơn ~3 frame");
  assert.ok(1152 - after[0].x > 1152 - before[0].x + 20, "quãng đường lớn hơn");
  const m = JSON.parse(fs.readFileSync(motionFile, "utf8"));
  near(m.applied.e1.offset, -0.1, 0.04); near(m.applied.e1.amplitude, 1.11, 0.07);
});

await test("ae_keyframe_roles: auto/list/tag/select/shift/retime/markers theo màu nhãn", async ({ addLayer, call }) => {
  addLayer("Title");
  await call("ae_set_keyframes", { layer: "Title", propertyPath: ["Opacity"], keyframes: [{ time: 0, value: 0 }, { time: 0.5, value: 100 }, { time: 3, value: 100 }, { time: 3.5, value: 0 }], role: "none", curve: "easeOutCubic" });
  await call("ae_set_keyframes", { layer: "Title", propertyPath: ["Position"], keyframes: [{ time: 1.5, value: [960, 540, 0] }, { time: 2, value: [1100, 540, 0] }], role: "none" });
  const t = (await call("ae_keyframe_roles", { action: "list", layers: ["Title"] })).layers[0];
  eq(Object.keys(t.roles), ["chưa phân lớp"]);
  await call("ae_keyframe_roles", { action: "auto", layers: ["Title"] });
  let l = (await call("ae_keyframe_roles", { action: "list", layers: ["Title"] })).layers[0].roles;
  // opacity 0→100 = vào; 100→0 = ra (gồm key bắt đầu rời đi lúc 3s); position ở giữa = chuyển động chính
  eq([l.in.from, l.in.to, l.out.from, l.out.to, l.action.from, l.action.to], [0, 0.5, 3, 3.5, 1.5, 2]);
  // dời lớp "ra" sớm 0.5s, giãn lớp "vào" gấp đôi
  await call("ae_keyframe_roles", { action: "shift", layers: ["Title"], role: "out", by: -0.5 });
  await call("ae_keyframe_roles", { action: "retime", layers: ["Title"], role: "in", factor: 2 });
  const op = (await call("ae_get_keyframes", { layer: "Title", propertyPath: ["Opacity"] }));
  eq(op.keys.map((k) => Math.round(k.time * 1000) / 1000), [0, 1, 2.5, 3]);
  const sel = await call("ae_keyframe_roles", { action: "select", layers: ["Title"], role: "action" });
  assert.ok(sel.layers[0].selected >= 2);
  await call("ae_keyframe_roles", { action: "tag", layers: ["Title"], role: "secondary", propertyPath: ["Position"] });
  const mk = await call("ae_keyframe_roles", { action: "markers", layers: ["Title"] });
  assert.ok(mk.layers[0].roles.secondary);
});

await test("ae_clean_keyframes: về đúng frame, bỏ key thừa, rút gọn key dày (bake) thành 2 key + bezier", async ({ addLayer, call, comp }) => {
  const l = addLayer("Baked");
  const op = P(l, "ADBE Transform Group", "ADBE Opacity");
  // key lệch frame + key thừa ở giữa khoảng đứng yên
  for (const [t, v] of [[0.51, 0], [1, 100], [1.5, 100], [2, 100], [2.5, 0]]) op.setValueAtKey(op.addKey(t), v);
  const sc = P(l, "ADBE Transform Group", "ADBE Scale");
  for (let f = 0; f <= 30; f++) sc.setValueAtKey(sc.addKey(1 + f / 30), [50 + 50 * ease("easeOutCubic", f / 30), 50 + 50 * ease("easeOutCubic", f / 30), 100]);
  const dry = await call("ae_clean_keyframes", { layers: ["Baked"], dryRun: true });
  assert.equal(op.keys.length, 5, "dryRun không sửa");
  assert.ok(dry.layers[0].warnings.some((w) => /quá dày/.test(w)) && dry.layers[0].warnings.some((w) => /linear/.test(w)));
  const r = await call("ae_clean_keyframes", { layers: ["Baked"], simplify: true });
  eq(op.keys.map((k) => Math.round(k.time * 1000) / 1000), [0.5, 1, 2, 2.5]);
  eq([r.layers[0].snapped, r.layers[0].removed], [1, 1]);
  assert.ok(sc.keys.length <= 3, `scale còn ${sc.keys.length} key`);
  eq(sc.keys[0].value.slice(0, 2), [50, 50]); near(sc.keys.at(-1).value[0], 100, 0.5);
  assert.equal(r.simplified[0].keysBefore, 31);
  assert.ok(op.keys.every((k) => k.label > 0), "đã tô màu");
  void comp;
});

fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`\n${passed} test chuyển động từ ref + keyframe sạch ok`);
