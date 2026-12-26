// ae_review (v1.16): xem cả video MỘT lần rồi nhớ. Lưu nhận xét từng cảnh + các ý tưởng đã gợi ý (kèm ý bị từ chối) vào
// reviews/*.json cùng "vân tay" của mọi layer (kể cả trong precomp). Lần sau: không đổi → không cần xem lại ảnh; có đổi → chỉ xem đoạn đổi.
import { z } from "zod";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { dataDir } from "./userdata.js";
import { sheetJsx } from "./sheet.js";
import { waitForFile } from "./tools-pro.js";

const L = (v) => JSON.stringify(v);
const r2 = (n) => Math.round(n * 100) / 100;
const reviewsDir = () => path.join(dataDir(), "reviews");

// Vân tay mọi layer nhìn thấy được, thời gian quy về comp đang xem. Chỉ đọc property đã bị sửa so với mặc định (isModified) nên nhanh.
const FINGERPRINT_JSX = (comp) => `
  var root = findComp(${L(comp)}), entries = [], orders = {}, cache = {}, truncated = false;
  function hash(s) { var x = 5381; for (var i = 0; i < s.length; i++) x = ((x * 33) ^ s.charCodeAt(i)) & 0x7fffffff; return x; }
  function lid(l) { try { if (l.id) return l.id; } catch (e) {} return l.index; }
  function g(o, k) { try { var v = o[k]; return v === undefined ? "" : String(v); } catch (e) { return ""; } }
  function propSig(p) {
    var s = p.matchName + ":";
    if (__hasExpr(p)) s += p.expression;
    if (p.numKeys) {
      var step = Math.max(1, Math.floor(p.numKeys / 200));
      s += p.numKeys;
      for (var k = 1; k <= p.numKeys; k += step) {
        s += "|" + p.keyTime(k) + "=" + __aeJson(__keyValue(p, k)) + p.keyInInterpolationType(k) + p.keyOutInterpolationType(k);
        try { var a = p.keyInTemporalEase(k)[0], b = p.keyOutTemporalEase(k)[0]; s += a.speed + "," + a.influence + "," + b.speed + "," + b.influence; } catch (e) {}
      }
    } else {
      s += __aeJson(propValue(p));
      if (p.matchName === "ADBE Text Document") { var d = p.value; s += g(d, "font") + g(d, "fontSize") + g(d, "fillColor") + g(d, "tracking") + g(d, "leading") + g(d, "justification"); }
    }
    return s;
  }
  function groupSig(grp, depth) {
    var s = "";
    for (var i = 1; i <= grp.numProperties; i++) {
      try {
        var p = grp.property(i);
        if (!p || p.matchName === "ADBE Marker") continue;
        // chưa sửa gì: bỏ qua, nhưng effect/mask/shape mới thêm với giá trị mặc định vẫn phải tính
        if (p.isModified === false) { if (grp.propertyType === PropertyType.INDEXED_GROUP) s += p.matchName + g(p, "enabled"); continue; }
        s += p.propertyType === PropertyType.PROPERTY ? propSig(p) : p.matchName + g(p, "enabled") + "{" + (depth > 0 ? groupSig(p, depth - 1) : "") + "}";
      } catch (e) {}
    }
    return s;
  }
  function layerSig(c, l) {
    var key = c.id + "/" + lid(l);
    if (cache[key] !== undefined) return cache[key];
    var s = [l.name, l.inPoint, l.outPoint, l.startTime, g(l, "stretch"), l.enabled, g(l, "audioEnabled"), g(l, "blendingMode"), g(l, "trackMatteType"), g(l, "threeDLayer"), g(l, "adjustmentLayer"), l.parent ? l.parent.name : "", l.source ? l.source.name + g(l.source, "id") : ""].join("~");
    return (cache[key] = hash(l.enabled || g(l, "audioEnabled") === "true" ? s + groupSig(l, 10) : s));
  }
  // off + t * k: thời gian trong comp con → thời gian trong comp gốc; [lo, hi]: phần nhìn thấy
  function walk(c, prefix, label, off, k, lo, hi, depth) {
    var ids = [];
    for (var i = 1; i <= c.numLayers; i++) {
      if (entries.length >= 3000) { truncated = true; return; }
      var l = c.layer(i), id = prefix + lid(l), a = Math.max(lo, off + l.inPoint * k), b = Math.min(hi, off + l.outPoint * k);
      ids.push(lid(l));
      if (b < a) continue;
      entries.push({ id: id, n: label + l.name, a: Math.round(a * 1000) / 1000, b: Math.round(b * 1000) / 1000, h: layerSig(c, l) });
      if (l.enabled && l.source && l.source instanceof CompItem && depth > 0) {
        var st = (l.stretch || 100) / 100, remap = g(l, "timeRemapEnabled") === "true";
        // time remap: không quy đổi được đơn giản → coi thay đổi bên trong ảnh hưởng cả layer
        if (remap) walk(l.source, id + "/", label + l.name + " › ", a, 0, a, b, depth - 1);
        else walk(l.source, id + "/", label + l.name + " › ", off + l.startTime * k, k * st, a, b, depth - 1);
      }
    }
    orders[prefix || "root"] = { ids: ids, n: label || root.name, a: lo, b: hi };
  }
  walk(root, "", "", 0, 1, 0, root.duration, 5);
  return { project: app.project.file ? app.project.file.fsName : null, comp: root.name, compId: root.id, duration: root.duration, fps: root.frameRate, size: [root.width, root.height], entries: entries, orders: orders, truncated: truncated };
`;

/** So hai vân tay → danh sách thay đổi { layer, change, from, to } theo thời gian comp gốc. */
export function diffFingerprints(old, now) {
  const A = new Map(old.entries.map((e) => [e.id, e])), B = new Map(now.entries.map((e) => [e.id, e])), out = [];
  const inSet = (id, set) => [...set].some((p) => id.startsWith(p + "/"));
  const added = new Set(), removed = new Set();
  for (const [id, e] of B) {
    const o = A.get(id);
    if (!o) { if (!inSet(id, added)) out.push({ layer: e.n, change: "mới thêm", from: e.a, to: e.b }); added.add(id); }
    else if (o.h !== e.h) out.push({ layer: e.n, change: "đã sửa", from: Math.min(o.a, e.a), to: Math.max(o.b, e.b) });
  }
  for (const [id, o] of A) if (!B.has(id)) { if (!inSet(id, removed)) out.push({ layer: o.n, change: "đã xoá", from: o.a, to: o.b }); removed.add(id); }
  for (const [k, o] of Object.entries(now.orders || {})) {
    const prev = old.orders && old.orders[k];
    if (!prev) continue;
    const common = new Set(prev.ids.filter((x) => o.ids.includes(x)));
    if (prev.ids.filter((x) => common.has(x)).join() !== o.ids.filter((x) => common.has(x)).join()) out.push({ layer: o.n, change: "đổi thứ tự layer", from: o.a, to: o.b });
  }
  if (old.duration !== now.duration) out.push({ layer: now.comp, change: `thời lượng ${r2(old.duration)}s → ${r2(now.duration)}s`, from: Math.min(old.duration, now.duration), to: now.duration });
  return out;
}

/** Gộp các khoảng chồng/sát nhau rồi chia tối đa `max` frame theo độ dài (mỗi khoảng ít nhất 1–2 frame). */
export function pickTimes(ranges, duration, max) {
  const rs = ranges.map((r) => [Math.max(0, r.from), Math.min(duration, r.to)]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const [a, b] of rs) { const l = merged[merged.length - 1]; if (l && a <= l[1] + 0.5) l[1] = Math.max(l[1], b); else merged.push([a, b]); }
  const total = merged.reduce((s, [a, b]) => s + b - a, 0), times = [];
  for (const [a, b] of merged) {
    const n = Math.max(merged.length * 2 <= max ? 2 : 1, Math.round(((b - a) / total) * max));
    for (let i = 0; i < n; i++) times.push(r2(a + ((i + 0.5) * (b - a)) / n));
  }
  if (times.length <= max) return times;
  return Array.from({ length: max }, (_, i) => times[Math.floor((i * times.length) / max)]);
}

const STATUS = ["proposed", "accepted", "rejected", "done"];

export function addReviewTools(def, { runJsx, workDir, dryRun, compArg }) {
  let counter = 0;
  const fileOf = (fp) => path.join(reviewsDir(), crypto.createHash("sha1").update(`${fp.project || "chua-luu:" + fp.comp}#${fp.compId}`).digest("hex").slice(0, 16) + ".json");
  const load = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return { scenes: [], ideas: [] }; } };
  const store = (f, d) => { fs.mkdirSync(reviewsDir(), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d)); };
  const IDEAS_RULE = "Khi gợi ý tiếp: chỉ dựa vào scenes đã lưu, KHÔNG xem lại video. Ý mới phải khác hẳn hướng của mọi ý trong ideas (nhất là rejected: đọc reason). Lưu ý mới + trạng thái bằng action ideas.";

  async function sheet(comp, times) {
    const file = path.join(workDir, `review-${Date.now()}-${counter++}.png`);
    const r = await runJsx(`
  var item = findComp(${L(comp)}), fps = item.frameRate, times = ${L(times)};${sheetJsx({ file })}
  return { cleanup: sh.id };`, { undoName: "Claude: xem video", timeoutMs: 600000 });
    if (!r || r.dryRun) return null;
    try {
      if (!(await waitForFile(file, 900))) throw new Error("AE không xuất được ảnh xem video.");
      return { type: "image", mimeType: "image/png", data: fs.readFileSync(file).toString("base64") };
    } finally {
      try { fs.unlinkSync(file); } catch {}
      await runJsx(`for (var i = app.project.numItems; i >= 1; i--) if (app.project.item(i).id === ${r.cleanup}) { app.project.item(i).remove(); break; } return true;`, { undoName: null });
    }
  }

  def(
    "ae_review",
    "Xem CẢ video (một comp, gồm mọi precomp) để góp ý, và NHỚ lại để không phải xem lại từ đầu. open: gọi đầu tiên mỗi khi người dùng muốn nhận xét / gợi ý ý tưởng / ý khác cho video. Lần đầu trả một ảnh contact sheet cả video; các lần sau trả nhận xét đã lưu + các ý đã gợi ý, và CHỈ kèm ảnh của đoạn đã thay đổi từ lần trước (không đổi gì thì không có ảnh). save: sau khi xem, lưu summary + scenes thật đầy đủ (bố cục, chữ, màu, chuyển động, nhịp, chuyển cảnh, điểm yếu, chỗ trống) để những lần gợi ý sau dùng lại. ideas: lưu ý vừa gợi ý, hoặc đổi trạng thái theo id (rejected kèm reason, accepted, done). look: cần xem kỹ lại một đoạn (from/to).",
    {
      action: z.enum(["open", "save", "ideas", "look"]).default("open"),
      comp: compArg,
      fresh: z.boolean().default(false).describe("open: bỏ nhận xét cũ, xem lại cả video (chỉ khi người dùng yêu cầu)"),
      from: z.number().min(0).optional(),
      to: z.number().min(0).optional(),
      count: z.number().int().min(2).max(24).optional().describe("số frame trên ảnh"),
      summary: z.string().optional().describe("save: nhận xét chung cả video"),
      scenes: z.array(z.object({ from: z.number(), to: z.number(), notes: z.string() })).optional().describe("save: thay các cảnh cũ trùng thời gian"),
      ideas: z.array(z.object({ id: z.string().optional(), text: z.string().optional(), status: z.enum(STATUS).optional(), reason: z.string().optional() })).optional().describe("không có id = ý mới; có id = cập nhật"),
    },
    async (a) => {
      const say = (v) => ({ type: "text", text: JSON.stringify(v) });
      const withSheet = async (head, times) => { const img = await sheet(a.comp, times); return { content: [say({ ...head, sheetTimes: times }), ...(img ? [img] : [])] }; };
      const fp = await runJsx(a.action === "open" ? FINGERPRINT_JSX(a.comp) : `var c = findComp(${L(a.comp)}); return { project: app.project.file ? app.project.file.fsName : null, comp: c.name, compId: c.id, duration: c.duration };`, { undoName: null });
      if (dryRun || !fp || fp.dryRun) { await sheet(a.comp, [0.5, 1.5]); return { content: [say(fp)] }; }
      const f = fileOf(fp);
      const d = a.action === "open" && a.fresh ? { ...load(f), summary: undefined, scenes: [], seen: null } : load(f);

      if (a.action === "look") {
        const from = a.from ?? 0, to = Math.min(a.to ?? fp.duration, fp.duration);
        if (to <= from) throw new Error("to phải lớn hơn from.");
        return withSheet({ comp: fp.comp }, pickTimes([{ from, to }], fp.duration, a.count ?? 8));
      }

      if (a.action === "open") {
        const head = { comp: fp.comp, duration: r2(fp.duration), fps: fp.fps, size: fp.size };
        d.pending = { entries: fp.entries, orders: fp.orders, duration: fp.duration }; // trạng thái lúc xem; save mới chốt
        store(f, d);
        const known = { summary: d.summary, scenes: d.scenes, ideas: d.ideas };
        if (!d.seen) {
          return withSheet({ ...head, status: "lần đầu xem", ideas: d.ideas, truncated: fp.truncated || undefined, next: "Nhận xét kỹ từng cảnh rồi gọi save (summary + scenes) TRƯỚC khi gợi ý; sau đó gợi ý và lưu bằng action ideas." },
            pickTimes([{ from: 0, to: fp.duration }], fp.duration, a.count ?? Math.max(8, Math.min(24, Math.ceil(fp.duration / 1.5)))));
        }
        const changes = diffFingerprints(d.seen, fp);
        if (!changes.length) return { content: [say({ ...head, status: "không có gì thay đổi từ lần xem trước", ...known, next: IDEAS_RULE })] };
        return withSheet(
          { ...head, status: "có thay đổi; ảnh chỉ gồm các đoạn đã đổi", changes: changes.slice(0, 40).map((c) => `${c.layer}: ${c.change} (${r2(c.from)}–${r2(c.to)}s)`), moreChanges: Math.max(0, changes.length - 40) || undefined, ...known, next: "Gọi save với các scenes nằm trong đoạn đã đổi (cảnh khác giữ nguyên). " + IDEAS_RULE },
          pickTimes(changes, fp.duration, a.count ?? 12)
        );
      }

      if (a.action === "save") {
        if (!a.summary && !(a.scenes && a.scenes.length)) throw new Error("save cần summary hoặc scenes.");
        if (a.summary) d.summary = a.summary;
        if (a.scenes) {
          // cảnh mới thay cảnh cũ khi phủ hơn nửa cảnh cũ
          const hit = (o) => a.scenes.some((n) => Math.min(o.to, n.to) - Math.max(o.from, n.from) > (o.to - o.from) / 2);
          d.scenes = [...d.scenes.filter((o) => !hit(o)), ...a.scenes].sort((x, y) => x.from - y.from);
        }
        if (d.pending) { d.seen = d.pending; delete d.pending; }
        d.comp = fp.comp; d.project = fp.project; d.reviewedAt = new Date().toISOString();
      }
      if (a.action === "ideas" && !(a.ideas && a.ideas.length)) throw new Error("ideas cần danh sách ideas.");
      for (const i of a.ideas || []) {
        if (i.id) {
          const o = d.ideas.find((x) => x.id === i.id);
          if (!o) throw new Error(`Không có ý ${i.id}. Có: ${d.ideas.map((x) => x.id).join(", ") || "(chưa có)"}`);
          for (const k of ["text", "status", "reason"]) if (i[k] !== undefined) o[k] = i[k];
        } else {
          if (!i.text) throw new Error("Ý mới cần text.");
          const n = d.ideas.reduce((m, x) => Math.max(m, Number(x.id.slice(1)) || 0), 0) + 1;
          d.ideas.push({ id: `i${n}`, text: i.text, status: i.status || "proposed", ...(i.reason ? { reason: i.reason } : {}) });
        }
      }
      store(f, d);
      return { content: [say({ saved: true, scenes: d.scenes.length, ideas: d.ideas.map((x) => `${x.id} [${x.status}] ${x.text.slice(0, 60)}`), next: a.action === "save" ? IDEAS_RULE : undefined })] };
    }
  );
}
