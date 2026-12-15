// Đo chuyển động chính xác (server/track.js) trên video tổng hợp đã biết trước đáp án.
import assert from "node:assert/strict";
import { fitMotion, analyzeMotion, compareFits, cameraSeries } from "../server/track.js";
import { bezierAt } from "../server/vision.js";
import { EASINGS } from "../server/easing.js";

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };
const near = (a, b, e, m = "") => assert.ok(Math.abs(a - b) <= e, `${m} ${a} ≉ ${b} (±${e})`);
const W = 240, H = 136, FPS = 30;

// nền có hoạ tiết mịn (để đo camera) hoặc phẳng
const bgTex = (x, y) => 90 + 30 * Math.sin(x * 0.21) * Math.cos(y * 0.17) + 20 * Math.sin((x + 2 * y) * 0.07);
const bgFlat = () => 40;
// phần tử: thẻ sáng có chữ/chi tiết bên trong, kích thước 44×26
// chi tiết có mép mượt (khử răng cưa như ảnh thật)
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const elTex = (u, v) => 220 - 120 * smooth(0.1, 0.5, Math.sin(u * 0.9) * Math.sin(v * 1.3));
function frame(state, bg = bgTex) {
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let v = bg(x, y);
    for (const e of state) {
      const u = (x - e.x) / e.s, w = (y - e.y) / e.s;
      if (Math.abs(u) <= 22 && Math.abs(w) <= 13) {
        const covered = e.reveal === undefined || u + 22 <= 44 * e.reveal;
        if (covered) v = v * (1 - e.a) + elTex(u, w) * e.a;
      }
    }
    data[y * W + x] = v;
  }
  return { w: W, h: H, data };
}
const ease = (name, p) => bezierAt(EASINGS[name], Math.max(0, Math.min(1, p)));
// đoạn: 6 frame đứng trước, chuyển động trong `dur` giây, 8 frame đứng sau
function clip(stateAt, dur, bg) {
  const n = 6 + Math.round(dur * FPS) + 8, frames = [];
  for (let i = 0; i < n; i++) frames.push(frame(stateAt(Math.min(1, Math.max(0, (i - 6) / (dur * FPS)))), bg));
  return frames;
}

await test("fitMotion: đường cong biết trước → 2 key, đúng easing; overshoot → 3 key", () => {
  const t = Array.from({ length: 31 }, (_, i) => i / 30);
  const f = fitMotion(t, t.map((x) => 100 * ease("easeOutCubic", x)));
  assert.equal(f.keys.length, 2);
  near(f.keys[0].t, 0, 0.001); near(f.keys[1].t, 1, 0.07);
  assert.ok(f.spans[0].bezier.every((c, i) => Math.abs(c - EASINGS.easeOutCubic[i]) < 0.12), JSON.stringify(f.spans[0]));
  const g = fitMotion(t, t.map((x) => 100 * ease("easeOutBack", x)));
  assert.equal(g.keys.length, 3, JSON.stringify(g.keys));
  assert.ok(g.overshoot > 0.05 && g.overshoot < 0.15, String(g.overshoot));
  assert.ok(g.keys[1].value > 105);
  const still = fitMotion(t, t.map(() => 50));
  assert.equal(still.static, true);
  // hai chuyển động có khoảng giữ ở giữa → key hai đầu khoảng giữ
  const two = fitMotion(t, t.map((x) => (x < 0.3 ? 100 * ease("easeInOutCubic", x / 0.3) : x < 0.6 ? 100 : 100 + 50 * ease("easeInOutCubic", (x - 0.6) / 0.4))));
  assert.equal(two.keys.length, 4, JSON.stringify(two.keys));
});

await test("phần tử trượt vào có overshoot (easeOutBack 0.5s, 80px) → vị trí 3 key, overshoot, thời lượng đúng", () => {
  const frames = clip((p) => [{ x: 150 - 80 * (1 - ease("easeOutBack", p)), y: 68, s: 1, a: p > 0 ? 1 : 0 }], 0.5);
  // trước chuyển động phần tử chưa có → coi như nó bật lên ở frame đầu: dùng bản luôn hiện
  const frames2 = clip((p) => [{ x: 150 - 80 * (1 - ease("easeOutBack", p)), y: 68, s: 1, a: 1 }], 0.5);
  const r = analyzeMotion(frames2, { dt: 1 / FPS, t0: 0 });
  assert.equal(r.camera, null);
  const e = r.elements.find((x) => !x.position.static);
  assert.ok(e, JSON.stringify(r.elements.map((x) => x.summary)));
  const k = e.position.keys;
  assert.equal(k.length, 3, JSON.stringify(k));
  near(k[0].t, 0.2, 0.04, "bắt đầu"); near(k[2].t, 0.7, 0.1, "kết thúc");
  near(k[0].value[0], -80, 3, "quãng đường"); near(k[0].value[1], 0, 2);
  assert.ok(e.position.overshoot > 0.04, `overshoot ${e.position.overshoot}`);
  assert.ok(e.opacity.static && e.scale.static, e.summary);
  void frames;
});

await test("phần tử hiện dần (opacity 0→100 easeOutCubic 0.4s) trên nền phẳng", () => {
  const frames = clip((p) => [{ x: 120, y: 60, s: 1, a: ease("easeOutCubic", p) }], 0.4, bgFlat);
  const r = analyzeMotion(frames, { dt: 1 / FPS });
  const e = r.elements[0];
  assert.ok(e && !e.opacity.static, JSON.stringify(r));
  const k = e.opacity.keys;
  assert.equal(k.length, 2);
  near(k[0].value, 0, 6); near(k[1].value, 100, 2);
  near(k[0].t, 0.2, 0.04); near(k[1].t, 0.6, 0.12);
  assert.equal(e.spans === undefined, true);
  assert.ok(e.position.static, e.summary);
});

await test("phần tử phóng to (scale 40→100%) easeOutQuart 0.5s", () => {
  const frames = clip((p) => [{ x: 120, y: 68, s: 0.4 + 0.6 * ease("easeOutQuart", p), a: 1 }], 0.5, bgFlat);
  const r = analyzeMotion(frames, { dt: 1 / FPS });
  const e = r.elements[0];
  assert.ok(e && !e.scale.static, JSON.stringify(r.elements.map((x) => x.summary)));
  near(e.scale.keys[0].value, 40, 4); near(e.scale.keys[e.scale.keys.length - 1].value, 100, 1.5);
  assert.ok(e.position.static || Math.hypot(...e.position.keys[0].value) < 3, e.summary);
});

await test("reveal (wipe trái → phải) nhận ra là reveal, không phải fade", () => {
  const frames = clip((p) => [{ x: 120, y: 68, s: 1, a: 1, reveal: ease("easeInOutCubic", p) }], 0.5, bgFlat);
  const r = analyzeMotion(frames, { dt: 1 / FPS });
  const e = r.elements[0];
  assert.ok(e && !e.reveal.static, JSON.stringify(r.elements.map((x) => x.summary)));
  assert.equal(e.revealFrom, "trái");
  near(e.reveal.keys[0].value, 0, 10);
});

await test("camera push-in 100→112% easeInOutSine 0.8s: nhận ra camera, scale đúng", () => {
  const n = 6 + 24 + 6, frames = [];
  for (let i = 0; i < n; i++) {
    const z = 1 + 0.12 * ease("easeInOutSine", (i - 6) / 24);
    frames.push(frame([], (x, y) => bgTex((x - W / 2) / z + W / 2, (y - H / 2) / z + H / 2)));
  }
  const cam = cameraSeries(frames);
  near(cam.series[n - 1].scale, 112, 1.2, "cộng dồn");
  const r = analyzeMotion(frames, { dt: 1 / FPS });
  assert.ok(r.camera, JSON.stringify(r.notes));
  const k = r.camera.scale.keys;
  assert.equal(k.length, 2);
  near(k[1].value, 112, 1.2); near(k[0].t, 0.2, 0.07); near(k[1].t, 1.0, 0.1);
});

await test("phần tử thoát ra (mờ dần + trượt phải 50px, easeInCubic) → nhận là thoát ra, opacity 100→0", () => {
  const frames = clip((p) => [{ x: 120 + 50 * ease("easeInCubic", p), y: 68, s: 1, a: 1 - ease("easeInCubic", p) }], 0.4, bgFlat);
  const r = analyzeMotion(frames, { dt: 1 / FPS });
  assert.equal(r.elements.length, 1, JSON.stringify(r.elements.map((x) => x.summary)));
  const e = r.elements[0];
  assert.match(e.kind, /thoát ra/);
  near(e.opacity.keys[0].value, 100, 6); near(e.opacity.keys.at(-1).value, 0, 8);
  assert.ok(e.position.static || e.position.keys.at(-1).value[0] > 10, e.summary);
});

await test("compareFits: lệch thời gian, thời lượng, biên độ", () => {
  const t = Array.from({ length: 61 }, (_, i) => i / 30);
  const ref = fitMotion(t, t.map((x) => 100 * ease("easeOutCubic", (x - 0.2) / 0.6)));
  const got = fitMotion(t, t.map((x) => 80 * ease("easeOutCubic", (x - 0.3) / 0.9)));
  const c = compareFits(ref, got);
  near(c.startOffset, 0.1, 0.04); near(c.durationRatio, 1.5, 0.2); near(c.amplitudeRatio, 0.8, 0.03);
  assert.ok(c.curveDiff < 0.1, String(c.curveDiff));
});

console.log(`\n${passed} test đo chuyển động chính xác ok`);
