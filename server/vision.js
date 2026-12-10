// Đo chuyển động trong video ref bằng số liệu (không đoán bằng mắt):
// frame nhỏ → độ chênh điểm ảnh giữa các frame liền nhau ("năng lượng chuyển động") → điểm cắt cảnh, đoạn có chuyển động,
// và đường cong tiến trình của mỗi đoạn → cubic-bezier khớp nhất.
// Giới hạn: đo tốc độ chung của cả khung hình — chính xác khi mỗi lúc có một chuyển động chính; không thấy overshoot.
import fs from "fs";
import { EASINGS } from "./easing.js";
import { nearestEasing } from "./learn.js";

let PNGlib;
async function png() {
  if (!PNGlib) PNGlib = (await import("pngjs")).PNG; // nạp khi cần (panel CEP chỉ tải lúc quét video)
  return PNGlib;
}

/** PNG → ảnh xám thu nhỏ (lấy mẫu mỗi `step` px). */
export async function decodeGray(buf, step = 2) {
  const PNG = await png();
  const img = PNG.sync.read(buf);
  const w = Math.floor(img.width / step), h = Math.floor(img.height / step);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = ((y * step) * img.width + x * step) * 4;
      const a = img.data[i + 3] / 255;
      out[y * w + x] = (0.299 * img.data[i] + 0.587 * img.data[i + 1] + 0.114 * img.data[i + 2]) * a;
    }
  }
  return { w, h, data: out };
}

/** Độ chênh trung bình (0–255) giữa các frame liền nhau: diff[i] = chênh lệch giữa frame i và i+1. */
export function diffSeries(frames) {
  const out = [];
  for (let i = 0; i + 1 < frames.length; i++) {
    const a = frames[i].data, b = frames[i + 1].data;
    let s = 0;
    for (let k = 0; k < a.length; k++) s += Math.abs(a[k] - b[k]);
    out.push(s / a.length);
  }
  return out;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** Điểm cắt cảnh: một bước nhảy lớn, đứng riêng (frame trước và sau ít thay đổi). */
export function detectCuts(diffs, { minLevel = 25, ratio = 4 } = {}) {
  const base = Math.max(median(diffs), 0.5);
  const cuts = [];
  for (let i = 0; i < diffs.length; i++) {
    const d = diffs[i];
    const nb = Math.max(diffs[i - 1] ?? 0, diffs[i + 1] ?? 0);
    if (d >= minLevel && d >= ratio * base && d >= 2.5 * nb) cuts.push(i);
  }
  return cuts;
}

/** Đoạn có chuyển động: các khoảng liên tục có độ chênh vượt ngưỡng (bỏ qua điểm cắt). */
export function detectBursts(diffs, cuts = [], { minLen = 3 } = {}) {
  const cutSet = new Set(cuts);
  const clean = diffs.map((d, i) => (cutSet.has(i) ? 0 : d));
  const peak = Math.max(0, ...clean);
  if (peak < 0.3) return [];
  const thr = Math.max(0.3, Math.min(peak * 0.08, median(clean) * 1.5 + 0.2));
  const bursts = [];
  let s = -1;
  for (let i = 0; i <= clean.length; i++) {
    const on = i < clean.length && clean[i] > thr;
    if (on && s < 0) s = i;
    if (!on && s >= 0) { if (i - s >= minLen) bursts.push({ start: s, end: i }); s = -1; }
  }
  // Ngưỡng kép: nới hai đầu tới khi gần như hết chuyển động (đuôi chậm của ease-out / đầu chậm của ease-in)
  const low = Math.max(0.02, peak * 0.004);
  for (const b of bursts) {
    while (b.start > 0 && clean[b.start - 1] > low && !cutSet.has(b.start - 1)) b.start--;
    while (b.end < clean.length && clean[b.end] > low && !cutSet.has(b.end)) b.end++;
  }
  const merged = [];
  for (const b of bursts) {
    const last = merged[merged.length - 1];
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else merged.push({ ...b });
  }
  return merged.map((b) => ({ ...b, energy: clean.slice(b.start, b.end) }));
}

/** y của cubic-bezier tại x (giải x(s) = x bằng chia đôi). */
export function bezierAt(c, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const [x1, y1, x2, y2] = c;
  const bx = (s) => 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3;
  let lo = 0, hi = 1, s = x;
  for (let i = 0; i < 40; i++) { s = (lo + hi) / 2; if (bx(s) < x) lo = s; else hi = s; }
  return 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3;
}

/** Tiến trình (0→1) theo thời gian chuẩn hoá từ năng lượng của một đoạn. */
export function progressFromEnergy(energy) {
  const total = energy.reduce((a, b) => a + b, 0) || 1;
  const pts = [[0, 0]];
  let acc = 0;
  energy.forEach((e, i) => { acc += e; pts.push([(i + 1) / energy.length, acc / total]); });
  return pts;
}

/** Tìm cubic-bezier khớp nhất với các điểm tiến trình: thử mọi easing có sẵn rồi tinh chỉnh từng tham số. */
export function fitBezier(points) {
  const err = (c) => points.reduce((s, [x, y]) => s + (bezierAt(c, x) - y) ** 2, 0) / points.length;
  let best = [0.25, 0.1, 0.25, 1], be = err(best);
  for (const c of Object.values(EASINGS)) { const e = err(c); if (e < be) { be = e; best = [...c]; } }
  const lim = [[0, 1], [-0.5, 1.5], [0, 1], [-0.5, 1.5]];
  for (let step = 0.1; step > 0.004; step /= 2) {
    let improved = true;
    while (improved) {
      improved = false;
      for (let k = 0; k < 4; k++) for (const d of [-step, step]) {
        const c = [...best];
        c[k] = Math.min(lim[k][1], Math.max(lim[k][0], c[k] + d));
        const e = err(c);
        if (e < be - 1e-9) { be = e; best = c; improved = true; }
      }
    }
  }
  const r = (n) => Math.round(n * 100) / 100;
  return { bezier: best.map(r), rmse: Math.sqrt(be), name: nearestEasing(best.map(r)) };
}

/**
 * Phân tích chuỗi frame (đường dẫn PNG theo thứ tự thời gian, cách đều `dt` giây).
 * @returns {{ cuts: number[], segments: { start: number, end: number, duration: number, bezier: number[], easing: string|null, fit: string, peakAt: number }[], energy: number[] }}
 */
export async function analyzeFrames(files, dt, { step = 2, t0 = 0 } = {}) {
  const frames = [];
  for (const f of files) frames.push(await decodeGray(fs.readFileSync(f), step));
  const diffs = diffSeries(frames);
  const cutIdx = detectCuts(diffs);
  const bursts = detectBursts(diffs, cutIdx);
  const r3 = (n) => Math.round(n * 1000) / 1000;
  const segments = bursts.map((b) => {
    const fit = fitBezier(progressFromEnergy(b.energy));
    const peak = b.energy.indexOf(Math.max(...b.energy));
    const peakAt = (peak + 0.5) / b.energy.length;
    const mean = b.energy.reduce((a, x) => a + x, 0) / b.energy.length;
    const cv = Math.sqrt(b.energy.reduce((a, x) => a + (x - mean) ** 2, 0) / b.energy.length) / (mean || 1);
    const family = cv < 0.25 ? "linear" : peakAt < 0.3 ? "ease-out (giảm tốc)" : peakAt > 0.7 ? "ease-in (tăng tốc)" : "ease-in-out";
    return {
      family,
      start: r3(t0 + b.start * dt), end: r3(t0 + b.end * dt), duration: r3((b.end - b.start) * dt),
      bezier: fit.bezier, easing: fit.name ? `${fit.name} (gần đúng)` : null,
      fit: fit.rmse < 0.03 ? "tốt" : fit.rmse < 0.07 ? "khá" : "kém (nhiều chuyển động chồng nhau?)",
      peakAt: r3(peakAt), // vị trí tốc độ cao nhất trong đoạn (0 = đầu, 1 = cuối)
      note: family.startsWith("ease-out") && peakAt < 0.15 ? "ease-out mạnh: đuôi rất chậm có thể không đo được → thời lượng thật có thể dài hơn 10–30%, easing thật có thể mạnh hơn (Quart/Expo)" : undefined,
    };
  });
  return { cuts: cutIdx.map((i) => r3(t0 + (i + 1) * dt)), segments, energy: diffs.map((d) => Math.round(d * 10) / 10) };
}
