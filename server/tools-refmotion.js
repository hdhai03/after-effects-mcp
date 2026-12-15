// Học chuyển động chính xác từ video ref (v1.12): đo từng phần tử + camera → keyframe sạch → áp vào layer → so lại bằng số.
//   ae_reference_motion        đo một đoạn của video ref (mọi frame, fps gốc) → file references/motion/*.json
//   ae_apply_reference_motion  biến số đo thành keyframe sạch trên một layer (ít key, bezier, màu lớp chuyển động)
//   ae_compare_motion          render bản dựng, đo cùng cách, so với ref (lệch thời điểm, thời lượng, biên độ, đường cong) và tự chỉnh
import { z } from "zod";
import fs from "fs";
import os from "os";
import path from "path";
import { decodeGray } from "./vision.js";
import { analyzeMotion, compareFits } from "./track.js";
import { referencesDir } from "./userdata.js";
import { waitForFile } from "./tools-pro.js";
import { ROLE_NAMES } from "./tools-keys.js";

const L = (v) => JSON.stringify(v);
const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const expandHome = (p) => p.replace(/^~(?=$|[\\/])/, os.homedir());
const r3 = (n) => Math.round(n * 1000) / 1000;
export const motionDir = () => path.join(referencesDir(), "motion");
const PROPS = ["position", "scale", "opacity", "reveal"];

/** JSX: dựng comp nhỏ chứa nguồn (file video hoặc comp) và xuất frame PNG liên tiếp. */
function framesJsx({ file, comp, from, to, width, maxFrames, dt, workDir, tag }) {
  const src = file
    ? `
  var f = new File(${L(file)}), item = null, newItem = false;
  for (var i = 1; i <= app.project.numItems; i++) { var it = app.project.item(i); try { if (it instanceof FootageItem && it.file && it.file.fsName === f.fsName) { item = it; break; } } catch (e) {} }
  if (!item) { try { item = app.project.importFile(new ImportOptions(f)); newItem = true; } catch (e) { throw new Error("After Effects không mở được file này: " + f.name); } }
  if (!item.hasVideo) throw new Error("File không có hình.");`
    : `
  var item = findComp(${L(comp)}), newItem = false;`;
  return `${src}
  var fps = item.frameRate || 30, dur = item.duration || 5;
  var sw = ${width}, shh = Math.max(2, Math.round(sw * item.height / item.width / 2) * 2);
  var c = app.project.items.addComp("__claude_motion__", sw, shh, 1, dur, fps), ly = c.layers.add(item);
  var sc = sw / item.width * 100;
  ly.property("ADBE Transform Group").property("ADBE Scale").setValue([sc, sc]);
  ly.property("ADBE Transform Group").property("ADBE Position").setValue([sw / 2, shh / 2]);
  var from = Math.max(0, ${from}), to = Math.min(dur - c.frameDuration, ${to});
  var dt = ${dt ? dt : "1 / Math.min(fps, 60)"};
  if ((to - from) / dt + 1 > ${maxFrames}) dt = (to - from) / (${maxFrames} - 1);
  var n = Math.floor((to - from) / dt + 1e-6) + 1, files = [];
  for (var k = 0; k < n; k++) { var ff = new File(${L(workDir)} + "/${tag}-" + k + ".png"); c.saveFrameToPng(from + k * dt, ff); files.push(ff.fsName); }
  var ids = [c.id]; if (newItem) ids.push(item.id);
  return { fps: fps, duration: dur, size: [item.width, item.height], from: from, dt: dt, files: files, cleanup: ids };`;
}

const cleanupJsx = (ids) => `
  var ids = ${L(ids)};
  for (var i = app.project.numItems; i >= 1; i--) { var it = app.project.item(i); for (var k = 0; k < ids.length; k++) if (it.id === ids[k]) { it.remove(); break; } }
  return true;`;

/** JSX áp một kế hoạch keyframe (từ số đo) lên layer. */
function applyJsx({ comp, layer, el, isCamera, offset, timeScale, amp, pxScale, props, role, replace, bases }) {
  return `
  var c = findComp(${L(comp)}), l = findLayer(c, ${L(layer)}), tr = l.property("ADBE Transform Group");
  var EL = ${L(el)}, OFF = ${offset}, TS = ${timeScale}, AMP = ${amp}, PX = ${pxScale ?? "null"}, ROLE = ${L(role)}, REPLACE = ${L(replace)};
  if (PX === null) PX = c.width / EL.refWidth;
  var out = { layer: l.name, properties: [], bases: {} }, BASES = ${L(bases ?? {})}, __cur = null;
  function mapT(fit, t) { var t0 = fit.keys[0].t; return __snapT(c, t0 + (t - t0) * TS + OFF); }
  // giá trị lúc đứng yên (mốc của số đo): cuối đoạn với phần tử "end", đầu đoạn với phần tử "start"/camera
  function restTime(fit) { return mapT(fit, EL.rest === "start" ? fit.keys[0].t : fit.keys[fit.keys.length - 1].t); }
  // mốc: lần áp đầu đọc giá trị lúc nghỉ; lần áp lại (tự chỉnh) dùng đúng mốc cũ, không đọc từ animation đã áp
  function baseOf(p, fit) { if (BASES[__cur] !== undefined) return BASES[__cur]; return p.numKeys ? p.valueAtTime(restTime(fit), true) : p.value; }
  function put(p, fit, valueOf) {
    var base = baseOf(p, fit), times = [], vals = [];
    out.bases[__cur] = base;
    for (var i = 0; i < fit.keys.length; i++) { times.push(mapT(fit, fit.keys[i].t)); vals.push(valueOf(fit.keys[i].value, base)); }
    if (REPLACE) for (var k = p.numKeys; k >= 1; k--) { var t = p.keyTime(k); if (t >= times[0] - 1e-4 && t <= times[times.length - 1] + 1e-4) p.removeKey(k); }
    var idx = [];
    for (var j = 0; j < times.length; j++) { var kk = p.addKey(times[j]); p.setValueAtKey(kk, vals[j]); }
    for (var q = 0; q < times.length; q++) idx.push(p.nearestKeyIndex(times[q]));
    for (var s = 0; s + 1 < idx.length; s++) {
      var sp = fit.spans[s];
      if (sp.hold) p.setInterpolationTypeAtKey(idx[s], p.keyInInterpolationType(idx[s]), KeyframeInterpolationType.HOLD);
      else __curveSegment(p, idx[s], idx[s + 1], sp.bezier);
    }
    // đường đi thẳng giữa các key (không để AE tự uốn cong)
    if (p.isSpatial) for (var z = 0; z < idx.length; z++) { try { var zz = []; for (var e = 0; e < vals[z].length; e++) zz.push(0); p.setSpatialTangentsAtKey(idx[z], zz, zz); } catch (er) {} }
    for (var m = 0; m < idx.length; m++) { if (ROLE !== "auto") __setKeyRole(p, idx[m], ROLE); }
    if (ROLE === "auto") __labelProp(l, p, false, undefined, times[0], times[times.length - 1]);
    out.properties.push({ property: p.name, keys: idx.length, from: Math.round(times[0] * 1000) / 1000, to: Math.round(times[times.length - 1] * 1000) / 1000 });
  }
  var props = ${L(props)};
  for (var n = 0; n < props.length; n++) {
    var name = props[n], fit = EL.fits[name];
    __cur = name;
    if (!fit || fit["static"]) continue;
    if (${L(isCamera)}) {
      var C = [c.width / 2, c.height / 2];
      if (name === "scale") put(tr.property("ADBE Scale"), fit, function (v, b) { var z = 1 + (v / 100 - 1) * AMP; var r = b.slice(0); r[0] = b[0] * z; r[1] = b[1] * z; return r; });
      else if (name === "position") put(tr.property("ADBE Position"), fit, function (v, b) { var r = b.slice(0); r[0] = b[0] + v[0] * PX * AMP; r[1] = b[1] + v[1] * PX * AMP; return r; });
      else if (name === "rotation") put(tr.property("ADBE Rotate Z"), fit, function (v, b) { return b + v * AMP; });
      void C;
    } else if (name === "position") put(tr.property("ADBE Position"), fit, function (v, b) { var r = b.slice(0); r[0] = b[0] + v[0] * PX * AMP; r[1] = b[1] + v[1] * PX * AMP; return r; });
    else if (name === "scale") put(tr.property("ADBE Scale"), fit, function (v, b) { var z = (100 + (v - 100) * AMP) / 100; var r = b.slice(0); r[0] = b[0] * z; r[1] = b[1] * z; return r; });
    else if (name === "opacity") put(tr.property("ADBE Opacity"), fit, function (v, b) { return Math.max(0, Math.min(100, b * v / 100)); });
    else if (name === "reveal") {
      var fx = l.property("ADBE Effect Parade"), wipe = null;
      for (var w = 1; w <= fx.numProperties; w++) if (fx.property(w).name === "Claude Reveal") wipe = fx.property(w);
      if (!wipe) { wipe = fx.addProperty("ADBE Linear Wipe"); wipe.name = "Claude Reveal"; }
      // phần đã hiện nằm ở phía revealFrom → xoá dần từ phía đối diện
      var ang = { "trái": 270, "phải": 90, "trên": 180, "dưới": 0 }[EL.revealFrom] || 270;
      l.property("ADBE Effect Parade").property("Claude Reveal").property("ADBE Linear Wipe-0002").setValue(ang);
      put(l.property("ADBE Effect Parade").property("Claude Reveal").property("ADBE Linear Wipe-0001"), fit, function (v) { return Math.max(0, Math.min(100, 100 - v)); });
    }
  }
  return out;`;
}

/**
 * @param {Function} def
 * @param {{ runJsx: Function, workDir: string, dryRun?: boolean, compArg: any, layerArg: any }} h
 */
export function addRefMotionTools(def, { runJsx, workDir, dryRun, compArg, layerArg }) {
  let counter = 0;
  const WIDTH = 384;

  async function grab(opts) {
    const tag = `motion-${Date.now()}-${counter++}`;
    const r = await runJsx(framesJsx({ ...opts, workDir, tag, width: opts.width ?? WIDTH, maxFrames: opts.maxFrames ?? 150 }), { undoName: null });
    if (!r || r.dryRun) return { dryRun: true, r };
    try {
      const frames = [];
      for (const f of r.files) {
        if (!(await waitForFile(f, 50))) throw new Error("AE không xuất được frame.");
        frames.push(await decodeGray(fs.readFileSync(f), 1));
      }
      return { ...r, frames };
    } finally {
      for (const f of r.files) { try { fs.unlinkSync(f); } catch {} }
      await runJsx(cleanupJsx(r.cleanup), { undoName: null });
    }
  }

  const readMotion = (file) => {
    const f = expandHome(file);
    if (!fs.existsSync(f)) throw new Error(`Không có file số đo: ${f}. Chạy ae_reference_motion trước.`);
    return { file: f, data: JSON.parse(fs.readFileSync(f, "utf8")) };
  };
  const elementOf = (m, id) => {
    if (id === "camera") {
      if (!m.camera) throw new Error("Đoạn này không có chuyển động camera.");
      return { id: "camera", rest: "start", refWidth: m.refSize[0], fits: m.camera };
    }
    const e = m.elements.find((x) => x.id === id);
    if (!e) throw new Error(`Không có phần tử ${id}. Có: ${[...m.elements.map((x) => x.id), ...(m.camera ? ["camera"] : [])].join(", ")}`);
    return { id: e.id, rest: e.rest, refWidth: m.refSize[0], revealFrom: e.revealFrom, fits: { position: e.position, scale: e.scale, opacity: e.opacity, reveal: e.reveal } };
  };

  def(
    "ae_reference_motion",
    "ĐO CHÍNH XÁC chuyển động trong một đoạn video ref (lấy start/end từ ae_reference_scan): xuất MỌI frame ở fps gốc, tách từng phần tử thay đổi và bám theo nó (vị trí, scale, opacity, reveal/wipe), hoặc nhận ra chuyển động camera (zoom/trượt/xoay cả khung). Mỗi đường cong được rút thành ÍT KEYFRAME NHẤT (key ở lúc bắt đầu, mỗi điểm đổi chiều/overshoot, hai đầu khoảng giữ, lúc dừng) + cubic-bezier từng đoạn. Lưu references/motion/*.json để ae_apply_reference_motion dựng lại và ae_compare_motion so lại. Giới hạn: không đo xoay của phần tử; phần tử đổi hình dạng hoặc chồng nhau đo kém hơn (matchError cao).",
    {
      path: z.string().describe("file video ref"),
      start: z.number().min(0).describe("giây bắt đầu đoạn chuyển động"),
      end: z.number().positive().describe("giây kết thúc"),
      pad: z.number().min(0).max(1).default(0.15).describe("lấy thêm trước/sau để có trạng thái đứng yên"),
      maxElements: z.number().int().min(1).max(10).default(6),
      width: z.number().int().min(192).max(960).default(WIDTH).describe("độ phân giải phân tích (rộng, px)"),
    },
    async (a) => {
      if (a.end <= a.start) throw new Error("end phải lớn hơn start.");
      const file = expandHome(a.path);
      if (!dryRun && !fs.existsSync(file)) throw new Error(`Không tìm thấy file: ${file}`);
      const g = await grab({ file, from: a.start - a.pad, to: a.end + a.pad, width: a.width });
      if (g.dryRun) return text(g.r);
      const res = analyzeMotion(g.frames, { dt: g.dt, t0: g.from, scaleToRef: g.size[0] / g.frames[0].w, maxElements: a.maxElements });
      const data = {
        source: file, refSize: g.size, fps: g.fps, window: [r3(g.from), r3(g.from + g.dt * (g.frames.length - 1))], dt: r3(g.dt),
        createdAt: new Date().toISOString(), camera: res.camera,
        elements: res.elements.map((e) => ({ ...e, rest: e.kind.startsWith("có ở cuối") ? "end" : "start" })),
        notes: res.notes, applied: {},
      };
      fs.mkdirSync(motionDir(), { recursive: true });
      const out = path.join(motionDir(), `${path.basename(file).replace(/\.[^.]+$/, "").replace(/[^\w-]+/g, "_")}-${a.start.toFixed(2)}-${a.end.toFixed(2)}.json`);
      fs.writeFileSync(out, JSON.stringify(data, null, 2));
      return text({
        motionFile: out, refSize: g.size, fps: g.fps, frames: g.frames.length, sampledEvery: r3(g.dt),
        camera: res.camera ? { explains: res.camera.explains, scale: brief(res.camera.scale), position: brief(res.camera.position), rotation: brief(res.camera.rotation) } : null,
        elements: data.elements.map((e) => ({ id: e.id, kind: e.kind, rect: e.rect, summary: e.summary, matchError: e.matchError })),
        notes: res.notes,
        next: "Dựng lại: tạo layer tương ứng ở vị trí lúc đứng yên, rồi ae_apply_reference_motion {motionFile, element, layer}. Sau đó ae_compare_motion để kiểm tra bằng số.",
      });
    }
  );

  def(
    "ae_apply_reference_motion",
    `Biến số đo của ae_reference_motion thành KEYFRAME SẠCH trên một layer: đúng số key tối thiểu, đúng frame, cubic-bezier từng đoạn, đường đi thẳng, tô màu lớp chuyển động (role auto hoặc ${ROLE_NAMES.join("/")}). Layer phải đang đứng ở trạng thái nghỉ (vị trí/scale/opacity cuối với phần tử 'có ở cuối', đầu với phần tử thoát ra); giá trị đo được cộng lên đó. element: id phần tử (e1…) hoặc 'camera' (áp lên layer/precomp chứa cả cảnh hoặc null). offset dời thời gian (giây, so với thời gian trong video ref), timeScale giãn thời lượng, amplitude nhân biên độ, pxScale = px comp / px ref (mặc định theo chiều rộng).`,
    {
      motionFile: z.string(),
      element: z.string().default("e1"),
      comp: compArg,
      layer: layerArg,
      properties: z.array(z.enum([...PROPS, "rotation"])).optional().describe("mặc định: mọi thuộc tính có chuyển động"),
      offset: z.number().default(0),
      timeScale: z.number().positive().default(1),
      amplitude: z.number().positive().default(1),
      pxScale: z.number().positive().optional(),
      role: z.enum(["auto", ...ROLE_NAMES]).default("auto"),
      replace: z.boolean().default(true).describe("xoá key cũ của property trong khoảng thời gian đó"),
    },
    async (a) => {
      const { file, data } = readMotion(a.motionFile);
      const el = elementOf(data, a.element);
      const props = a.properties ?? (a.element === "camera" ? ["scale", "position", "rotation"] : PROPS);
      const role = a.role === "auto" ? autoRole(el, a.element) : a.role;
      const r = await runJsx(
        applyJsx({ comp: a.comp, layer: a.layer, el, isCamera: a.element === "camera", offset: a.offset, timeScale: a.timeScale, amp: a.amplitude, pxScale: a.pxScale, props, role, replace: a.replace }),
        { undoName: "Claude: dựng chuyển động từ ref" }
      );
      if (r && !r.dryRun) {
        data.applied[a.element] = { comp: a.comp ?? null, layer: a.layer, offset: a.offset, timeScale: a.timeScale, amplitude: a.amplitude, pxScale: a.pxScale ?? null, properties: props, role, bases: r.bases };
        fs.writeFileSync(file, JSON.stringify(data, null, 2));
      }
      return text(r);
    }
  );

  def(
    "ae_compare_motion",
    "KIỂM TRA BẰNG SỐ bản dựng so với ref: render comp ở cùng khoảng thời gian (theo offset đã áp), đo đúng cách như ae_reference_motion, ghép phần tử theo vị trí, rồi báo cho từng thuộc tính: lệch thời điểm bắt đầu (s), tỉ lệ thời lượng, tỉ lệ biên độ, độ khác đường cong (0 = trùng), và điểm 0–100. autoFix (số vòng, 0–3): với phần tử đã áp bằng ae_apply_reference_motion, tự chỉnh offset / timeScale / amplitude theo sai lệch đo được rồi áp lại và đo lại.",
    {
      motionFile: z.string(),
      comp: compArg,
      elements: z.array(z.string()).optional().describe("mặc định: các phần tử đã áp"),
      offset: z.number().optional().describe("thời gian comp = thời gian ref + offset (mặc định lấy từ lần áp)"),
      autoFix: z.number().int().min(0).max(3).default(0),
    },
    async (a) => {
      const { file, data } = readMotion(a.motionFile);
      const ids = a.elements ?? Object.keys(data.applied);
      if (!ids.length) throw new Error("Chưa áp phần tử nào: chỉ định elements, hoặc dùng ae_apply_reference_motion trước.");
      const history = [];
      for (let round = 0; round <= a.autoFix; round++) {
        const off = a.offset ?? (data.applied[ids[0]] ? data.applied[ids[0]].offset : 0);
        const g = await grab({ comp: a.comp ?? (data.applied[ids[0]] && data.applied[ids[0]].comp) ?? undefined, from: data.window[0] + off, to: data.window[1] + off, dt: data.dt });
        if (g.dryRun) return text(g.r);
        const compW = g.size[0];
        const report = [];
        for (const id of ids) {
          const ap = data.applied[id] || {};
          const pxScale = ap.pxScale || compW / data.refSize[0];
          const own = analyzeMotion(g.frames, { dt: g.dt, t0: g.from - off, scaleToRef: compW / g.frames[0].w / pxScale });
          const refEl = elementOf(data, id);
          let ownFits = null;
          if (id === "camera") ownFits = own.camera;
          else {
            const ref = data.elements.find((x) => x.id === id);
            let best = null, bd = Infinity;
            for (const e of own.elements) {
              const d = Math.hypot(e.center[0] - ref.center[0], e.center[1] - ref.center[1]);
              if (d < bd) { bd = d; best = e; }
            }
            const lim = Math.max(40, Math.hypot(ref.rect[2], ref.rect[3]) * 0.6);
            if (best && bd <= lim) ownFits = { position: best.position, scale: best.scale, opacity: best.opacity, reveal: best.reveal };
          }
          if (!ownFits) { report.push({ element: id, found: false, note: "Không thấy phần tử tương ứng trong bản dựng (sai vị trí lúc đứng yên, hoặc chưa có chuyển động)." }); continue; }
          const props = {};
          let score = 0, n = 0;
          for (const k of Object.keys(refEl.fits)) {
            if (!refEl.fits[k] || refEl.fits[k].static) continue;
            const c = compareFits(refEl.fits[k], ownFits[k] || { static: true });
            props[k] = c;
            const s = c.comparable ? Math.max(0, 100 - Math.abs(c.startOffset) * 300 - Math.abs(c.durationRatio - 1) * 100 - Math.abs(c.amplitudeRatio - 1) * 100 - c.curveDiff * 150) : 0;
            props[k].score = Math.round(s);
            score += s; n++;
          }
          report.push({ element: id, found: true, score: n ? Math.round(score / n) : null, properties: props });
        }
        history.push({ round, offset: off, report });
        if (round === a.autoFix) break;
        // tự chỉnh: lấy sai lệch trung bình trên các thuộc tính so được của mỗi phần tử đã áp
        let changed = false;
        for (const rep of report) {
          const ap = data.applied[rep.element];
          if (!ap || !rep.found) continue;
          const cs = Object.values(rep.properties).filter((c) => c.comparable);
          if (!cs.length) continue;
          const avg = (f) => cs.reduce((s, c) => s + f(c), 0) / cs.length;
          const dOff = avg((c) => c.startOffset), dDur = avg((c) => c.durationRatio), dAmp = avg((c) => c.amplitudeRatio);
          if (Math.abs(dOff) < 0.5 / data.fps && Math.abs(dDur - 1) < 0.03 && Math.abs(dAmp - 1) < 0.03) continue;
          ap.offset = r3(ap.offset - dOff); ap.timeScale = r3(ap.timeScale / dDur); ap.amplitude = r3(ap.amplitude / dAmp);
          await runJsx(
            applyJsx({ comp: ap.comp ?? undefined, layer: ap.layer, el: elementOf(data, rep.element), isCamera: rep.element === "camera", offset: ap.offset, timeScale: ap.timeScale, amp: ap.amplitude, pxScale: ap.pxScale ?? undefined, props: ap.properties, role: ap.role, replace: true, bases: ap.bases }),
            { undoName: "Claude: chỉnh theo ref" }
          );
          changed = true;
        }
        fs.writeFileSync(file, JSON.stringify(data, null, 2));
        if (!changed) break;
      }
      const last = history[history.length - 1];
      return text({ rounds: history.length, final: last.report, history: history.length > 1 ? history.map((h) => ({ round: h.round, scores: h.report.map((r) => `${r.element}: ${r.score ?? "—"}`) })) : undefined });
    }
  );
}

/** Lớp chuyển động của phần tử đo được: camera; thoát ra = out; hiện ra từ trạng thái ẩn (opacity/scale/reveal từ ~0) = in; còn lại = action. */
export function autoRole(el, id) {
  if (id === "camera") return "camera";
  if (el.rest === "start") return "out";
  const from0 = (f) => f && !f.static && Math.abs(Array.isArray(f.keys[0].value) ? f.keys[0].value[0] : f.keys[0].value) < 15;
  if (from0(el.fits.opacity) || from0(el.fits.scale) || from0(el.fits.reveal)) return "in";
  return "action";
}

function brief(f) {
  if (!f || f.static) return "đứng yên";
  return { keys: f.keys, easing: f.spans.map((s) => (s.hold ? "hold" : s.easing || s.bezier)), overshoot: f.overshoot || undefined };
}
