// Đo chuyển động chính xác của video ref (v1.12):
//  - globalMotion / cameraSeries: chuyển động chung của khung hình (camera: zoom, trượt, xoay) bằng so khớp khối.
//  - trackElements: tách từng phần tử thay đổi trong một đoạn, bám theo nó qua mọi frame
//    (vị trí, scale, độ mờ, phần hiện ra khi reveal) bằng so khớp mẫu + mô hình alpha trên nền sạch.
//  - fitMotion: biến đường cong đo được thành ÍT keyframe sạch nhất (key ở điểm nghỉ và điểm đổi chiều)
//    + cubic-bezier cho từng đoạn → overshoot / nảy thành key riêng, không cần expression.
// Mọi ảnh là ảnh xám { w, h, data: Float32Array } (xem vision.decodeGray).
import { fitBezier } from "./vision.js";

// ---------- tiện ích ảnh ----------
export function makeImage(w, h, fill = 0) { const data = new Float32Array(w * h); if (fill) data.fill(fill); return { w, h, data }; }

export function downsample(f) {
  const w = Math.max(1, f.w >> 1), h = Math.max(1, f.h >> 1), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = 2 * y * f.w + 2 * x;
    out[y * w + x] = (f.data[i] + f.data[i + 1] + f.data[i + f.w] + f.data[i + f.w + 1]) / 4;
  }
  return { w, h, data: out };
}

/** Lấy mẫu song tuyến; ngoài khung trả về NaN. */
export function sample(f, x, y) {
  if (x < 0 || y < 0 || x > f.w - 1 || y > f.h - 1) return NaN;
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, f.w - 1), y1 = Math.min(y0 + 1, f.h - 1);
  const fx = x - x0, fy = y - y0, d = f.data;
  const a = d[y0 * f.w + x0], b = d[y0 * f.w + x1], c = d[y1 * f.w + x0], e = d[y1 * f.w + x1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + e) * fx * fy;
}

export function gradient(f) {
  const g = new Float32Array(f.w * f.h);
  for (let y = 1; y < f.h - 1; y++) for (let x = 1; x < f.w - 1; x++) {
    const i = y * f.w + x;
    g[i] = Math.abs(f.data[i + 1] - f.data[i - 1]) + Math.abs(f.data[i + f.w] - f.data[i - f.w]);
  }
  return g;
}

const median = (xs) => { const s = Float64Array.from(xs).sort(); return s.length ? s[s.length >> 1] : 0; };

// ---------- camera: chuyển động chung ----------
function blockSad(a, b, x, y, dx, dy, r) {
  let s = 0;
  for (let j = -r; j <= r; j++) {
    const ya = y + j, yb = ya + dy;
    if (yb < 0 || yb >= b.h) return Infinity;
    for (let i = -r; i <= r; i++) {
      const xb = x + i + dx;
      if (xb < 0 || xb >= b.w) return Infinity;
      s += Math.abs(a.data[ya * a.w + x + i] - b.data[yb * b.w + xb]);
    }
  }
  return s;
}

function solve(A, b) { // Gauss có chọn trụ
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const k = M[r][c] / M[c][c]; for (let k2 = c; k2 <= n; k2++) M[r][k2] -= k * M[c][k2]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** Khớp biến đổi đồng dạng p' = z·(p − c) + c + t (z = a + ib: scale + xoay) từ các vector chuyển động, loại điểm lệch. */
export function fitSimilarity(vecs, cx, cy) {
  let use = vecs, res = null;
  for (let it = 0; it < 4 && use.length >= 3; it++) {
    const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], B = [0, 0, 0, 0];
    for (const v of use) {
      const X = v.x - cx, Y = v.y - cy, u = v.x + v.dx - cx, w = v.y + v.dy - cy;
      const rows = [[X, -Y, 1, 0, u], [Y, X, 0, 1, w]];
      for (const r of rows) for (let i = 0; i < 4; i++) { B[i] += r[i] * r[4]; for (let j = 0; j < 4; j++) A[i][j] += r[i] * r[j]; }
    }
    const s = solve(A, B);
    if (!s) break;
    const [a, b, tx, ty] = s;
    const err = (v) => { const X = v.x - cx, Y = v.y - cy; return Math.hypot(a * X - b * Y + tx - (v.x + v.dx - cx), b * X + a * Y + ty - (v.y + v.dy - cy)); };
    const errs = use.map(err), m = median(errs), lim = Math.max(0.6, 2.5 * m);
    res = { a, b, tx, ty, inliers: use.length, residual: m };
    const keep = use.filter((v, i) => errs[i] <= lim);
    if (keep.length === use.length) break;
    use = keep;
  }
  return res;
}

/** Chuyển động chung từ frame a sang frame b (cùng cỡ). Trả về null nếu khung hình quá phẳng để đo. */
export function globalMotion(a, b, { block = 6, spacing = 14, radius = 6 } = {}) {
  const ga = gradient(a), half = [downsample(a), downsample(b)];
  const vecs = [];
  for (let y = block + 2; y < a.h - block - 2; y += spacing) for (let x = block + 2; x < a.w - block - 2; x += spacing) {
    let tex = 0;
    for (let j = -block; j <= block; j += 2) for (let i = -block; i <= block; i += 2) tex += ga[(y + j) * a.w + x + i];
    if (tex / ((block + 1) * (block + 1)) < 6) continue; // vùng phẳng: không đo được
    // thô ở nửa độ phân giải, rồi tinh ở độ phân giải gốc
    let best = Infinity, bx = 0, by = 0;
    const hx = x >> 1, hy = y >> 1, hr = Math.max(2, block >> 1);
    if (hx - hr < 0 || hy - hr < 0 || hx + hr >= half[0].w || hy + hr >= half[0].h) continue;
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const s = blockSad(half[0], half[1], hx, hy, dx, dy, hr);
      if (s < best) { best = s; bx = dx; by = dy; }
    }
    best = Infinity;
    let fx = bx * 2, fy = by * 2, rx = fx, ry = fy;
    const sads = {};
    for (let dy = fy - 2; dy <= fy + 2; dy++) for (let dx = fx - 2; dx <= fx + 2; dx++) {
      const s = blockSad(a, b, x, y, dx, dy, block);
      sads[dx + "," + dy] = s;
      if (s < best) { best = s; rx = dx; ry = dy; }
    }
    if (!isFinite(best)) continue;
    // nội suy dưới pixel (parabol)
    const sub = (m, z, p) => (isFinite(m) && isFinite(p) && m + p - 2 * z > 0 ? (m - p) / (2 * (m + p - 2 * z)) : 0);
    const ox = sub(sads[rx - 1 + "," + ry], best, sads[rx + 1 + "," + ry]);
    const oy = sub(sads[rx + "," + (ry - 1)], best, sads[rx + "," + (ry + 1)]);
    vecs.push({ x, y, dx: rx + ox, dy: ry + oy });
  }
  if (vecs.length < 8) return null;
  const fit = fitSimilarity(vecs, a.w / 2, a.h / 2);
  if (!fit) return null;
  return { ...fit, blocks: vecs.length, inlierRatio: fit.inliers / vecs.length };
}

/** Biến đổi từ frame a sang b, đoán trước bằng biến đổi `prior` (để đo thẳng so với frame gốc, không cộng dồn sai số). */
export function guidedMotion(a, b, prior, { block = 6, spacing = 16, radius = 3 } = {}) {
  const ga = gradient(a), cx = a.w / 2, cy = a.h / 2, vecs = [];
  for (let y = block + 2; y < a.h - block - 2; y += spacing) for (let x = block + 2; x < a.w - block - 2; x += spacing) {
    let tex = 0;
    for (let j = -block; j <= block; j += 2) for (let i = -block; i <= block; i += 2) tex += ga[(y + j) * a.w + x + i];
    if (tex / ((block + 1) * (block + 1)) < 6) continue;
    const X = x - cx, Y = y - cy;
    const zx = prior.a * X - prior.b * Y + cx + prior.tx, zy = prior.b * X + prior.a * Y + cy + prior.ty;
    const sc = Math.hypot(prior.a, prior.b);
    // so khối có tính đến scale đã đoán: lấy mẫu khối của b theo tỉ lệ sc quanh (zx + dx, zy + dy)
    const cost = (dx, dy) => {
      let s = 0;
      for (let j = -block; j <= block; j++) for (let i = -block; i <= block; i++) {
        const v = sample(b, zx + dx + (prior.a * i - prior.b * j), zy + dy + (prior.b * i + prior.a * j));
        if (isNaN(v)) return Infinity;
        s += Math.abs(a.data[(y + j) * a.w + x + i] - v);
      }
      return s;
    };
    let best = Infinity, bx = 0, by = 0;
    const c = {};
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const v = cost(dx, dy); c[dx + "," + dy] = v;
      if (v < best) { best = v; bx = dx; by = dy; }
    }
    if (!isFinite(best)) continue;
    const sub = (m, z, p) => (isFinite(m) && isFinite(p) && m + p - 2 * z > 0 ? (m - p) / (2 * (m + p - 2 * z)) : 0);
    const ox = sub(c[bx - 1 + "," + by], best, c[bx + 1 + "," + by]), oy = sub(c[bx + "," + (by - 1)], best, c[bx + "," + (by + 1)]);
    void sc;
    vecs.push({ x, y, dx: zx + bx + ox - x, dy: zy + by + oy - y });
  }
  if (vecs.length < 8) return null;
  const fit = fitSimilarity(vecs, cx, cy);
  return fit ? { ...fit, blocks: vecs.length, inlierRatio: fit.inliers / vecs.length } : null;
}

/** Camera qua chuỗi frame: biến đổi so với frame đầu → scale %, xoay °, dời (px của frame). Đo thẳng so với frame đầu (có đoán trước). */
export function cameraSeries(frames) {
  let cur = { a: 1, b: 0, tx: 0, ty: 0 }, ok = 0;
  const out = [{ scale: 100, rotation: 0, x: 0, y: 0 }];
  const quality = [];
  for (let i = 1; i < frames.length; i++) {
    // đoán: biến đổi frame trước + một bước theo frame liền kề
    let guess = cur;
    const step = globalMotion(frames[i - 1], frames[i]);
    if (step && step.inlierRatio > 0.5) {
      guess = { a: step.a * cur.a - step.b * cur.b, b: step.a * cur.b + step.b * cur.a, tx: step.a * cur.tx - step.b * cur.ty + step.tx, ty: step.b * cur.tx + step.a * cur.ty + step.ty };
    }
    const g = guidedMotion(frames[0], frames[i], guess);
    if (g && g.inlierRatio > 0.5) { cur = { a: g.a, b: g.b, tx: g.tx, ty: g.ty }; ok++; quality.push(g.inlierRatio); }
    else cur = guess;
    out.push({ scale: Math.hypot(cur.a, cur.b) * 100, rotation: (Math.atan2(cur.b, cur.a) * 180) / Math.PI, x: cur.tx, y: cur.ty });
  }
  return { series: out, measured: ok / Math.max(1, frames.length - 1), quality: quality.length ? median(quality) : 0 };
}

/** Độ chênh trung bình giữa a và b sau khi bù chuyển động camera (để biết camera giải thích được bao nhiêu thay đổi). */
export function residualAfter(a, b, cam) {
  const { a: za, b: zb, tx, ty } = cam, cx = a.w / 2, cy = a.h / 2;
  let raw = 0, res = 0, n = 0;
  for (let y = 2; y < a.h - 2; y += 2) for (let x = 2; x < a.w - 2; x += 2) {
    const X = x - cx, Y = y - cy, v = sample(b, za * X - zb * Y + cx + tx, zb * X + za * Y + cy + ty);
    if (isNaN(v)) continue;
    const va = a.data[y * a.w + x];
    raw += Math.abs(va - b.data[y * b.w + x]); res += Math.abs(va - v); n++;
  }
  return { raw: raw / Math.max(1, n), residual: res / Math.max(1, n) };
}

// ---------- phần tử ----------
function components(mask, w, h, minArea) {
  const lab = new Int32Array(w * h), comps = [];
  let id = 0;
  for (let s = 0; s < w * h; s++) {
    if (!mask[s] || lab[s]) continue;
    id++;
    const st = [s];
    lab[s] = id;
    let n = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    while (st.length) {
      const p = st.pop(), x = p % w, y = (p / w) | 0;
      n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= w * h || (q === p - 1 && x === 0) || (q === p + 1 && x === w - 1)) continue;
        if (mask[q] && !lab[q]) { lab[q] = id; st.push(q); }
      }
    }
    if (n >= minArea) comps.push({ id, area: n, x0, y0, x1, y1 });
  }
  return { lab, comps };
}

function dilate(mask, w, h, r) {
  let cur = mask;
  for (let k = 0; k < r; k++) {
    const nx = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      nx[i] = cur[i] || (x > 0 && cur[i - 1]) || (x < w - 1 && cur[i + 1]) || (y > 0 && cur[i - w]) || (y < h - 1 && cur[i + w]) ? 1 : 0;
    }
    cur = nx;
  }
  return cur;
}

/**
 * Vùng thay đổi giữa A (trước) và B (sau), mỗi vùng gán cho phía có phần tử: phía có ĐƯỜNG VIỀN mạnh ngay mép vùng
 * (bóng của phần tử), còn phía kia là nền liền mạch qua mép. Vùng có viền ở cả hai phía (dời chỗ ít, chồng lên nhau) → cả hai.
 */
export function changeRegions(A, B, thr, minArea) {
  const w = A.w, h = A.h, gA = gradient(A), gB = gradient(B);
  const diff = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (Math.abs(A.data[i] - B.data[i]) > thr) diff[i] = 1;
  const grown = dilate(diff, w, h, 2);
  const { lab, comps } = components(grown, w, h, minArea);
  const stat = new Map(comps.map((c) => [c.id, { c, eA: 0, eB: 0, n: 0, x0: w, y0: h, x1: 0, y1: 0 }]));
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, st = stat.get(lab[i]);
    if (!st || !diff[i]) continue;
    if (x < st.x0) st.x0 = x; if (x > st.x1) st.x1 = x; if (y < st.y0) st.y0 = y; if (y > st.y1) st.y1 = y;
    // mép vùng thay đổi: trong vùng nhưng có hàng xóm không đổi
    if (diff[i - 1] && diff[i + 1] && diff[i - w] && diff[i + w]) continue;
    st.eA += gA[i]; st.eB += gB[i]; st.n++;
  }
  const out = [];
  for (const st of stat.values()) {
    if (!st.n) continue;
    const rect = { x0: Math.max(0, st.x0 - 1), y0: Math.max(0, st.y0 - 1), x1: Math.min(w - 1, st.x1 + 1), y1: Math.min(h - 1, st.y1 + 1) };
    const side = st.eB > st.eA * 1.4 ? "end" : st.eA > st.eB * 1.4 ? "start" : "both";
    out.push({ rect, side, area: st.c.area, id: st.c.id });
  }
  return { lab, regions: out.sort((a, b) => b.area - a.area) };
}

/** Nền nội suy cho vùng mask (từ điểm gần nhất ngoài vùng theo 4 hướng); giữ điểm ảnh gốc nếu nó đã giống nền. */
function cleanPlate(img, mask) {
  const { w, h, data } = img, src = Float32Array.from(data);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!mask[i]) continue;
    let sum = 0, ws = 0;
    for (const [sx, sy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let xx = x, yy = y, d = 0;
      while (xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx]) { xx += sx; yy += sy; d++; }
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      sum += src[yy * w + xx] / d; ws += 1 / d;
    }
    if (!ws) continue;
    const bg = sum / ws;
    if (Math.abs(src[i] - bg) > 18) data[i] = bg;
  }
}

const DEFAULTS = { thr: 14, minArea: 24, maxElements: 6, samples: 900 };

/** Chọn điểm mẫu của mẫu (template): ưu tiên điểm có cạnh, cộng một lưới đều để giữ phần mảng màu. */
export function templatePoints(T, P, rect, n) {
  const g = gradient(T), pts = [];
  for (let y = rect.y0; y <= rect.y1; y++) for (let x = rect.x0; x <= rect.x1; x++) {
    const i = y * T.w + x, tv = T.data[i], pv = P.data[i];
    pts.push({ x, y, t: tv, w: 0.15 + Math.min(1, g[i] / 40) + (Math.abs(tv - pv) > 10 ? 0.5 : 0) });
  }
  if (pts.length <= n) return pts;
  pts.sort((a, b) => b.w - a.w);
  const strong = pts.slice(0, Math.floor(n * 0.6)), rest = pts.slice(Math.floor(n * 0.6));
  const stepR = rest.length / (n - strong.length);
  for (let k = 0; k < n - strong.length; k++) strong.push(rest[Math.floor(k * stepR)]);
  return strong;
}

/** Đánh giá một ứng viên (dx, dy, s) ở frame F: alpha tốt nhất và sai số; nền sạch P. */
export function evalCandidate(F, P, pts, cx, cy, dx, dy, s, alphaFixed) {
  let num = 0, den = 0, cnt = 0;
  const vals = new Float64Array(pts.length * 2);
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k], x = cx + s * (p.x - cx) + dx, y = cy + s * (p.y - cy) + dy;
    const f = sample(F, x, y), bg = sample(P, x, y);
    if (isNaN(f) || isNaN(bg)) { vals[2 * k] = NaN; continue; }
    vals[2 * k] = f - bg; vals[2 * k + 1] = p.t - bg;
    num += p.w * (f - bg) * (p.t - bg); den += p.w * (p.t - bg) * (p.t - bg); cnt++;
  }
  if (cnt < pts.length * 0.4) return { err: Infinity };
  const free = den > 1e-6 ? Math.max(0, Math.min(1, num / den)) : 1;
  // khi tìm vị trí: giữ alpha cố định (≈ frame kề), nếu không thì "alpha = 0 ở vùng trống" luôn khớp hoàn hảo
  const alpha = alphaFixed === undefined ? free : alphaFixed;
  let e = 0, wsum = 0, hitT = 0, hitP = 0, nT = 0, mx = 0, my = 0;
  for (let k = 0; k < pts.length; k++) {
    const d = vals[2 * k];
    if (isNaN(d)) continue;
    const p = pts[k], td = vals[2 * k + 1];
    e += p.w * (d - alpha * td) ** 2; wsum += p.w;
    if (Math.abs(td) > 16) { // điểm mà phần tử khác nền rõ: đang hiện (giống mẫu) hay chưa (giống nền)?
      nT++;
      if (Math.abs(d - td) < 0.3 * Math.abs(td)) { hitT++; mx += p.x; my += p.y; } else if (Math.abs(d) < 0.3 * Math.abs(td)) hitP++;
    }
  }
  return { err: e / Math.max(wsum, 1e-6), alpha: free, inside: cnt / pts.length, hitT, hitP, nT, cxT: hitT ? mx / hitT : cx, cyT: hitT ? my / hitT : cy };
}

/** Bám một phần tử ngược thời gian từ frame cuối (nơi mẫu được lấy) về frame đầu. frames[last] = frame mẫu. */
function trackOne(frames, P, rect, opts) {
  const T = frames[frames.length - 1];
  const pts = templatePoints(T, P, rect, opts.samples);
  const cx = (rect.x0 + rect.x1) / 2, cy = (rect.y0 + rect.y1) / 2;
  const n = frames.length, out = new Array(n);
  out[n - 1] = { dx: 0, dy: 0, s: 1, alpha: 1, coverage: 1, err: 0 };
  let lost = 0;
  for (let k = n - 2; k >= 0; k--) {
    const p1 = out[k + 1], p2 = out[k + 2] || p1;
    const vx = p1.dx - p2.dx, vy = p1.dy - p2.dy, vs = p1.s / p2.s;
    const px = p1.dx + vx, py = p1.dy + vy, ps = Math.max(0.05, p1.s * vs);
    const r = Math.min(40, Math.max(3, Math.ceil(Math.hypot(vx, vy) * 0.8) + 3));
    let best = { err: Infinity, score: Infinity }, bx = px, by = py, bs = ps;
    const af = Math.max(0.3, p1.alpha);
    // đổi scale phải "đáng": phạt nhẹ theo độ đổi so với dự đoán (tránh scale trôi khi phần tử bị che / ra ngoài khung)
    const pen = (sc) => 1 + 2 * Math.min(Math.abs(Math.log(sc / ps)), Math.abs(Math.log(sc / p1.s)));
    const tryAt = (x, y, sc) => {
      const c = evalCandidate(frames[k], P, pts, cx, cy, x, y, sc, af);
      c.score = c.err * pen(sc);
      if (!(best.score <= c.score)) { best = c; bx = x; by = y; bs = sc; }
    };
    // vị trí: lưới dày (1px) gần chỗ dự đoán, thưa (2px) ở xa; luôn gồm điểm dự đoán
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if ((Math.abs(dx) > 6 || Math.abs(dy) > 6) && (dx % 2 || dy % 2)) continue;
      tryAt(px + dx, py + dy, ps);
    }
    // ... và quanh vị trí frame kề (chuyển động có thể dừng đột ngột: dự đoán theo vận tốc sẽ vượt quá)
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) tryAt(p1.dx + dx, p1.dy + dy, p1.s);
    // scale: quanh vị trí tốt nhất
    const x0 = bx, y0 = by;
    // phần tử đang ra/vào mép khung (một phần ở ngoài): scale không đo tin được → giữ scale của frame kề
    const edge = best.inside !== undefined && best.inside < 0.9;
    if (edge) { const c0 = evalCandidate(frames[k], P, pts, cx, cy, bx, by, p1.s, af); c0.score = c0.err; best = c0; bs = p1.s; }
    if (!edge) for (const base of ps === p1.s ? [ps] : [ps, p1.s]) for (const sc of [base * 0.85, base * 0.92, base * 0.96, base, base * 1.04, base * 1.08, base * 1.15]) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) tryAt(x0 + dx, y0 + dy, sc);
    // tinh chỉnh: bước nhỏ dần cho dx, dy, s
    for (const st of [1, 0.5, 0.25]) {
      let improved = true;
      while (improved) {
        improved = false;
        for (const [ddx, ddy, dds] of (edge ? [[st, 0, 0], [-st, 0, 0], [0, st, 0], [0, -st, 0]] : [[st, 0, 0], [-st, 0, 0], [0, st, 0], [0, -st, 0], [0, 0, 0.01 * st], [0, 0, -0.01 * st]])) {
          const ns = Math.max(0.05, bs + dds), c = evalCandidate(frames[k], P, pts, cx, cy, bx + ddx, by + ddy, ns, af);
          c.score = c.err * pen(ns);
          if (c.score < best.score - 1e-9) { best = c; bx += ddx; by += ddy; bs = ns; improved = true; }
        }
      }
    }
    best = evalCandidate(frames[k], P, pts, cx, cy, bx, by, bs); // alpha tự do ở vị trí đã chọn
    const reveal = best.nT > 8 && (best.hitT + best.hitP) / best.nT > 0.75 && best.hitT / best.nT > 0.08 && best.hitP / best.nT > 0.03;
    const coverage = best.nT > 8 ? best.hitT / Math.max(1, best.hitT + best.hitP) : 1;
    out[k] = { dx: bx, dy: by, s: bs, alpha: best.alpha, coverage: reveal ? coverage : 1, rv: reveal, err: best.err, revealCx: best.cxT - cx, revealCy: best.cyT - cy };
    // phần tử đã biến mất (alpha ~ 0): vị trí không còn đo được → giữ vị trí, dừng
    if (best.alpha < 0.06 || (reveal && coverage < 0.03)) {
      if (++lost >= 2) { for (let j = k - 1; j >= 0; j--) out[j] = { ...out[k], alpha: reveal ? out[k].alpha : 0, coverage: reveal ? 0 : out[k].coverage, hidden: true }; break; }
    } else lost = 0;
  }
  return { pts: pts.length, track: out, center: [cx, cy] };
}

/**
 * Tách và bám các phần tử thay đổi trong một đoạn frame (cùng một cảnh, camera đứng yên).
 * frames[0] = trạng thái trước chuyển động, frames[last] = sau chuyển động.
 * Trả về phần tử với rect cuối (px của frame) và chuỗi { dx, dy, s, alpha, coverage } theo frame.
 */
export function trackElements(frames, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const A = frames[0], B = frames[frames.length - 1], w = A.w, h = A.h;
  const { lab, regions } = changeRegions(A, B, o.thr, o.minArea);
  const regs = regions.slice(0, o.maxElements * 2);
  // nền sạch cho phần tử có ở cuối: frame đầu, trừ chỗ phần tử đứng lúc đầu (lấy từ frame cuối); ngược lại cho phần tử thoát ra
  const P = { w, h, data: Float32Array.from(A.data) }, P2 = { w, h, data: Float32Array.from(B.data) };
  const sideOf = new Map(regs.map((r) => [r.id, r.side]));
  const inEnd = new Uint8Array(w * h), inStart = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const sd = sideOf.get(lab[i]);
    if (sd === "start") P.data[i] = B.data[i];
    if (sd === "end") P2.data[i] = A.data[i];
    if (sd === "end" || sd === "both") inEnd[i] = 1;
    if (sd === "start" || sd === "both") inStart[i] = 1;
  }
  // chỗ phần tử đứng ở CẢ hai đầu (phóng to/thu nhỏ tại chỗ, dời ít) thì frame kia cũng có phần tử:
  // điểm ảnh khác hẳn nền nội suy từ viền ngoài vùng → thay bằng nền nội suy
  cleanPlate(P, inEnd); cleanPlate(P2, inStart);
  const out = [];
  for (const r of regs.filter((x) => x.side !== "start").slice(0, o.maxElements)) out.push({ kind: "end", rect: r.rect, ...trackOne(frames, P, r.rect, o) });
  const rev = [...frames].reverse();
  for (const r of regs.filter((x) => x.side === "start").slice(0, Math.max(0, o.maxElements - out.length))) {
    const rect = r.rect;
    // vùng lúc đầu là chỗ một phần tử đã bám đứng (phần tử dời chỗ) → không phải phần tử riêng
    // (so khung của phần tử đó ở frame đầu với vùng này: chồng lên > 30% diện tích vùng)
    const covered = out.some((e) => {
      const f0 = e.track[0];
      if (f0.hidden || f0.alpha < 0.5) return false;
      const hw = ((e.rect.x1 - e.rect.x0) / 2) * f0.s, hh = ((e.rect.y1 - e.rect.y0) / 2) * f0.s;
      const ex = e.center[0] + f0.dx, ey = e.center[1] + f0.dy;
      const ox = Math.min(rect.x1, ex + hw) - Math.max(rect.x0, ex - hw), oy = Math.min(rect.y1, ey + hh) - Math.max(rect.y0, ey - hh);
      return ox > 0 && oy > 0 && ox * oy > 0.3 * (rect.x1 - rect.x0 + 1) * (rect.y1 - rect.y0 + 1);
    });
    if (covered) continue;
    const t = trackOne(rev, P2, rect, o);
    out.push({ kind: "start", rect, ...t, track: t.track.reverse() });
  }
  return out;
}

// ---------- đường cong → keyframe sạch ----------
/** Điểm đổi chiều có ý nghĩa giữa a và b (bỏ qua đoạn phẳng; biên độ so với điểm đổi chiều trước và với điểm cuối > minProm). */
function turns(s, a, b, minProm) {
  const out = [];
  let dir = 0, ext = a, lastKey = a;
  for (let k = a + 1; k <= b; k++) {
    const d = s[k] - s[k - 1];
    if (d === 0) continue;
    const sg = Math.sign(d);
    if (dir && sg !== dir && Math.abs(s[ext] - s[lastKey]) > minProm && Math.abs(s[ext] - s[b]) > minProm) { out.push(ext); lastKey = ext; }
    if (sg !== dir) { dir = sg; }
    // điểm cực trị hiện tại: điểm xa nhất theo chiều đang đi
    if (sg === dir && (k === a + 1 || (dir > 0 ? s[k] >= s[ext] : s[k] <= s[ext]) || ext < lastKey + 1)) ext = k;
  }
  return out;
}
function hasInnerTurn(s, a, b, minProm) { return turns(s, a, b, minProm).length > 0; }
const r3 = (n) => Math.round(n * 1000) / 1000;

/**
 * Biến chuỗi giá trị (số hoặc mảng) theo thời gian thành số keyframe ít nhất:
 * key ở lúc bắt đầu chuyển động, ở mỗi điểm đổi chiều (overshoot / nảy), ở hai đầu mỗi khoảng giữ, và lúc kết thúc;
 * mỗi đoạn giữa hai key có một cubic-bezier khớp nhất.
 * tol: biên độ nhỏ hơn mức này coi như đứng yên (đơn vị của giá trị).
 */
export function fitMotion(times, values, { tol = 0.5, smooth = false } = {}) {
  let V = values.map((v) => (Array.isArray(v) ? v : [v]));
  if (smooth && V.length > 4) { // trung vị 3 điểm: bỏ nhiễu đo từng frame, giữ nguyên bước nhảy thật
    V = V.map((v, k) => (k === 0 || k === V.length - 1 ? v : v.map((_, d) => [V[k - 1][d], v[d], V[k + 1][d]].sort((x, y) => x - y)[1])));
  }
  const n = V.length, dim = V[0].length;
  const sub = (a, b) => a.map((x, i) => x - b[i]), dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0), len = (a) => Math.sqrt(dot(a, a));
  // hướng chính: từ đầu tới cuối, hoặc tới điểm xa nhất nếu đi rồi quay lại
  let dir = sub(V[n - 1], V[0]);
  let far = 0, fi = 0;
  for (let k = 0; k < n; k++) { const d = len(sub(V[k], V[0])); if (d > far) { far = d; fi = k; } }
  if (len(dir) < far * 0.3) dir = sub(V[fi], V[0]);
  const L = len(dir);
  const flat = (k) => V[k].length === 1 ? V[k][0] : V[k].map(r3);
  if (L < tol) return { static: true, value: flat(n - 1), keys: [], spans: [] };
  const u = dir.map((x) => x / L);
  const s = V.map((v) => dot(sub(v, V[0]), u));
  const R = Math.max(...s) - Math.min(...s);
  const still = Math.max(tol * 0.5, R * 0.006);
  // bắt đầu / kết thúc chuyển động
  let a = 0; while (a < n - 1 && Math.abs(s[a + 1] - s[0]) <= still) a++;
  let b = n - 1; while (b > 0 && Math.abs(s[b - 1] - s[n - 1]) <= still) b--;
  if (b <= a) b = Math.min(n - 1, a + 1);
  // Ngưỡng cắt mất đuôi chậm (ease-out mạnh) và đầu chậm (ease-in): chọn lại điểm đầu/cuối sao cho
  // đường bezier + đoạn đứng yên phía ngoài khớp dữ liệu nhất.
  const fitErr = (k1, k2) => {
    const pts = [];
    const d = s[k2] - s[k1];
    if (Math.abs(d) < 1e-9) return Infinity;
    for (let k = k1; k <= k2; k++) pts.push([(times[k] - times[k1]) / (times[k2] - times[k1]), (s[k] - s[k1]) / d]);
    const f = pts.length > 2 ? fitBezier(pts) : { rmse: 0 };
    let e = f.rmse * f.rmse * pts.length;
    for (let k = 0; k < k1; k++) e += ((s[k] - s[k1]) / d) ** 2;
    for (let k = k2 + 1; k < n; k++) e += ((s[k] - s[k2]) / d) ** 2;
    return e;
  };
  const refineEnds = !hasInnerTurn(s, a, b, Math.max(tol, R * 0.02));
  if (refineEnds && b - a >= 3) {
    let best = fitErr(a, b), ba = a, bb = b;
    const span = b - a;
    for (let e = b + 1; e <= Math.min(n - 1, b + Math.ceil(span * 0.6)); e++) { const v = fitErr(a, e); if (v < best * 0.98) { best = v; bb = e; } }
    for (let st = a - 1; st >= Math.max(0, a - Math.ceil(span * 0.6)); st--) { const v = fitErr(st, bb); if (v < best * 0.98) { best = v; ba = st; } }
    a = ba; b = bb;
  }
  const keys = new Set([a, b]);
  // điểm đổi chiều có ý nghĩa (biên độ > 2% quãng đường) + khoảng giữ ở giữa
  for (const k of turns(s, a, b, Math.max(tol, R * 0.02))) keys.add(k);
  for (let k = a + 1; k < b - 2; k++) {
    if (Math.abs(s[k + 1] - s[k]) <= still && Math.abs(s[k + 2] - s[k + 1]) <= still && Math.abs(s[k] - s[k - 1]) > still) {
      let e = k + 1; while (e < b && Math.abs(s[e + 1] - s[e]) <= still) e++;
      // chỉ là khoảng giữ nếu trước và sau đó còn chuyển động đáng kể (không phải đuôi chậm của ease)
      const sig = Math.max(tol, R * 0.03);
      // ... và cùng chiều trước/sau (đổi chiều là đỉnh overshoot, đã có key ở điểm đổi chiều)
      const same = Math.sign(s[k] - s[a]) === Math.sign(s[b] - s[e]);
      if (e - k >= 2 && same && Math.abs(s[b] - s[e]) > sig && Math.abs(s[k] - s[a]) > sig) { keys.add(k); keys.add(e); }
      k = e;
    }
  }
  const ks = [...keys].sort((x, y) => x - y);
  const spans = [];
  for (let i = 0; i + 1 < ks.length; i++) {
    const k1 = ks[i], k2 = ks[i + 1], dv = sub(V[k2], V[k1]), l2 = dot(dv, dv);
    if (l2 < 1e-12) { spans.push({ hold: true }); continue; }
    const pts = [];
    for (let k = k1; k <= k2; k++) pts.push([(times[k] - times[k1]) / (times[k2] - times[k1]), dot(sub(V[k], V[k1]), dv) / l2]);
    const f = pts.length > 2 ? fitBezier(pts) : { bezier: [0.33, 0, 0.67, 1], rmse: 0, name: "easeInOutSine" };
    // đường đi cong? (độ lệch vuông góc lớn nhất so với đoạn thẳng)
    let dev = 0;
    if (dim > 1) for (let k = k1; k <= k2; k++) { const w = sub(V[k], V[k1]), t = dot(w, dv) / l2; dev = Math.max(dev, len(sub(w, dv.map((x) => x * t)))); }
    spans.push({ bezier: f.bezier, easing: f.name || null, rmse: r3(f.rmse), ...(dev > Math.sqrt(l2) * 0.06 ? { curvedPath: r3(dev / Math.sqrt(l2)) } : {}) });
  }
  const startV = s[a], endV = s[b];
  const peak = endV >= startV ? Math.max(...s.slice(a, b + 1)) : Math.min(...s.slice(a, b + 1));
  const over = Math.abs(endV - startV) > 1e-9 ? (peak - endV) / (endV - startV) : 0;
  return {
    static: false,
    keys: ks.map((k) => ({ t: r3(times[k]), value: flat(k) })),
    spans,
    overshoot: over > 0.02 ? r3(over) : 0,
    bounces: Math.max(0, ks.length - 2 - (ks.length > 2 && spans.some((x) => x.hold) ? 2 : 0)),
  };
}

/**
 * Phân tích một đoạn chuyển động: camera trước (nếu camera giải thích phần lớn thay đổi), nếu không thì từng phần tử.
 * frames: ảnh xám liên tiếp cách đều dt, bắt đầu ở thời điểm t0. scaleToRef: hệ số đổi px frame → px video gốc.
 */
export function analyzeMotion(frames, { dt, t0 = 0, scaleToRef = 1, maxElements = 6 } = {}) {
  const times = frames.map((_, i) => t0 + i * dt);
  const result = { camera: null, elements: [], notes: [] };
  // camera: so frame đầu và cuối; nếu một biến đổi chung giải thích > 60% thay đổi và đáng kể → camera
  const cam = cameraSeries(frames);
  const last = cam.series[cam.series.length - 1];
  const moved = Math.abs(last.scale - 100) > 1.5 || Math.hypot(last.x, last.y) > 2 || Math.abs(last.rotation) > 0.5;
  let camExplains = 0;
  if (moved && cam.measured > 0.6) {
    const z = (last.scale / 100), ang = (last.rotation * Math.PI) / 180;
    const r = residualAfter(frames[0], frames[frames.length - 1], { a: z * Math.cos(ang), b: z * Math.sin(ang), tx: last.x, ty: last.y });
    camExplains = r.raw > 0 ? 1 - r.residual / r.raw : 0;
  }
  if (camExplains > 0.6) {
    const S = cam.series;
    result.camera = {
      explains: r3(camExplains),
      scale: fitMotion(times, S.map((x) => x.scale), { tol: 0.5, smooth: true }),
      position: fitMotion(times, S.map((x) => [x.x * scaleToRef, x.y * scaleToRef]), { tol: Math.max(1.5, scaleToRef), smooth: true }),
      rotation: fitMotion(times, S.map((x) => x.rotation), { tol: 0.3, smooth: true }),
    };
    result.notes.push("Đoạn này là chuyển động camera (cả khung hình zoom/trượt/xoay cùng nhau): giá trị là biến đổi của nội dung so với frame đầu — áp vào một layer/precomp chứa cả cảnh, hoặc null camera.");
    return result;
  }
  const els = trackElements(frames, { maxElements });
  els.forEach((e, i) => {
    let tr = e.track.map((x) => ({ ...x }));
    // reveal (mask / wipe / vẽ nét) hay fade? reveal: nhiều frame có điểm ảnh hoặc giống hẳn phần tử, hoặc giống hẳn nền
    const revealMode = tr.filter((x) => x.rv).length >= 3;
    for (const x of tr) {
      if (revealMode) { if (!x.rv) x.coverage = x.alpha > 0.9 ? 1 : x.alpha; x.alpha = 1; }
      else x.coverage = 1;
    }
    // lúc phần tử gần như vô hình, vị trí/scale đo được là nhiễu → lấy theo frame gần nhất còn thấy rõ
    const seen = (x) => (revealMode ? x.coverage : x.alpha) >= 0.2;
    for (let k = 0; k < tr.length; k++) if (!seen(tr[k])) {
      let j = k; while (j < tr.length && !seen(tr[j])) j++;
      if (j === tr.length) { j = k; while (j >= 0 && !seen(tr[j])) j--; }
      if (j >= 0 && j < tr.length) { tr[k].dx = tr[j].dx; tr[k].dy = tr[j].dy; tr[k].s = tr[j].s; }
    }
    const vis = tr.filter((x) => !x.hidden);
    const meanErr = vis.reduce((s, x) => s + x.err, 0) / Math.max(1, vis.length);
    const el = {
      id: `e${i + 1}`,
      kind: e.kind === "end" ? "có ở cuối đoạn" : "chỉ có ở đầu đoạn (thoát ra)",
      // rect lúc đứng yên (cuối đoạn với "end", đầu đoạn với "start"), px video gốc
      rect: [e.rect.x0, e.rect.y0, e.rect.x1 - e.rect.x0 + 1, e.rect.y1 - e.rect.y0 + 1].map((v) => Math.round(v * scaleToRef)),
      center: e.center.map((v) => Math.round(v * scaleToRef)),
      position: fitMotion(times, tr.map((x) => [x.dx * scaleToRef, x.dy * scaleToRef]), { tol: Math.max(1.5, scaleToRef * 0.8), smooth: true }),
      scale: fitMotion(times, tr.map((x) => x.s * 100), { tol: 3, smooth: true }),
      // alpha đo được dao động ~±10% do nội suy điểm ảnh: chỉ coi là fade khi đổi > 20%
      opacity: fitMotion(times, tr.map((x) => x.alpha * 100), { tol: 20, smooth: true }),
      reveal: fitMotion(times, tr.map((x) => x.coverage * 100), { tol: 15, smooth: true }),
      matchError: r3(meanErr),
    };
    if (!el.reveal.static) {
      const mid = tr.find((x) => x.coverage > 0.3 && x.coverage < 0.7) || tr[0];
      const ang = (Math.atan2(mid.revealCy || 0, mid.revealCx || 0) * 180) / Math.PI;
      // phần đã hiện nằm về phía nào → reveal đi từ phía đó sang phía kia
      el.revealFrom = Math.abs(mid.revealCx || 0) > Math.abs(mid.revealCy || 0) ? (mid.revealCx < 0 ? "trái" : "phải") : (mid.revealCy < 0 ? "trên" : "dưới");
      el.revealAngle = Math.round(ang);
    }
    el.summary = describeElement(el);
    result.elements.push(el);
  });
  if (!result.elements.length) result.notes.push("Không tách được phần tử nào (thay đổi quá nhỏ, hoặc cả khung hình đổi cùng lúc như chuyển cảnh/màu).");
  if (result.elements.some((e) => e.matchError > 400)) result.notes.push("Có phần tử khớp kém (đổi hình dạng, xoay, nhiều phần tử chồng nhau, hoặc video nén mạnh): coi số đo của nó là gần đúng.");
  return result;
}

function curveText(f, unit) {
  if (f.static) return null;
  const k = f.keys;
  const parts = [`${k.length} key, ${r3(k[k.length - 1].t - k[0].t)}s (${k[0].t}→${k[k.length - 1].t}s)`];
  const fmt = (v) => (Array.isArray(v) ? `[${v.map((x) => Math.round(x)).join(", ")}]` : Math.round(v * 10) / 10) + unit;
  parts.push(`${fmt(k[0].value)} → ${fmt(k[k.length - 1].value)}`);
  const e = f.spans.filter((s) => !s.hold).map((s) => s.easing || `cubic-bezier(${s.bezier.join(",")})`);
  if (e.length) parts.push(e.join(" → "));
  if (f.overshoot) parts.push(`overshoot ${Math.round(f.overshoot * 100)}%`);
  if (f.spans.some((s) => s.curvedPath)) parts.push("đường đi cong");
  return parts.join(", ");
}

export function describeElement(el) {
  const out = [];
  const p = curveText(el.position, "px");
  if (p) out.push(`vị trí (lệch so với lúc đứng yên): ${p}`);
  const s = curveText(el.scale, "%"); if (s) out.push(`scale: ${s}`);
  const o = curveText(el.opacity, "%"); if (o) out.push(`opacity: ${o}`);
  const r = curveText(el.reveal, "%"); if (r) out.push(`reveal từ ${el.revealFrom}: ${r}`);
  return out.join("; ") || "đứng yên";
}

/** Sai khác giữa hai kết quả fitMotion (ref vs bản dựng): lệch thời điểm đầu/cuối, tỉ lệ thời lượng, tỉ lệ biên độ, độ khác đường cong. */
export function compareFits(ref, got) {
  if (ref.static || got.static) return { comparable: false, refStatic: !!ref.static, gotStatic: !!got.static };
  const rk = ref.keys, gk = got.keys;
  const amp = (f) => { const a = f.keys[0].value, b = f.keys[f.keys.length - 1].value; return Array.isArray(a) ? Math.hypot(...a.map((x, i) => x - b[i])) : Math.abs(b - a); };
  const rd = rk[rk.length - 1].t - rk[0].t, gd = gk[gk.length - 1].t - gk[0].t;
  // độ khác đường cong: so tiến trình chuẩn hoá trên toàn đoạn tại 20 điểm (dùng key + bezier)
  const curve = (f, x) => {
    const t0 = f.keys[0].t, t1 = f.keys[f.keys.length - 1].t, t = t0 + x * (t1 - t0);
    const v = (key) => (Array.isArray(key.value) ? key.value : [key.value]);
    const a = v(f.keys[0]), b = v(f.keys[f.keys.length - 1]), dir = a.map((q, i) => b[i] - q), L2 = dir.reduce((s, q) => s + q * q, 0) || 1;
    let i = 0; while (i < f.keys.length - 2 && f.keys[i + 1].t < t) i++;
    const k1 = f.keys[i], k2 = f.keys[i + 1], sp = f.spans[i];
    const lx = (t - k1.t) / Math.max(1e-9, k2.t - k1.t), y = sp.hold ? 0 : bezierY(sp.bezier, Math.max(0, Math.min(1, lx)));
    const p = v(k1).map((q, j) => q + (v(k2)[j] - q) * y);
    return p.reduce((s, q, j) => s + (q - a[j]) * dir[j], 0) / L2;
  };
  let diff = 0;
  for (let k = 0; k <= 20; k++) diff = Math.max(diff, Math.abs(curve(ref, k / 20) - curve(got, k / 20)));
  return {
    comparable: true,
    startOffset: r3(gk[0].t - rk[0].t),
    durationRatio: r3(gd / Math.max(1e-6, rd)),
    amplitudeRatio: r3(amp(got) / Math.max(1e-6, amp(ref))),
    curveDiff: r3(diff),
    keys: [rk.length, gk.length],
  };
}

function bezierY(c, x) {
  const [x1, y1, x2, y2] = c;
  const bx = (s) => 3 * x1 * s * (1 - s) ** 2 + 3 * x2 * s * s * (1 - s) + s ** 3;
  let lo = 0, hi = 1, s = x;
  for (let i = 0; i < 40; i++) { s = (lo + hi) / 2; if (bx(s) < x) lo = s; else hi = s; }
  return 3 * y1 * s * (1 - s) ** 2 + 3 * y2 * s * s * (1 - s) + s ** 3;
}
