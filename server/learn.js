// Phân tích animation đã lưu (recipe) thành lời: thời lượng, quãng đường, đường cong easing (cubic-bezier + tên gần nhất),
// độ lệch thời gian giữa các layer. Không gọi AE — dùng cho ae_learn_animation.
import { EASINGS } from "./easing.js";

const PROP_NAMES = {
  "ADBE Position": "Position", "ADBE Position_0": "X Position", "ADBE Position_1": "Y Position", "ADBE Scale": "Scale",
  "ADBE Rotate Z": "Rotation", "ADBE Opacity": "Opacity", "ADBE Anchor Point": "Anchor Point",
};
const r2 = (n) => Math.round(n * 100) / 100;
const r3 = (n) => Math.round(n * 1000) / 1000;

function magnitude(v1, v2, spatial) {
  if (typeof v1 === "number") return { delta: v2 - v1, dim: 0 };
  if (spatial) return { delta: Math.hypot(...v1.map((x, i) => (v2[i] ?? 0) - x)), dim: 0 };
  // nhiều chiều (Scale…): lấy chiều thay đổi nhiều nhất
  let best = 0;
  for (let i = 1; i < v1.length; i++) if (Math.abs(v2[i] - v1[i]) > Math.abs(v2[best] - v1[best])) best = i;
  return { delta: v2[best] - v1[best], dim: best };
}

/** KeyframeEase của 2 key liền kề → cubic-bezier (nghịch đảo của __curveSegment trong runtime.jsx). */
export function segmentCurve(k1, k2, spatial) {
  if (k1.ot === "hold") return { type: "hold" };
  const dt = k2.t - k1.t;
  if (dt <= 0) return null;
  const { delta, dim } = magnitude(k1.v, k2.v, spatial);
  if (Math.abs(delta) < 1e-9) return { type: "static", dt };
  if (k1.ot === "linear" && k2.it === "linear") return { type: "curve", bezier: [0, 0, 1, 1], name: "linear", dt, delta };
  const avg = delta / dt;
  const oe = k1.oe[Math.min(dim, k1.oe.length - 1)], ie = k2.ie[Math.min(dim, k2.ie.length - 1)];
  const x1 = k1.ot === "linear" ? 0 : oe[1] / 100;
  const y1 = k1.ot === "linear" ? 0 : (oe[0] / avg) * x1;
  const x2 = k2.it === "linear" ? 1 : 1 - ie[1] / 100;
  const y2 = k2.it === "linear" ? 1 : 1 - (ie[0] / avg) * (1 - x2);
  const bezier = [x1, y1, x2, y2].map(r2);
  // Easy Ease của AE (F9): influence 33.33%, speed 0 ở cả hai đầu
  const f9 = Math.abs(x1 - 1 / 3) < 0.02 && Math.abs(y1) < 0.02 && Math.abs(x2 - 2 / 3) < 0.02 && Math.abs(y2 - 1) < 0.02;
  return { type: "curve", bezier, name: f9 ? "Easy Ease (F9)" : nearestEasing(bezier), dt, delta };
}

export function nearestEasing(b) {
  let best = null, bd = Infinity;
  for (const [name, e] of Object.entries(EASINGS)) {
    const d = Math.hypot(e[0] - b[0], e[1] - b[1], e[2] - b[2], e[3] - b[3]);
    if (d < bd) { bd = d; best = name; }
  }
  return bd < 0.35 ? best : null;
}

function describeProp(p) {
  const last = p.path[p.path.length - 1];
  const name = PROP_NAMES[last] || p.name || last;
  const spatial = /Position|Anchor Point/.test(last) && Array.isArray(p.keys[0]?.v);
  const segs = [];
  for (let i = 0; i + 1 < p.keys.length; i++) {
    const c = segmentCurve(p.keys[i], p.keys[i + 1], spatial);
    if (c && c.type !== "static") segs.push({ ...c, from: p.keys[i].v, to: p.keys[i + 1].v, t: p.keys[i].t });
  }
  const parts = segs.map((c) => {
    if (c.type === "hold") return "giữ (hold)";
    const change = typeof c.from === "number" ? `${r2(c.from)} → ${r2(c.to)}` : spatial ? `di chuyển ${Math.round(Math.abs(c.delta))}px` : `${c.from.map(r2).join(",")} → ${c.to.map(r2).join(",")}`;
    const ease = c.name === "linear" ? "linear" : `cubic-bezier(${c.bezier.join(", ")})${c.name ? ` ≈ ${c.name}` : ""}`;
    return `${change} trong ${r3(c.dt)}s, ${ease}`;
  });
  if (p.expression) parts.push(`expression: ${p.expression.split("\n")[0].slice(0, 80)}`);
  return { name, start: p.keys[0]?.t ?? 0, text: `${name}: ${parts.join("; ")}`, segs };
}

/**
 * @param {{ name: string, source?: any, layers: { name: string, offset: number, props: any[], effects?: any[] }[] }} recipe
 */
export function analyzeRecipe(recipe) {
  const layers = recipe.layers.map((l) => {
    const props = l.props.filter((p) => p.keys.length > 1 || p.expression).map(describeProp);
    const start = props.length ? Math.min(...props.map((p) => p.start)) : l.offset;
    const end = Math.max(0, ...props.flatMap((p) => p.segs.map((s) => s.t + s.dt)));
    return { name: l.name, start, end, props };
  });
  // độ lệch giữa các layer theo thứ tự bắt đầu
  const starts = layers.map((l) => l.start).sort((a, b) => a - b);
  const gaps = starts.slice(1).map((s, i) => s - starts[i]).filter((g) => g > 1e-3);
  const stagger = gaps.length ? r3(gaps.reduce((a, b) => a + b, 0) / gaps.length) : 0;
  const fps = recipe.source?.fps || 30;
  const base = starts.length ? starts[0] : 0; // mốc 0 = keyframe đầu tiên
  const lines = [];
  for (const l of layers) {
    if (!l.props.length) continue;
    lines.push(`${l.name}${layers.length > 1 ? ` (bắt đầu ${r3(l.start - base)}s)` : ""}: ${l.props.map((p) => p.text).join(" | ")}`);
  }
  if (stagger) lines.push(`Lệch giữa các layer: ${stagger}s (~${Math.round(stagger * fps)} frame ở ${fps}fps).`);
  const easings = [...new Set(layers.flatMap((l) => l.props.flatMap((p) => p.segs.map((s) => s.name)).filter(Boolean)))];
  const total = r3(Math.max(0, ...layers.map((l) => l.end)) - Math.min(...layers.map((l) => l.start)));
  return { lines, stagger, easings, total, layers: layers.map((l) => ({ name: l.name, start: r3(l.start - base), props: l.props.map((p) => p.text) })) };
}
