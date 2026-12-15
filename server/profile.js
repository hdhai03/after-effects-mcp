// Hồ sơ style: tổng hợp từ mọi bài học video ref (references/*.json) và các lần người dùng sửa animation của Claude,
// thay vì ghi nối thêm từng dòng. Ghi vào ghi chú motion theo từng mục (section) — mục "Quy tắc của tôi" không bao giờ bị sửa.
import fs from "fs";
import path from "path";
import { readNotes, writeNotes, referencesDir, dataDir } from "./userdata.js";
import { nearestEasing } from "./learn.js";

// Nhận xét design / bố cục / style của mỗi video ref (danh sách cụm từ ngắn), gộp vào hồ sơ theo tần suất.
export const DESIGN_FIELDS = {
  style: "Style hình ảnh",
  layout: "Bố cục",
  typography: "Chữ",
  color: "Màu & ánh sáng",
  background: "Nền",
  camera: "Camera",
  ui: "Cách thể hiện UI",
  rhythm: "Nhịp & cấu trúc",
};

export const CATEGORIES = {
  intro_title: "Tiêu đề mở đầu",
  title: "Tiêu đề / chữ lớn",
  kinetic_type: "Chữ động (kinetic type)",
  lower_third: "Lower third / chú thích",
  transition: "Chuyển cảnh",
  logo: "Logo",
  ui: "UI / giao diện",
  shape_graphic: "Hình khối / đồ hoạ",
  image_video: "Ảnh / video",
  camera: "Camera",
  outro: "Kết thúc",
  other: "Khác",
};

export const SECTION = {
  rules: "Quy tắc của tôi",
  profile: "Hồ sơ style (tự động — tạo lại sau mỗi lần học, đừng sửa tay)",
  edits: "Bạn hay chỉnh (học từ các lần sửa)",
  learned: "Đã học từ animation của tôi",
};

// ---------- Mục trong ghi chú motion ----------
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const headRe = (title) => new RegExp(`^## ${esc(title)}\\s*$`, "m");

export function getSection(text, title) {
  const m = headRe(title).exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  const next = rest.search(/^## /m);
  return (next < 0 ? rest : rest.slice(0, next)).trim();
}

/** Thay nội dung một mục (tạo mới ở cuối nếu chưa có). */
export function setSection(text, title, body) {
  const m = headRe(title).exec(text);
  const block = `## ${title}\n\n${body.trim()}\n`;
  if (!m) return text.replace(/\s*$/, "\n\n") + block;
  const startBody = m.index;
  const rest = text.slice(m.index + m[0].length);
  const next = rest.search(/^## /m);
  const end = next < 0 ? text.length : m.index + m[0].length + next;
  return text.slice(0, startBody) + block + (next < 0 ? "" : "\n" + text.slice(end));
}

/** Thêm một dòng vào cuối một mục. */
export function appendToSection(text, title, line) {
  const cur = getSection(text, title);
  return setSection(text, title, (cur ? cur + "\n" : "") + line.trim());
}

/** Tên mục quy tắc: file cũ dùng "## Quy tắc". */
export function rulesTitle(text) {
  return headRe(SECTION.rules).test(text) ? SECTION.rules : /^## Quy tắc\s*$/m.test(text) ? "Quy tắc" : SECTION.rules;
}

// ---------- Bài học video ref ----------
export function readStudies() {
  const dir = referencesDir();
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith(".json")) continue;
    try { out.push({ file: path.join(dir, f), ...JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) }); } catch {}
  }
  return out.sort((a, b) => String(a.studiedAt).localeCompare(String(b.studiedAt)));
}

/** Video đã học: đường dẫn → { title, mtimeMs, size } (để bỏ qua khi học tiếp, học lại nếu file đổi). */
export function studiedIndex() {
  const idx = new Map();
  for (const s of readStudies()) if (s.video) idx.set(s.video, { title: s.title, mtimeMs: s.videoMtimeMs, size: s.videoSize });
  return idx;
}

const pct = (n, d) => `${Math.round((n / d) * 100)}%`;
const r2 = (n) => Math.round(n * 100) / 100;
function quantile(xs, q) {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
function easingName(e) {
  if (!e) return null;
  if (Array.isArray(e)) return nearestEasing(e) || `cubic-bezier(${e.join(",")})`;
  return String(e).replace(/\s*\(gần đúng\)$/, "");
}
function topCounts(items, k = 3) {
  const m = new Map();
  for (const x of items) if (x) m.set(x, (m.get(x) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k);
}

/** Tổng hợp hồ sơ từ các bài học. */
export function buildProfile(studies) {
  const cats = new Map();
  for (const s of studies) {
    for (const seg of s.segments || []) {
      const c = CATEGORIES[seg.category] ? seg.category : "other";
      if (!cats.has(c)) cats.set(c, { videos: new Set(), segs: [] });
      cats.get(c).videos.add(s.video || s.title);
      cats.get(c).segs.push(seg);
    }
  }
  const categories = [...cats.entries()]
    .map(([key, v]) => {
      const d = v.segs.map((x) => x.duration).filter((x) => typeof x === "number" && x > 0);
      const st = v.segs.map((x) => x.stagger).filter((x) => typeof x === "number" && x > 0);
      const dist = v.segs.map((x) => x.distance).filter((x) => typeof x === "number" && x > 0);
      const eas = v.segs.map((x) => easingName(x.easing)).filter(Boolean);
      return {
        key, label: CATEGORIES[key], videos: v.videos.size, segments: v.segs.length,
        duration: d.length ? { median: r2(quantile(d, 0.5)), low: r2(quantile(d, 0.25)), high: r2(quantile(d, 0.75)) } : null,
        easing: topCounts(eas, 3).map(([name, n]) => ({ name, share: pct(n, eas.length) })),
        stagger: st.length ? r2(quantile(st, 0.5)) : null,
        distance: dist.length ? Math.round(quantile(dist, 0.5)) : null,
        overshoot: v.segs.filter((x) => x.overshoot).length,
        properties: topCounts(v.segs.map((x) => x.property), 3).map(([p]) => p),
      };
    })
    .sort((a, b) => b.segments - a.segments);
  const all = (k) => studies.flatMap((s) => s[k] || []);
  return {
    videos: studies.length,
    categories,
    transitions: topCounts(all("transitions"), 4).map(([n, c]) => `${n} (${c}/${studies.length})`),
    fonts: topCounts(all("fonts"), 3).map(([n, c]) => `${n} (${c})`),
    palette: topCounts(all("palette").map((x) => String(x).toUpperCase()), 6).map(([n]) => n),
    design: Object.fromEntries(Object.keys(DESIGN_FIELDS).map((k) => [k, topCounts(studies.flatMap((s) => (s.design && s.design[k]) || []).map((x) => String(x).trim()).filter(Boolean), 5).map(([n, c]) => `${n}${c > 1 ? ` (${c})` : ""}`)])),
    pace: (() => { const p = studies.map((s) => s.cutsPer10s).filter((x) => typeof x === "number"); return p.length ? r2(quantile(p, 0.5)) : null; })(),
  };
}

export function renderProfile(p, date = new Date().toISOString().slice(0, 10)) {
  if (!p.videos) return "_Chưa học video ref nào._";
  const lines = [`_Tổng hợp từ ${p.videos} video ref, cập nhật ${date}. Số trong ngoặc = thấy ở bao nhiêu video; ít dữ liệu thì chỉ là gợi ý._`, ""];
  for (const c of p.categories) {
    const parts = [];
    if (c.duration) parts.push(`thời lượng ~${c.duration.median}s${c.duration.low !== c.duration.high ? ` (${c.duration.low}–${c.duration.high})` : ""}`);
    if (c.easing.length) parts.push(`easing ${c.easing.map((e) => `${e.name} ${e.share}`).join(", ")}`);
    if (c.stagger) parts.push(`lệch ${c.stagger}s`);
    if (c.distance) parts.push(`di chuyển ~${c.distance}px`);
    if (c.overshoot) parts.push(`overshoot ${c.overshoot}/${c.segments}`);
    if (c.properties.length) parts.push(`thường animate ${c.properties.join(", ")}`);
    lines.push(`- **${c.label}** (${c.videos} video${c.videos < 2 ? ", ít dữ liệu" : ""}): ${parts.join("; ") || "chưa có số đo"}.`);
  }
  if (p.transitions.length) lines.push(`- **Chuyển cảnh hay dùng:** ${p.transitions.join(", ")}.`);
  if (p.pace) lines.push(`- **Nhịp cắt:** ~${p.pace} lần cắt / 10s.`);
  if (p.fonts.length) lines.push(`- **Font:** ${p.fonts.join(", ")}.`);
  if (p.palette.length) lines.push(`- **Màu hay gặp:** ${p.palette.join(", ")}.`);
  const design = Object.entries(DESIGN_FIELDS).filter(([k]) => p.design && p.design[k] && p.design[k].length);
  if (design.length) {
    lines.push("", "Design & bố cục:");
    for (const [k, label] of design) lines.push(`- **${label}:** ${p.design[k].join("; ")}.`);
  }
  return lines.join("\n");
}

/** Tạo lại mục hồ sơ trong ghi chú motion; trả về hồ sơ. */
export function rebuildProfile() {
  const profile = buildProfile(readStudies());
  writeNotes(setSection(readNotes(), SECTION.profile, renderProfile(profile)));
  return profile;
}

// ---------- Học từ các lần người dùng sửa animation của Claude ----------
export const editsLogPath = () => path.join(dataDir(), "edits-log.json");
export function readEditsLog() {
  try { return JSON.parse(fs.readFileSync(editsLogPath(), "utf8")); } catch { return []; }
}

export function renderEdits(log) {
  if (!log.length) return "_Chưa có._";
  const groups = new Map();
  for (const e of log) {
    const key = `${e.kind}|${e.property}|${e.kind === "easing" ? e.to : ""}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const lines = [];
  for (const items of [...groups.values()].sort((a, b) => b.length - a.length)) {
    const e = items[0];
    const n = items.length > 1 ? ` (${items.length} lần)` : "";
    const med = (k) => r2(quantile(items.map((x) => x[k]), 0.5));
    if (e.kind === "timing") lines.push(`- ${e.property}: bạn ${med("factor") > 1 ? "kéo dài" : "rút ngắn"} thời lượng Claude làm ×${med("factor")}${n} → khi làm ${e.property}, nhân thời lượng định dùng với ${med("factor")}.`);
    else if (e.kind === "easing") lines.push(`- ${e.property}: bạn đổi easing sang ${e.to}${n} → ưu tiên ${e.to}.`);
    else if (e.kind === "distance") lines.push(`- ${e.property}: bạn ${med("factor") > 1 ? "tăng" : "giảm"} biên độ ×${med("factor")}${n}.`);
  }
  return lines.join("\n");
}
