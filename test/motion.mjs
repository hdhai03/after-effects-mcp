// Chạy JSX thật của các tool trên mô hình AE giả lập (test/ae-sim.mjs) và kiểm tra kết quả.
import assert from "node:assert/strict";
import os from "node:os";
import { createTools, filterTools, toolOptionsFromEnv, READ_ONLY_TOOLS } from "../server/tools.js";
import { createAe, KeyframeInterpolationType as KIT } from "./ae-sim.mjs";

// giá trị tạo trong vm có prototype khác realm: chuẩn hoá qua JSON trước khi so sánh
const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);
let passed = 0;
async function test(name, fn) {
  const ae = createAe();
  const tools = Object.fromEntries(createTools({ runJsx: ae.runJsx, workDir: os.tmpdir() }).map((t) => [t.name, t]));
  const { z } = await import("zod");
  const call = async (tool, args) => {
    const r = await tools[tool].handler(z.object(tools[tool].shape).parse(args));
    return JSON.parse(r.content[0].text);
  };
  const callRaw = async (tool, args) => tools[tool].handler(z.object(tools[tool].shape).parse(args));
  await fn({ ...ae, call, callRaw });
  passed++;
  console.log("ok -", name);
}
const P = (layer, ...path) => path.reduce((p, k) => p.property(k), layer);
const round = (v) => (Array.isArray(v) ? v.map(round) : Math.round(v * 1000) / 1000);

await test("ae_animate slide in: từ lệch 150px về vị trí cũ, có fade, stagger 0.1s", async ({ comp, addLayer, call }) => {
  const a = addLayer("A", { inPoint: 1 });
  const b = addLayer("B", { inPoint: 1 });
  const r = await call("ae_animate", { layers: ["A", "B"], preset: "slide", direction: "left", stagger: 0.1 });
  eq(r.layers.map((l) => l.from), [1, 1.1]);
  const pos = P(b, "ADBE Transform Group", "ADBE Position");
  eq(pos.keys.map((k) => round(k.time)), [1.1, 1.7]);
  eq(pos.keys.map((k) => k.value), [[1110, 540, 0], [960, 540, 0]]);
  // giảm tốc khi tới nơi: key cuối có influence lớn
  assert.equal(pos.keys[1].inEase[0].influence, 80);
  assert.equal(pos.keys[0].outEase[0].influence, 33);
  assert.equal(pos.keys[1].inType, KIT.BEZIER);
  const op = P(a, "ADBE Transform Group", "ADBE Opacity");
  // key làm tròn vào frame (1.36s → frame 41 = 1.367s) và tô màu lớp "Vào" (xanh lá = 9)
  eq(op.keys.map((k) => [round(k.time), k.value]), [[1, 0], [1.367, 100]]);
  eq([...pos.keys, ...op.keys].map((k) => k.label), [9, 9, 9, 9]);
});

await test("ae_animate pop out: lật cả thời gian lẫn giá trị, overshoot trước khi biến mất", async ({ addLayer, call }) => {
  const a = addLayer("A", { outPoint: 5 });
  await call("ae_animate", { layers: ["A"], preset: "pop", mode: "out", duration: 1 });
  const sc = P(a, "ADBE Transform Group", "ADBE Scale");
  eq(sc.keys.map((k) => [round(k.time), round(k.value)]), [[4, [100, 100, 100]], [4.4, [110, 110, 110]], [5, [0, 0, 0]]]);
  // out: tăng tốc khi rời đi → key đầu ease mạnh, key cuối gần tuyến tính
  assert.equal(sc.keys[0].outEase[0].influence, 80);
  assert.equal(sc.keys[2].inEase[0].influence, 33);
  const op = P(a, "ADBE Transform Group", "ADBE Opacity");
  eq(op.keys.map((k) => [round(k.time), k.value]), [[4.667, 100], [5, 0]]);
  eq(op.keys.map((k) => k.label), [1, 1], "lớp Ra (đỏ)");
});

await test("ae_animate blur/wipe thêm effect; typewriter tạo text animator", async ({ addLayer, call }) => {
  const t = addLayer("Title", { text: "Xin chào" });
  await call("ae_animate", { layers: ["Title"], preset: "blur", duration: 0.5 });
  const blur = P(t, "ADBE Effect Parade", "Gaussian Blur", 1);
  eq(blur.keys.map((k) => k.value), [40, 0]);
  await call("ae_animate", { layers: ["Title"], preset: "wipe", direction: "right" });
  assert.equal(P(t, "ADBE Effect Parade", "Linear Wipe", 2).value, 90);
  await call("ae_animate", { layers: ["Title"], preset: "typewriter", duration: 2 });
  const anim = P(t, "ADBE Text Properties", "ADBE Text Animators", 1);
  assert.equal(anim.name, "Typewriter");
  assert.equal(P(anim, "ADBE Text Animator Properties", "ADBE Text Opacity").value, 0);
  const start = P(anim, "ADBE Text Selectors", 1, "ADBE Text Percent Start");
  eq(start.keys.map((k) => [k.time, k.value, k.inType]), [[0, 0, KIT.LINEAR], [2, 100, KIT.LINEAR]]);
});

await test("ae_animate typewriter trên layer không phải text báo lỗi rõ", async ({ addLayer, call }) => {
  addLayer("Shape");
  await assert.rejects(call("ae_animate", { layers: ["Shape"], preset: "typewriter" }), /chỉ dùng cho text layer/);
});

await test("ae_edit_keyframes: shift, scale giữ easing; delete theo timeRange; setValue; ease", async ({ addLayer, call }) => {
  const a = addLayer("A");
  await call("ae_set_keyframes", { layer: "A", propertyPath: ["Position"], keyframes: [{ time: 1, value: [0, 0, 0] }, { time: 2, value: [100, 0, 0] }, { time: 3, value: [200, 0, 0] }], easing: "easy", influence: 70 });
  const pos = P(a, "ADBE Transform Group", "ADBE Position");
  let r = await call("ae_edit_keyframes", { layer: "A", propertyPath: ["Position"], action: "shift", offset: 0.5, timeRange: [1.5, 3] });
  eq(r.keyTimes, [1, 2.5, 3.5]);
  eq(pos.keys[1].value, [100, 0, 0]);
  assert.equal(pos.keys[1].inEase[0].influence, 70); // easing được giữ khi dời
  r = await call("ae_edit_keyframes", { layer: "A", propertyPath: ["Position"], action: "scale", factor: 0.5 });
  eq(r.keyTimes, [1, 1.75, 2.25]);
  await call("ae_edit_keyframes", { layer: "A", propertyPath: ["Position"], action: "ease", easing: "hold", keyIndices: [1] });
  assert.equal(pos.keys[0].outType, KIT.HOLD);
  await call("ae_edit_keyframes", { layer: "A", propertyPath: ["Position"], action: "setValue", value: [5, 5, 0], keyIndices: [3] });
  eq(pos.keys[2].value, [5, 5, 0]);
  r = await call("ae_edit_keyframes", { layer: "A", propertyPath: ["Position"], action: "delete", timeRange: [1.5, 3] });
  eq(r.keyTimes, [1]);
  await assert.rejects(call("ae_edit_keyframes", { layer: "A", propertyPath: ["Position"], action: "shift" }), /Thiếu offset/);
});

await test("ae_get_keyframes và ae_describe_comp thấy animation, effect, marker", async ({ addLayer, call }) => {
  const t = addLayer("Title", { text: "Hello" });
  addLayer("BG");
  await call("ae_animate", { layers: ["Title"], preset: "fade" });
  await call("ae_add_effect", { layer: "Title", effect: "ADBE Glo2", params: { "Glow Intensity": 2 } });
  await call("ae_add_markers", { markers: [{ time: 2, comment: "Drop" }] });
  P(t, "ADBE Transform Group", "ADBE Rotate Z").expression = "wiggle(2,5)";
  P(t, "ADBE Transform Group", "ADBE Rotate Z").expressionEnabled = true;
  const k = await call("ae_get_keyframes", { layer: "Title", propertyPath: ["Opacity"] });
  eq(k.keys.map((x) => [x.time, x.value, x.in]), [[0, 0, "bezier"], [0.6, 100, "bezier"]]);
  eq(k.path, ["ADBE Transform Group", "ADBE Opacity"]);
  const d = await call("ae_describe_comp", {});
  eq(d.markers, [{ time: 2, comment: "Drop", duration: 0 }]);
  const title = d.layers[0];
  assert.equal(title.text, "Hello");
  eq(title.effects.map((e) => e.name), ["Glow"]);
  eq(title.animated.map((x) => [x.name, x.keys ?? null, x.expression ?? null]), [["Rotation", null, "wiggle(2,5)"], ["Opacity", 2, null]]);
  assert.equal(d.layers[1].animated, undefined);
});

await test("ae_copy_animation chép keyframe + expression + effect, có stagger", async ({ addLayer, call }) => {
  const a = addLayer("A");
  const b = addLayer("B");
  const c = addLayer("C");
  await call("ae_add_effect", { layer: "A", effect: "ADBE Gaussian Blur 2" });
  await call("ae_animate", { layers: ["A"], preset: "blur", start: 1 });
  const r = await call("ae_copy_animation", { from: "A", to: ["B", "C"], effects: true, stagger: 0.25 });
  assert.equal(r[1].layer, "C");
  // A có 2 blur (một cái do ae_add_effect, một do preset) → C có đủ cả hai với cùng tên
  eq(P(c, "ADBE Effect Parade").children.map((x) => x.name), ["Gaussian Blur", "Gaussian Blur 2"]);
  const blurC = P(c, "ADBE Effect Parade", "Gaussian Blur 2", 1);
  eq(blurC.keys.map((k) => [k.time, k.value]), [[1.25, 40], [1.85, 0]]);
  eq(P(b, "ADBE Transform Group", "ADBE Opacity").keys.map((k) => round(k.time)), [1, 1.433]);
  assert.equal(r[0].skipped.length, 0);
});

await test("ae_layer_action sequence xếp nối tiếp với overlap", async ({ addLayer, call }) => {
  addLayer("A", { inPoint: 0, outPoint: 2 });
  addLayer("B", { inPoint: 0, outPoint: 3 });
  addLayer("C", { inPoint: 0, outPoint: 1 });
  const r = await call("ae_layer_action", { layers: ["A", "B", "C"], action: "sequence", startAt: 1, overlap: 0.5 });
  eq(r.sequenced.map((l) => [l.name, l.inPoint, l.outPoint]), [["A", 1, 3], ["B", 2.5, 5.5], ["C", 5, 6]]);
});

await test("ae_add_mask: ellipse theo nội dung layer, rect bo góc 8 điểm", async ({ addLayer, call }) => {
  const a = addLayer("A");
  await call("ae_add_mask", { layer: "A", shape: "ellipse", feather: 10, name: "Soft" });
  const m = P(a, "ADBE Mask Parade", "Soft");
  const sh = m.property("ADBE Mask Shape").value;
  eq(sh.vertices, [[0, -100], [200, 0], [0, 100], [-200, 0]]);
  assert.equal(sh.closed, true);
  eq(m.property("ADBE Mask Feather").value, [10, 10]);
  await call("ae_add_mask", { layer: "A", roundness: 20, size: [100, 60], center: [0, 0], mode: "subtract" });
  const m2 = P(a, "ADBE Mask Parade", 2);
  assert.equal(m2.property("ADBE Mask Shape").value.vertices.length, 8);
  assert.equal(m2.maskMode, "SUBTRACT");
});

await test("ae_modify_layer track matte (AE 2023+ setTrackMatte)", async ({ addLayer, call }) => {
  const photo = addLayer("Photo");
  addLayer("Matte");
  await call("ae_modify_layer", { layer: "Photo", trackMatte: "Matte", trackMatteType: "luma" });
  assert.equal(photo.trackMatteLayer.name, "Matte");
  assert.equal(photo.trackMatteType, 3);
});

await test("ae_get_selection trả về đường dẫn property đã chọn và key đang chọn", async ({ comp, addLayer, call }) => {
  const t = addLayer("Title", { text: "x" });
  t.selected = true;
  const fx = P(t, "ADBE Effect Parade").addProperty("ADBE Glo2");
  const op = P(t, "ADBE Transform Group", "ADBE Opacity");
  op.setValueAtTime(0, 0); op.setValueAtTime(1, 100);
  op.selectedKeys = [2];
  comp.selectedProperties = [fx, op];
  const s = await call("ae_get_selection", {});
  eq(s.layers.map((l) => l.name), ["Title"]);
  eq(s.props[0], { kind: "effect", name: "Glow", matchName: "ADBE Glo2", path: ["ADBE Effect Parade", "Glow"], layerIndex: 1, layerName: "Title" });
  eq(s.props[1].selectedKeys, [{ index: 2, time: 1 }]);
});

await test("ae_undo gọi lệnh Undo đúng số lần", async ({ call, commands }) => {
  await call("ae_undo", { steps: 3 });
  eq(commands, [16, 16, 16]);
});

await test("ae_camera_move: tự tạo camera, dolly in tiến về điểm nhìn, bật 3D, cảnh báo khi không có layer 3D", async ({ comp, addLayer, call }) => {
  addLayer("BG");
  let r = await call("ae_camera_move", { move: "dolly_in", start: 0, duration: 2, amount: 500 });
  eq([r.created, r.threeDLayers, typeof r.warning], [true, 0, "string"]);
  const cam = comp.layer(1);
  const pos = P(cam, "ADBE Transform Group", "ADBE Position");
  eq(pos.keys.map((k) => [k.time, round(k.value)]), [[0, [960, 540, -2666.7]], [2, [960, 540, -2166.7]]]);
  eq([pos.keys[0].outEase[0].influence, pos.keys[1].inEase[0].influence], [66, 66]);
  r = await call("ae_camera_move", { move: "truck_right", start: 3, amount: 100, make3D: ["BG"] });
  eq([r.created, r.threeDLayers, r.warning], [false, 1, undefined]);
  const poi = P(cam, "ADBE Transform Group", "ADBE Anchor Point");
  eq(poi.keys.map((k) => round(k.value)), [[960, 540, 0], [1060, 540, 0]]);
});

await test("ae_camera_move orbit: giữ khoảng cách tới điểm nhìn, 7 key; shake dùng wiggle trong khoảng thời gian", async ({ comp, call }) => {
  await call("ae_camera_move", { move: "orbit_right", start: 0, amount: 90 });
  const cam = comp.layer(1);
  const pos = P(cam, "ADBE Transform Group", "ADBE Position");
  eq(pos.keys.length, 7);
  for (const k of pos.keys) assert.ok(Math.abs(Math.hypot(k.value[0] - 960, k.value[2]) - 2666.7) < 1e-6);
  eq(round(pos.keys[6].value), [3626.7, 540, 0]);
  await call("ae_camera_move", { move: "shake", camera: 1, start: 1, duration: 2, amount: 5 });
  eq(pos.expression, "if (time < 1 || time > 3) value; else wiggle(3, 5)");
});

await test("ae_batch: nhiều tool trong một script, kết quả theo từng bước; lỗi dừng lại và nói bước nào", async ({ addLayer, call }) => {
  const a = addLayer("A");
  const r = await call("ae_batch", { steps: [
    { tool: "ae_animate", args: { layers: ["A"], preset: "fade" } },
    { tool: "ae_add_markers", args: { markers: [{ time: 1, comment: "x" }] } },
    { tool: "ae_set_property", args: { layer: "A", properties: [{ propertyPath: ["Rotation"], value: 15 }] } },
  ] });
  eq(r.map((x) => x.tool), ["ae_animate", "ae_add_markers", "ae_set_property"]);
  eq(P(a, "ADBE Transform Group", "ADBE Rotate Z").value, 15);
  await assert.rejects(
    call("ae_batch", { steps: [{ tool: "ae_animate", args: { layers: ["A"], preset: "fade" } }, { tool: "ae_animate", args: { layers: ["Nope"], preset: "fade" } }] }),
    /Bước 2 \(ae_animate\) lỗi: .*Không tìm thấy layer 'Nope'.*các bước trước đã chạy/
  );
  const soft = await call("ae_batch", { stopOnError: false, steps: [{ tool: "ae_undo", args: {} }] }).catch((e) => e.message);
  assert.match(soft, /ae_undo không gộp được/);
  await assert.rejects(call("ae_batch", { steps: [{ tool: "ae_animate", args: { layers: ["A"] } }] }), /Bước 1 \(ae_animate\): tham số không hợp lệ: preset/);
  const cont = await call("ae_batch", { stopOnError: false, steps: [{ tool: "ae_animate", args: { layers: ["Nope"], preset: "fade" } }, { tool: "ae_add_markers", args: { markers: [{ time: 2 }] } }] });
  assert.match(cont[0].error, /Nope/);
  eq(cont[1].result, { markers: 2 });
});

await test("ae_try_change: chụp trước/sau, chạy thử rồi hoàn tác (Undo), keep thì giữ", async ({ comp, addLayer, callRaw, commands }) => {
  addLayer("A");
  let r = await callRaw("ae_try_change", { steps: [{ tool: "ae_animate", args: { layers: ["A"], preset: "pop" } }], times: [0.2, 0.5] });
  const labels = r.content.filter((c) => c.type === "text").slice(1).map((c) => c.text);
  eq(labels, ["TRƯỚC — Frame tại 0.2s", "TRƯỚC — Frame tại 0.5s", "SAU — Frame tại 0.2s", "SAU — Frame tại 0.5s"]);
  eq(r.content.filter((c) => c.type === "image").length, 4);
  eq(commands, [16]);
  eq(JSON.parse(r.content[0].text).kept, false);
  r = await callRaw("ae_try_change", { steps: [{ tool: "ae_animate", args: { layers: ["A"], preset: "fade" } }], keep: true, compareBefore: false });
  eq([commands.length, r.content.filter((c) => c.type === "image").length], [1, 3]);
  // lỗi ở bước 1: chưa có gì thay đổi → không Undo (tránh hoàn tác nhầm thao tác của người dùng)
  await assert.rejects(callRaw("ae_try_change", { steps: [{ tool: "ae_animate", args: { layers: ["X"], preset: "fade" } }], times: [0] }), /không hoàn tác/);
  eq(commands, [16]);
  // lỗi ở bước 2: bước 1 đã chạy → Undo cả lô
  await assert.rejects(callRaw("ae_try_change", { steps: [{ tool: "ae_animate", args: { layers: ["A"], preset: "fade" } }, { tool: "ae_animate", args: { layers: ["X"], preset: "fade" } }], times: [0] }), /Đã hoàn tác/);
  eq(commands, [16, 16]);
  await assert.rejects(callRaw("ae_try_change", { steps: [{ tool: "ae_describe_comp", args: {} }] }), /ít nhất một bước sửa/);
});

await test("chế độ chỉ đọc và tắt ae_run_jsx", async () => {
  const all = createTools({ runJsx: async () => ({}), workDir: os.tmpdir() });
  const ro = filterTools(all, { readOnly: true });
  eq(ro.map((t) => t.name).sort(), [...READ_ONLY_TOOLS].sort());
  assert.ok(ro.every((t) => t.readOnly));
  eq(filterTools(all, { allowRunJsx: false }).length, all.length - 1);
  eq(toolOptionsFromEnv({ AE_MCP_READONLY: "true", AE_MCP_ALLOW_RUN_JSX: "false" }), { readOnly: true, allowRunJsx: false });
  eq(toolOptionsFromEnv({ AE_MCP_READONLY: "", AE_MCP_ALLOW_RUN_JSX: "" }), { readOnly: false, allowRunJsx: true });
});

console.log(`\n${passed} test motion (mô phỏng AE) ok`);
