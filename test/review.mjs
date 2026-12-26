// ae_review: xem cả video một lần, lần sau chỉ xem đoạn đã đổi; nhớ ý đã bị từ chối.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-claude-data-"));
process.env.AE_MCP_DATA_DIR = dataDir;
const { createTools } = await import("../server/tools.js");
const { pickTimes } = await import("../server/tools-review.js");
const { createAe } = await import("./ae-sim.mjs");

const ae = createAe();
const t = createTools({ runJsx: ae.runJsx, workDir: os.tmpdir() }).find((x) => x.name === "ae_review");
const review = async (args) => { const r = await t.handler(z.object(t.shape).parse({ comp: "Main", ...args })); return { ...JSON.parse(r.content[0].text), images: r.content.filter((c) => c.type === "image").length }; };
const P = (l, ...p) => p.reduce((g, k) => g.property(k), l);

// Main (10s) gồm nền và 2 cảnh precomp: Scene 1 ở 0–4s, Scene 2 ở 4–10s
const s1 = ae.makeComp("Scene 1"), s2 = ae.makeComp("Scene 2");
ae.addLayer("Title", { text: "Hi" }, s1);
const logo = ae.addLayer("Logo", { inPoint: 1, outPoint: 3 }, s2);
ae.addLayer("BG");
const l1 = ae.comp.layers.add(s1), l2 = ae.comp.layers.add(s2);
l1._out = 4; l2.startTime = 4; l2._in = 0; l2._out = 6;
const n0 = ae.items.length;

let r = await review({});
assert.deepEqual([r.status, r.images, r.sheetTimes.length], ["lần đầu xem", 1, 8]);
assert.equal(ae.items.length, n0, "comp tạm phải được xoá");
await review({ action: "save", summary: "Video logo", scenes: [{ from: 0, to: 4, notes: "tiêu đề" }, { from: 4, to: 10, notes: "logo" }] });
r = await review({ action: "ideas", ideas: [{ text: "Thêm hạt bụi" }, { text: "Glow logo" }] });
assert.deepEqual(r.ideas, ["i1 [proposed] Thêm hạt bụi", "i2 [proposed] Glow logo"]);
await review({ action: "ideas", ideas: [{ id: "i1", status: "rejected", reason: "rối" }] });
console.log("ok - lần đầu: một ảnh cả video, lưu nhận xét + ý tưởng, dọn comp tạm");

r = await review({});
assert.deepEqual([r.status, r.images, r.scenes.length], ["không có gì thay đổi từ lần xem trước", 0, 2]);
assert.deepEqual(r.ideas[0], { id: "i1", text: "Thêm hạt bụi", status: "rejected", reason: "rối" });
console.log("ok - không đổi gì: trả nhận xét + ý bị từ chối, không có ảnh");

// sửa layer bên trong precomp Scene 2 (1–3s trong precomp = 5–7s của video)
P(logo, "ADBE Transform Group", "ADBE Opacity").setValue(50);
r = await review({});
assert.deepEqual(r.changes, ["Scene 2 › Logo: đã sửa (5–7s)"]);
assert.ok(r.images === 1 && r.sheetTimes.every((x) => x >= 5 && x <= 7), JSON.stringify(r.sheetTimes));
r = await review({});
assert.equal(r.changes.length, 1, "chưa save thì vẫn tính là chưa xem");
await review({ action: "save", scenes: [{ from: 4, to: 10, notes: "logo mờ 50%" }] });
r = await review({});
assert.deepEqual([r.images, r.scenes.map((s) => s.notes)], [0, ["tiêu đề", "logo mờ 50%"]]);
console.log("ok - sửa trong precomp: chỉ xem đúng đoạn 5–7s, cảnh khác giữ nhận xét cũ");

// thêm / xoá / đổi thứ tự layer
ae.addLayer("Sticker", { inPoint: 2, outPoint: 3 });
s1.layers.length = 0;
ae.comp.layers.splice(0, 2, ae.comp.layers[1], ae.comp.layers[0]);
r = await review({});
assert.deepEqual([...r.changes].sort(), ["Main: đổi thứ tự layer (0–10s)", "Scene 1 › Title: đã xoá (0–4s)", "Sticker: mới thêm (2–3s)"].sort());
r = await review({ fresh: true });
assert.deepEqual([r.status, r.ideas.length], ["lần đầu xem", 2]);
r = await review({ action: "look", from: 2, to: 3, count: 4 });
assert.deepEqual([r.images, r.sheetTimes], [1, [2.13, 2.38, 2.63, 2.88]]);
await assert.rejects(review({ action: "ideas", ideas: [{ id: "i9", status: "done" }] }), /Không có ý i9/);
assert.ok(pickTimes(Array.from({ length: 30 }, (_, i) => ({ from: i * 3, to: i * 3 + 1 })), 90, 12).length === 12);
console.log("ok - thêm/xoá/đổi thứ tự layer, xem lại từ đầu vẫn nhớ ý cũ, look một đoạn");
fs.rmSync(dataDir, { recursive: true, force: true });
console.log("\n4 test xem lại video ok");
