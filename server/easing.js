// Bảng easing theo chuẩn CSS cubic-bezier (giá trị từ easings.net), dùng chung cho keyframe và text animator.
export const EASINGS = {
  linear: [0, 0, 1, 1],
  ease: [0.25, 0.1, 0.25, 1],
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
  easeInSine: [0.12, 0, 0.39, 0],
  easeOutSine: [0.61, 1, 0.88, 1],
  easeInOutSine: [0.37, 0, 0.63, 1],
  easeInQuad: [0.11, 0, 0.5, 0],
  easeOutQuad: [0.5, 1, 0.89, 1],
  easeInOutQuad: [0.45, 0, 0.55, 1],
  easeInCubic: [0.32, 0, 0.67, 0],
  easeOutCubic: [0.33, 1, 0.68, 1],
  easeInOutCubic: [0.65, 0, 0.35, 1],
  easeInQuart: [0.5, 0, 0.75, 0],
  easeOutQuart: [0.25, 1, 0.5, 1],
  easeInOutQuart: [0.76, 0, 0.24, 1],
  easeInQuint: [0.64, 0, 0.78, 0],
  easeOutQuint: [0.22, 1, 0.36, 1],
  easeInOutQuint: [0.83, 0, 0.17, 1],
  easeInExpo: [0.7, 0, 0.84, 0],
  easeOutExpo: [0.16, 1, 0.3, 1],
  easeInOutExpo: [0.87, 0, 0.13, 1],
  easeInCirc: [0.55, 0, 1, 0.45],
  easeOutCirc: [0, 0.55, 0.45, 1],
  easeInOutCirc: [0.85, 0, 0.15, 1],
  easeInBack: [0.36, 0, 0.66, -0.56],
  easeOutBack: [0.34, 1.56, 0.64, 1],
  easeInOutBack: [0.68, -0.6, 0.32, 1.6],
};

export const EASING_NAMES = Object.keys(EASINGS);

/** Tên easing hoặc mảng [x1, y1, x2, y2] → mảng 4 số. */
export function resolveCurve(c) {
  if (Array.isArray(c)) {
    if (c.length !== 4 || c.some((n) => typeof n !== "number" || !isFinite(n))) throw new Error("curve phải là [x1, y1, x2, y2].");
    if (c[0] < 0 || c[0] > 1 || c[2] < 0 || c[2] > 1) throw new Error("x1 và x2 của cubic-bezier phải trong khoảng 0–1.");
    return c;
  }
  const v = EASINGS[c];
  if (!v) throw new Error(`Không có easing "${c}". Có: ${EASING_NAMES.join(", ")}.`);
  return v;
}

/**
 * Hàm easing ES3 (chạy được trong expression của AE, cả engine Legacy ExtendScript) cho cubic-bezier:
 * giải x(s) = t bằng Newton + chia đôi, trả về y(s).
 */
export function bezierExpressionFn(name, [x1, y1, x2, y2]) {
  return `function ${name}(t) {
  if (t <= 0) return 0; if (t >= 1) return 1;
  var cx = 3 * ${x1}, bx = 3 * (${x2} - ${x1}) - cx, ax = 1 - cx - bx;
  var cy = 3 * ${y1}, by = 3 * (${y2} - ${y1}) - cy, ay = 1 - cy - by;
  var s = t, i, x, d;
  for (i = 0; i < 8; i++) {
    x = ((ax * s + bx) * s + cx) * s - t;
    d = (3 * ax * s + 2 * bx) * s + cx;
    if (Math.abs(x) < 1e-6) break;
    if (Math.abs(d) < 1e-6) break;
    s -= x / d;
  }
  if (s < 0 || s > 1 || Math.abs(((ax * s + bx) * s + cx) * s - t) > 1e-4) {
    var lo = 0, hi = 1;
    for (i = 0; i < 30; i++) { s = (lo + hi) / 2; x = ((ax * s + bx) * s + cx) * s; if (x < t) lo = s; else hi = s; }
  }
  return ((ay * s + by) * s + cy) * s;
}`;
}
