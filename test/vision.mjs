// Đo chuyển động từ frame (server/vision.js) trên video tổng hợp có easing đã biết.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { analyzeFrames, bezierAt, fitBezier, progressFromEnergy } from "../server/vision.js";
import { EASINGS } from "../server/easing.js";

const W = 640, H = 360;
/** Một frame: hình vuông 60px tại x (khử răng cưa theo phần điểm ảnh bị phủ) trên nền `bg`. */
function frame(x, bg = 0) {
  const p = new PNG({ width: W, height: H });
  for (let y = 0; y < H; y++) for (let i = 0; i < W; i++) {
    const cov = Math.max(0, Math.min(1, i + 1 - x)) * Math.max(0, Math.min(1, x + 60 - i));
    const v = y >= 150 && y < 210 ? Math.round(bg + (255 - bg) * cov) : bg;
    const k = (y * W + i) * 4;
    p.data[k] = p.data[k + 1] = p.data[k + 2] = v; p.data[k + 3] = 255;
  }
  return PNG.sync.write(p);
}

async function video(curveName, moveFrames = 24) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-vision-"));
  const files = [];
  const push = (b) => { const f = path.join(dir, `${String(files.length).padStart(3, "0")}.png`); fs.writeFileSync(f, b); files.push(f); };
  for (let i = 0; i < 5; i++) push(frame(40));                                                  // đứng yên 5 frame
  for (let i = 1; i <= moveFrames; i++) push(frame(40 + 480 * bezierAt(EASINGS[curveName], i / moveFrames))); // chuyển động
  for (let i = 0; i < 6; i++) push(frame(520));
  for (let i = 0; i < 6; i++) push(frame(520, 120));                                             // cắt cảnh: nền đổi
  const r = await analyzeFrames(files, 1 / 30, { step: 4 });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
}

let passed = 0;
const ok = (name) => { passed++; console.log("ok -", name); };

for (const [curve, family] of [["easeOutCubic", "ease-out"], ["easeInOutSine", "ease-in-out"], ["easeInCubic", "ease-in"], ["linear", "linear"]]) {
  const r = await video(curve);
  assert.deepEqual(r.cuts, [1.167], `${curve}: cắt cảnh ở frame 35`);
  assert.equal(r.segments.length, 1, `${curve}: một đoạn chuyển động`);
  const s = r.segments[0];
  assert.ok(s.family.startsWith(family), `${curve}: nhóm ${s.family}`);
  assert.ok(s.start >= 0.1 && s.start <= 0.3, `${curve}: bắt đầu ${s.start}`);
  assert.ok(s.duration >= 0.55 && s.duration <= 0.85, `${curve}: thời lượng ${s.duration} (thật 0.8s)`);
  ok(`${curve}: cắt cảnh 1.167s, 1 đoạn ${s.start}–${s.end}s, nhóm "${s.family}", ≈ ${s.easing}`);
}

// fitBezier khớp chính xác khi có đủ đường tiến trình
const pts = Array.from({ length: 31 }, (_, i) => [i / 30, bezierAt(EASINGS.easeOutQuint, i / 30)]);
const f = fitBezier(pts);
assert.ok(f.rmse < 0.01 && f.name === "easeOutQuint", JSON.stringify(f));
assert.deepEqual(progressFromEnergy([1, 1]), [[0, 0], [0.5, 0.5], [1, 1]]);
ok("fitBezier tìm lại easeOutQuint từ đường tiến trình");

// không có chuyển động → không có đoạn nào
const still = await (async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-vision-"));
  const files = Array.from({ length: 10 }, (_, i) => { const p = path.join(dir, `${i}.png`); fs.writeFileSync(p, frame(100)); return p; });
  const r = await analyzeFrames(files, 1 / 30, { step: 4 });
  fs.rmSync(dir, { recursive: true, force: true });
  return r;
})();
assert.deepEqual([still.cuts, still.segments], [[], []]);
ok("video đứng yên: không có cắt cảnh hay chuyển động");

console.log(`\n${passed} test đo chuyển động ok`);
