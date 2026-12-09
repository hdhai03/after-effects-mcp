// Test hành vi các tool v1.6 trên mô hình AE giả lập (test/ae-sim.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-claude-data-"));
process.env.AE_MCP_DATA_DIR = dataDir; // không ghi vào ~/Documents khi test

const { createTools } = await import("../server/tools.js");
const { createAe, KeyframeInterpolationType: KIT } = await import("./ae-sim.mjs");
const { parseCsv, startAerenderJob } = await import("../server/tools-pro.js");
const { EASINGS, bezierExpressionFn } = await import("../server/easing.js");

const eq = (a, b, m) => assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);
const P = (layer, ...p) => p.reduce((g, k) => g.property(k), layer);
const round = (v, d = 3) => (Array.isArray(v) ? v.map((x) => round(x, d)) : Math.round(v * 10 ** d) / 10 ** d);
let passed = 0;
async function test(name, fn) {
  const ae = createAe();
  const tools = Object.fromEntries(createTools({ runJsx: ae.runJsx, workDir: os.tmpdir() }).map((t) => [t.name, t]));
  const raw = (tool, args) => tools[tool].handler(z.object(tools[tool].shape).parse(args));
  const call = async (tool, args) => JSON.parse((await raw(tool, args)).content[0].text);
  await fn({ ...ae, call, raw });
  passed++;
  console.log("ok -", name);
}

// ---- Easing ----
await test("curve easeOutExpo: ease ra của key 1 nhanh (speed/influence theo cubic-bezier), ease vào key 2 dừng hẳn", async ({ addLayer, call }) => {
  const a = addLayer("A");
  await call("ae_set_keyframes", { layer: "A", propertyPath: ["Opacity"], keyframes: [{ time: 0, value: 0 }, { time: 1, value: 100 }], curve: "easeOutExpo" });
  const op = P(a, "ADBE Transform Group", "ADBE Opacity");
  const [x1, y1, x2, y2] = EASINGS.easeOutExpo;
  eq(round([op.keys[0].outEase[0].influence, op.keys[0].outEase[0].speed]), round([x1 * 100, (y1 / x1) * 100]));
  eq(round([op.keys[1].inEase[0].influence, op.keys[1].inEase[0].speed]), round([(1 - x2) * 100, ((1 - y2) / (1 - x2)) * 100]));
  eq([op.keys[0].outType, op.keys[1].inType], [KIT.BEZIER, KIT.BEZIER]);
});

await test("curve trên Scale (3 chiều) và Position (spatial: 1 ease theo quãng đường)", async ({ addLayer, call }) => {
  const a = addLayer("A");
  await call("ae_set_keyframes", { layer: "A", propertyPath: ["Scale"], keyframes: [{ time: 0, value: [0, 0, 100] }, { time: 2, value: [100, 50, 100] }], curve: [0.5, 0, 0.5, 1] });
  const sc = P(a, "ADBE Transform Group", "ADBE Scale");
  eq(sc.keys[0].outEase.length, 3);
  eq(round(sc.keys[1].inEase.map((e) => e.speed)), [0, 0, 0]);
  await call("ae_set_keyframes", { layer: "A", propertyPath: ["Position"], keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [300, 400, 0] }], curve: "easeOutCubic" });
  const pos = P(a, "ADBE Transform Group", "ADBE Position");
  eq(pos.keys[0].outEase.length, 1);
  eq(round(pos.keys[0].outEase[0].speed), round((1 / 0.33) * 500));
});

await test("biểu thức easing cubic-bezier khớp đường cong (Newton + chia đôi)", async () => {
  const fn = new Function(bezierExpressionFn("ease", EASINGS.easeOutBack) + "; return ease;")();
  eq(round([fn(0), fn(1)]), [0, 1]);
  assert.ok(fn(0.6) > 1, "easeOutBack phải vượt quá 1 (overshoot)");
  const lin = new Function(bezierExpressionFn("ease", EASINGS.linear) + "; return ease;")();
  eq(round([lin(0.25), lin(0.5), lin(0.9)], 3), [0.25, 0.5, 0.9]);
});

// ---- Text animate ----
await test("ae_text_animate: expression selector theo từ, lệch nhịp đúng", async ({ addLayer, call }) => {
  const t = addLayer("Title", { text: "Xin chào thế giới", inPoint: 1 });
  const r = await call("ae_text_animate", { layers: ["Title"], preset: "rise", by: "words", duration: 0.5, stagger: 0.1 });
  eq(r.layers[0].units, 4);
  eq([r.layers[0].from, r.layers[0].to], [1, 1.8]);
  const an = P(t, "ADBE Text Properties", "ADBE Text Animators", 1);
  eq(an.name, "Claude Text rise in");
  eq(P(an, "ADBE Text Animator Properties", "ADBE Text Position 3D").value, [0, 40, 0]);
  eq(P(an, "ADBE Text Animator Properties", "ADBE Text Opacity").value, 0);
  const sel = P(an, "ADBE Text Selectors", 1);
  eq(sel.property("ADBE Text Range Type2").value, 3);
  // chạy expression với textIndex/time để kiểm tra lệch nhịp
  const src = sel.property("ADBE Text Expressible Amount").expression.replace(/\[a, a, a\]\s*$/, "return [a, a, a];");
  const amount = (time, textIndex) => new Function("time", "textIndex", "textTotal", src)(time, textIndex, 4)[0];
  eq(round([amount(0.9, 1), amount(1.5, 1), amount(1.1, 2), amount(1.6, 2), amount(2, 4)]), [100, 0, 100, 0, 0]);
  assert.ok(amount(1.35, 2) > 0 && amount(1.35, 2) < 100, "từ 2 đang chạy giữa chừng");
});

await test("ae_text_animate: center order, mode out, layer không phải text báo lỗi", async ({ addLayer, call }) => {
  addLayer("T", { text: "ABCDE", outPoint: 5 });
  addLayer("S");
  const r = await call("ae_text_animate", { layers: ["T"], preset: "fade", order: "center", mode: "out", duration: 0.4, stagger: 0.05 });
  eq(r.layers[0].to, 5);
  await assert.rejects(call("ae_text_animate", { layers: ["S"], preset: "fade" }), /không phải text layer/);
});

// ---- Shape ----
await test("ae_add_path: path cong mượt qua các điểm, stroke đầu tròn, vẽ nét bằng Trim Paths", async ({ comp, call }) => {
  const r = await call("ae_add_path", { points: [[0, 0], [100, 50], [200, 0]], smooth: true, drawOn: { start: 0.5, duration: 1 } });
  const l = comp.layer(r.index);
  const grp = P(l, "ADBE Root Vectors Group", 1, "ADBE Vectors Group");
  const sh = grp.property("ADBE Vector Shape - Group").property("ADBE Vector Shape").value;
  eq(sh.vertices, [[0, 0], [100, 50], [200, 0]]);
  eq(round(sh.outTangents[1]), round([200 / 6, 0]));
  eq(grp.property("ADBE Vector Graphic - Stroke").property("ADBE Vector Stroke Line Cap").value, 2);
  const end = P(l, "ADBE Root Vectors Group", "ADBE Vector Filter - Trim", "ADBE Vector Trim End");
  eq(end.keys.map((k) => [k.time, k.value]), [[0.5, 0], [1.5, 100]]);
});

await test("ae_shape_modifiers: repeater, round corners; layer không phải shape báo lỗi", async ({ comp, addLayer, call }) => {
  const r = await call("ae_add_path", { points: [[0, 0], [50, 0]] });
  await call("ae_shape_modifiers", { layer: r.index, repeater: { copies: 6, position: [40, 0], endOpacity: 10 }, roundCorners: { radius: 8 } });
  const l = comp.layer(r.index);
  const rp = P(l, "ADBE Root Vectors Group", "ADBE Vector Filter - Repeater");
  eq([rp.property("ADBE Vector Repeater Copies").value, P(rp, "ADBE Vector Repeater Transform", "ADBE Vector Repeater Opacity 2").value], [6, 10]);
  eq(P(l, "ADBE Root Vectors Group", "ADBE Vector Filter - RC", "ADBE Vector RoundCorner Radius").value, 8);
  addLayer("Solid");
  await assert.rejects(call("ae_shape_modifiers", { layer: "Solid", roundCorners: { radius: 1 } }), /không phải shape layer/);
});

await test("ae_gradient: solid áp trực tiếp; shape dùng solid gradient + track matte", async ({ comp, addLayer, call }) => {
  addLayer("BG", { rect: { left: 0, top: 0, width: 1920, height: 1080 } });
  let r = await call("ae_gradient", { layer: "BG", startColor: "#ff0000", endColor: "#0000ff" });
  eq(r.mode, "direct");
  const fx = P(comp.layer("BG"), "ADBE Effect Parade", 1);
  eq([fx.property(2).value, fx.property(4).value, fx.property(5).value], [[1, 0, 0], [0, 0, 1], 1]);
  const s = await call("ae_add_path", { points: [[0, 0], [10, 10]] });
  r = await call("ae_gradient", { layer: s.index, startColor: "#fff", endColor: "#000", type: "radial" });
  eq(r.mode, "track matte");
  const g = comp.layer(r.gradientLayer);
  eq(g.trackMatteLayer.name, s.name);
  eq(P(g, "ADBE Effect Parade", 1).property(5).value, 2);
});

// ---- Thư viện ----
await test("ae_library_save → ae_library_apply: giữ keyframe, easing, effect; position tương đối", async ({ comp, addLayer, call }) => {
  const a = addLayer("Logo", { inPoint: 2 });
  await call("ae_add_effect", { layer: "Logo", effect: "ADBE Glo2", params: { "Glow Intensity": 3 } });
  await call("ae_animate", { layers: ["Logo"], preset: "slide", direction: "left", curve: "easeOutQuint" });
  const saved = await call("ae_library_save", { name: "Logo Slide Đẹp", layers: ["Logo"], description: "slide trái", tags: ["logo"], notes: "# Phân tích\nslide 150px" });
  eq([saved.layers, saved.keyframes], [1, 4]);
  const list = await call("ae_library_list", { query: "logo" });
  eq(list.recipes.map((r) => [r.name, r.slug]), [["Logo Slide Đẹp", "logo-slide-dep"]]);
  const detail = await call("ae_library_list", { name: "logo slide đẹp" });
  assert.match(detail.notes, /slide 150px/);

  const b = addLayer("Card", { inPoint: 5 });
  P(b, "ADBE Transform Group", "ADBE Position").value = [200, 300, 0];
  const c = addLayer("Card2", { inPoint: 5 });
  const r = await call("ae_library_apply", { name: "Logo Slide Đẹp", layers: ["Card", "Card2"], stagger: 0.25, timeScale: 2 });
  eq(r.layers.map((x) => x.start), [5, 5.25]);
  const pos = P(b, "ADBE Transform Group", "ADBE Position");
  eq(pos.keys.map((k) => [round(k.time), k.value]), [[5, [200, 300, 0]], [6.2, [50, 300, 0]]]); // tương đối, chậm gấp đôi
  const src = P(a, "ADBE Transform Group", "ADBE Position");
  eq(round(pos.keys[0].outEase[0].speed), round(src.keys[0].outEase[0].speed / 2));
  eq(pos.keys[0].outEase[0].influence, src.keys[0].outEase[0].influence);
  eq(P(c, "ADBE Effect Parade", "Glow").property("ADBE Glo2-0004").value, 3);
  await assert.rejects(call("ae_library_save", { name: "Logo Slide Đẹp", layers: ["Logo"] }), /overwrite/);
  await assert.rejects(call("ae_library_apply", { name: "Không có", layers: ["Card"] }), /Có: Logo Slide Đẹp/);
});

await test("ae_motion_notes: tạo file mẫu, append, đọc lại", async ({ call }) => {
  let r = await call("ae_motion_notes", {});
  assert.match(r.notes, /Ghi chú motion của tôi/);
  await call("ae_motion_notes", { action: "append", text: "- Logo luôn vào trong 0.5s, easeOutExpo." });
  r = await call("ae_motion_notes", { action: "read" });
  assert.match(r.notes, /- Logo luôn vào trong 0\.5s, easeOutExpo\.\n$/);
  const { notesForPrompt } = await import("../server/userdata.js");
  assert.match(notesForPrompt(), /easeOutExpo/);
});

await test("ae_learn_animation: học animation người dùng tự làm trên layer đang chọn → công thức + ghi chú", async ({ addLayer, call }) => {
  // như ảnh người dùng gửi: 2 dòng chữ trượt lên 100px trong 1.11s, opacity 0→100 trong 0.83s, dòng 2 lệch 0.12s
  for (const [name, t0] of [["Dòng 1", 0.1], ["Dòng 2", 0.22]]) {
    const l = addLayer(name, { text: name });
    l.selected = true;
    await call("ae_set_keyframes", { layer: name, propertyPath: ["Position"], keyframes: [{ time: t0, value: [960, 640, 0] }, { time: t0 + 1.11, value: [960, 540, 0] }], curve: [0.3, 0, 0.2, 1] });
    await call("ae_set_keyframes", { layer: name, propertyPath: ["Opacity"], keyframes: [{ time: t0, value: 0 }, { time: t0 + 0.83, value: 100 }], easing: "easy" });
  }
  addLayer("Khác"); // không chọn → không học
  const r = await call("ae_learn_animation", { notes: "chữ bắt đầu nhẹ, hãm lại êm" });
  eq([r.learned, r.keyframes, r.stagger], ["Học từ layer 1 +1", 8, 0.12]);
  assert.match(r.analysis[0], /^Dòng 1 \(bắt đầu 0s\): Position: di chuyển 100px trong 1\.11s, cubic-bezier\(0\.3, 0, 0\.2, 1\)/);
  assert.match(r.analysis[0], /Opacity: 0 → 100 trong 0\.83s, cubic-bezier\(0\.33, 0, 0\.67, 1\) ≈ Easy Ease \(F9\)/);
  assert.match(r.analysis.at(-1), /Lệch giữa các layer: 0\.12s \(~4 frame ở 30fps\)/);
  assert.match(r.addedToMotionNotes, /Đã học "Học từ layer 1 \+1" \(1\.23s\)\. Easing: .*Easy Ease \(F9\).* Lệch 0\.12s giữa các layer\. chữ bắt đầu nhẹ, hãm lại êm/);
  const notes = await call("ae_motion_notes", {});
  assert.ok(notes.notes.includes(r.addedToMotionNotes));
  assert.match(fs.readFileSync(path.join(r.folder, "notes.md"), "utf8"), /## Phân tích \(tự động\)[\s\S]*hãm lại êm[\s\S]*ae_library_apply "Học từ layer 1 \+1"/);
  // học lần nữa không ghi đè công thức cũ
  const r2 = await call("ae_learn_animation", {});
  eq(r2.learned, "Học từ layer 1 +1 (2)");
  // áp lại cho layer khác: giữ easing
  const t = addLayer("Mới", { text: "Mới", inPoint: 3 });
  await call("ae_library_apply", { name: r.learned, layers: ["Mới"] });
  // giữ khoảng trễ 0.1s giữa in point và keyframe đầu như bản gốc
  eq(P(t, "ADBE Transform Group", "ADBE Opacity").keys.map((k) => [round(k.time), k.value]), [[3.1, 0], [3.93, 100]]);
});

await test("ae_learn_animation: báo rõ khi chưa chọn layer hoặc layer chưa có keyframe", async ({ addLayer, call }) => {
  await assert.rejects(call("ae_learn_animation", {}), /Chưa chọn layer nào/);
  addLayer("Tĩnh").selected = true;
  await assert.rejects(call("ae_learn_animation", {}), /chưa có keyframe/);
  const { listRecipes } = await import("../server/userdata.js");
  assert.ok(!listRecipes().some((x) => x.name.startsWith("Học từ layer 1") && x.layers === 1 && x.name.includes("Tĩnh")));
});

await test("ae_list_media + ae_save_reference_study: học cả thư mục video ref (tên có dấu cách như thư mục Clipo)", async ({ call }) => {
  const boards = path.join(dataDir, "Clipo 2.0 Beta", "Boards");
  fs.mkdirSync(path.join(boards, "Board 1"), { recursive: true });
  for (const f of ["Board 1/intro.mp4", "Board 1/logo.MOV", "Board 1/thumb.jpg", "outro.webm", ".hidden.mp4", "notes.txt"]) fs.writeFileSync(path.join(boards, f), "x");
  let r = await call("ae_list_media", { folder: boards });
  eq(r.files.map((f) => f.name), ["intro.mp4", "logo.MOV", "outro.webm"]);
  r = await call("ae_list_media", { folder: boards, types: ["video", "image"], recursive: false });
  eq(r.files.map((f) => f.name), ["outro.webm"]);
  await assert.rejects(call("ae_list_media", { folder: path.join(boards, "không có") }), /Không có thư mục/);

  const s1 = await call("ae_save_reference_study", { video: path.join(boards, "Board 1/intro.mp4"), title: "Intro chữ to", analysis: "## Nhịp\nChữ vào 0.4s", keyPoints: ["Tiêu đề vào trong 0.4s, easeOutExpo, lệch 2 frame mỗi từ.", "Chuyển cảnh bằng mask wipe ngang 0.3s."], tags: ["title"] });
  assert.match(fs.readFileSync(s1.saved, "utf8"), /^# Intro chữ to\n\n- Video: .*intro\.mp4\n- Ngày học: \d{4}-\d{2}-\d{2}\n- Tag: title\n\n## Nhịp/);
  const s2 = await call("ae_save_reference_study", { video: "~/x.mp4", title: "Intro chữ to", analysis: "khác" });
  assert.match(s2.saved, /intro-chu-to-2\.md$/);
  const notes = (await call("ae_motion_notes", {})).notes;
  assert.match(notes, /## Học từ video ref\n- \[Intro chữ to\] Tiêu đề vào trong 0\.4s, easeOutExpo, lệch 2 frame mỗi từ\.\n- \[Intro chữ to\] Chuyển cảnh bằng mask wipe ngang 0\.3s\.\n$/);
  assert.equal(notes.split("## Học từ video ref").length, 2, "chỉ một tiêu đề mục");
});

// ---- Khung hình, dữ liệu ----
await test("ae_reframe_comp: 9:16 và 1:1 giữ cạnh ngắn; nền phủ kín, chữ thu vừa khung kể cả keyframe", async ({ comp, addLayer, call, items }) => {
  comp._build = (c) => {
    addLayer("BG", { rect: { left: 0, top: 0, width: 1920, height: 1080 } }, c);
    const t = addLayer("Title", {}, c);
    P(t, "ADBE Transform Group", "ADBE Position").value = [1460, 540, 0];
    const k = addLayer("Moving", {}, c);
    const p = P(k, "ADBE Transform Group", "ADBE Position");
    p.setValueAtTime(0, [960, 340, 0]); p.setValueAtTime(1, [960, 740, 0]);
  };
  comp._build(comp);
  const r = await call("ae_reframe_comp", { formats: ["9:16", "1:1"] });
  eq(r.created.map((c) => [c.comp, c.size]), [["Main 9x16", [1080, 1920]], ["Main 1x1", [1080, 1080]]]);
  const v = items.find((c) => c.name === "Main 9x16");
  const fit = 1080 / 1920, cover = 1920 / 1080;
  eq(round(P(v.layer("BG"), "ADBE Transform Group", "ADBE Scale").value), round([100 * cover, 100 * cover, 100]));
  eq(round(P(v.layer("Title"), "ADBE Transform Group", "ADBE Position").value), round([540 + 500 * fit, 960, 0]));
  eq(round(P(v.layer("Title"), "ADBE Transform Group", "ADBE Scale").value), round([100 * fit, 100 * fit, 100]));
  eq(round(P(v.layer("Moving"), "ADBE Transform Group", "ADBE Position").keys.map((k) => k.value[1])), round([960 - 200 * fit, 960 + 200 * fit]));
});

await test("ae_data_versions: CSV → nhiều comp, thay chữ và màu; báo cột sai", async ({ comp, addLayer, call, items }) => {
  comp._build = (c) => { addLayer("Name", { text: "Tên" }, c); addLayer("Score", { text: "0" }, c); };
  comp._build(comp);
  const csv = path.join(dataDir, "data.csv");
  fs.writeFileSync(csv, 'ten,diem,mau\n"Nguyễn, An",9,#ff0000\nBình,7,#00ff00\n');
  const r = await call("ae_data_versions", { csvPath: csv, nameField: "ten", mapping: { ten: "Name", diem: "Score", mau: { layer: "Name", type: "color" } } });
  eq(r.comps.map((c) => c.comp), ["Main - Nguyễn, An", "Main - Bình"]);
  const v = items.find((c) => c.name === "Main - Nguyễn, An");
  eq(P(v.layer("Name"), "ADBE Text Properties", "ADBE Text Document").value.text, "Nguyễn, An");
  eq(P(v.layer("Name"), "ADBE Text Properties", "ADBE Text Document").value.fillColor, [1, 0, 0]);
  eq(P(v.layer("Score"), "ADBE Text Properties", "ADBE Text Document").value.text, "9");
  await assert.rejects(call("ae_data_versions", { rows: [{ a: "1" }], mapping: { b: "Name" } }), /Không có cột "b"/);
  eq(parseCsv('a,b\n"x ""y""",2\n'), [{ a: 'x "y"', b: "2" }]);
});

// ---- Tự kiểm tra, render nền ----
await test("ae_self_test chạy hết danh sách, báo lỗi từng mục và xoá comp tạm", async ({ call, items }) => {
  const r = await call("ae_self_test", {});
  assert.ok(r.results.length >= 20);
  assert.ok(r.passed > 5 && r.failed > 0, "mô phỏng thiếu vài API nên phải có mục lỗi");
  eq(r.results.at(-1), { check: "Xoá comp tạm", ok: true, info: "ok" });
  assert.ok(!items.some((c) => c.name === "__claude_self_test__"));
  const menu = r.results.find((x) => x.check.startsWith("Lệnh menu Convert Audio"));
  assert.match(menu.error, /không tìm thấy/);
});

await test("render nền: theo dõi tiến độ từ dòng PROGRESS của aerender, huỷ được", async ({ call }) => {
  const fake = path.join(dataDir, "aerender");
  fs.writeFileSync(fake, '#!/bin/sh\necho "PROGRESS:  0;00;00;10 (11): 0 Seconds"\necho "PROGRESS:  0;00;00;29 (30): 0 Seconds"\nexit 0\n', { mode: 0o755 });
  const job = startAerenderJob({ aerender: fake, project: "/x.aep", comp: "Main", output: "/tmp/x.mp4", totalFrames: 60 });
  while (job.status === "running") await new Promise((r) => setTimeout(r, 20));
  const s = await call("ae_render_status", { jobId: job.id });
  eq([s[0].status, s[0].progress], ["done", "30/60 frame (50%)"]);
  const slow = path.join(dataDir, "aerender-slow");
  fs.writeFileSync(slow, "#!/bin/sh\nsleep 5\n", { mode: 0o755 });
  const j2 = startAerenderJob({ aerender: slow, project: "/x.aep", comp: "Main", output: "/tmp/y.mp4", totalFrames: 10 });
  const c = await call("ae_render_status", { jobId: j2.id, action: "cancel" });
  eq(c[0].status, "cancelled");
});

fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`\n${passed} test tool v1.6 (mô phỏng AE) ok`);
