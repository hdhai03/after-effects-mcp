// Nhóm tool v1.6: tự kiểm tra, video ref + thư viện công thức, ghi chú motion, animate chữ theo đơn vị,
// shape nâng cao, gradient, đổi khung hình, tạo phiên bản từ dữ liệu, render nền.
import { z } from "zod";
import fs from "fs";
import os from "os";
import path from "path";
import { execFile, spawn } from "child_process";
import { resolveCurve, bezierExpressionFn, EASING_NAMES } from "./easing.js";
import { readNotes, writeNotes, notesPath, recipeDir, listRecipes, readRecipe, libraryDir, referencesDir, recipeSlug, knowledgeDir, dataDir } from "./userdata.js";
import { analyzeRecipe, segmentCurve } from "./learn.js";
import { analyzeFrames } from "./vision.js";
import { CATEGORIES, DESIGN_FIELDS, SECTION, readStudies, studiedIndex, rebuildProfile, buildProfile, renderProfile, getSection, setSection, appendToSection, rulesTitle, readEditsLog, renderEdits, editsLogPath } from "./profile.js";

const L = (v) => JSON.stringify(v);
const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });
const expandHome = (p) => p.replace(/^~(?=$|[\\/])/, os.homedir());
const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { windowsHide: true }, (e, out, err) => (e ? rej(new Error(err || e.message)) : res(out))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** saveFrameToPng ghi file bất đồng bộ: chờ file xuất hiện và kích thước ổn định. */
export async function waitForFile(file, tries = 150) {
  let last = -1;
  for (let i = 0; i < tries; i++) {
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size > 0 && size === last) return true;
    last = size;
    await sleep(200);
  }
  return fs.existsSync(file) && fs.statSync(file).size > 0;
}

async function imageBlock(file, maxSize) {
  if (!(await waitForFile(file))) throw new Error("AE không xuất được frame (cần AE 2022 trở lên).");
  if (process.platform === "darwin") { try { await run("sips", ["-Z", String(maxSize), file]); } catch {} }
  const data = fs.readFileSync(file).toString("base64");
  try { fs.unlinkSync(file); } catch {}
  return { type: "image", data, mimeType: "image/png" };
}

function findBinary(names, extraDirs = []) {
  const dirs = [...(process.env.PATH || "").split(path.delimiter), "/opt/homebrew/bin", "/usr/local/bin", ...extraDirs];
  for (const d of dirs) for (const n of names) { const f = path.join(d, n); if (d && fs.existsSync(f)) return f; }
  return null;
}

/** CSV đơn giản: dấu phẩy, ngoặc kép, xuống dòng trong ngoặc kép; dòng đầu là tên cột. */
export function parseCsv(textIn) {
  const rows = [];
  let row = [], cell = "", q = false;
  const t = textIn.replace(/^﻿/, "");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== "")) rows.push(row);
  if (rows.length < 2) throw new Error("CSV cần dòng tiêu đề và ít nhất một dòng dữ liệu.");
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

// Render nền bằng aerender: quản lý job trong tiến trình Node (MCP server hoặc panel).
const jobs = new Map();
let jobCounter = 0;
export function renderJobs() { return jobs; }

export function startAerenderJob({ aerender, project, comp, output, omTemplate, rsTemplate, totalFrames, gif }) {
  const id = `render-${++jobCounter}`;
  const args = ["-project", project, "-comp", comp, "-output", output];
  if (omTemplate) args.push("-OMtemplate", omTemplate);
  if (rsTemplate) args.push("-RStemplate", rsTemplate);
  const job = { id, comp, output, status: "running", frame: 0, totalFrames, log: "", startedAt: Date.now(), gif: gif || null };
  const proc = spawn(aerender, args, { windowsHide: true });
  job.proc = proc;
  const onData = (d) => {
    const s = d.toString();
    job.log = (job.log + s).slice(-4000);
    const m = s.match(/PROGRESS:\s+\S+\s+\((\d+)\)/g);
    if (m) job.frame = Number(/\((\d+)\)/.exec(m[m.length - 1])[1]);
  };
  proc.stdout.on("data", onData);
  proc.stderr.on("data", onData);
  proc.on("error", (e) => { job.status = "failed"; job.error = e.message; });
  proc.on("close", async (code) => {
    if (job.status === "cancelled") return;
    if (code !== 0 || /aerender ERROR/i.test(job.log)) { job.status = "failed"; job.error = `aerender thoát mã ${code}`; return; }
    if (gif) {
      job.status = "converting";
      try { await convertToGif(output, gif); job.output = gif; } catch (e) { job.status = "failed"; job.error = e.message; return; }
    }
    job.status = "done";
    job.finishedAt = Date.now();
  });
  jobs.set(id, job);
  return job;
}

export async function convertToGif(input, output, fps = 15, width = 640) {
  const ff = findBinary(process.platform === "win32" ? ["ffmpeg.exe"] : ["ffmpeg"]);
  if (!ff) throw new Error("Xuất GIF cần ffmpeg (macOS: brew install ffmpeg). File MP4 vẫn ở: " + input);
  await run(ff, ["-y", "-i", input, "-vf", `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse`, output]);
  return output;
}

/** JSX đọc keyframe của các layer (để so bản Claude làm với bản người dùng đã sửa). */
export function snapshotJsx(comp, layers) {
  return `
  var c = findComp(${L(comp)}), refs = ${L(layers)}, out = [];
  for (var i = 0; i < refs.length; i++) {
    var l = findLayer(c, refs[i]), props = [];
    __walkProps(l, function (p) {
      if (p.numKeys < 2) return;
      var v0 = p.keyValue(1);
      if (!(typeof v0 === "number" || v0 instanceof Array)) return;
      var keys = [];
      for (var k = 1; k <= p.numKeys; k++) {
        var d = __keyData(p, k), ie = [], oe = [];
        for (var q = 0; q < d.inEase.length; q++) ie.push([d.inEase[q].speed, d.inEase[q].influence]);
        for (var q2 = 0; q2 < d.outEase.length; q2++) oe.push([d.outEase[q2].speed, d.outEase[q2].influence]);
        keys.push({ t: d.time, v: d.value, it: __interpName(d.inType), ot: __interpName(d.outType), ie: ie, oe: oe });
      }
      props.push({ path: propPathOf(p), name: p.name, keys: keys });
    });
    out.push({ index: l.index, name: l.name, props: props });
  }
  return { project: app.project.file ? app.project.file.fsName : null, comp: c.name, layers: out };
`;
}

const PROP_LABEL = { "ADBE Position": "Position", "ADBE Scale": "Scale", "ADBE Opacity": "Opacity", "ADBE Rotate Z": "Rotation" };
/** So hai ảnh chụp keyframe: thời lượng (×), easing (đổi tên), biên độ (×). */
export function compareSnapshots(before, after) {
  const out = [];
  for (const lb of before.layers) {
    const la = after.layers.find((l) => l.index === lb.index) || after.layers.find((l) => l.name === lb.name);
    if (!la) continue;
    for (const pb of lb.props) {
      const pa = la.props.find((p) => p.path.join("|") === pb.path.join("|"));
      if (!pa || pa.keys.length < 2) continue;
      const prop = PROP_LABEL[pb.path[pb.path.length - 1]] || pb.name;
      const span = (p) => p.keys[p.keys.length - 1].t - p.keys[0].t;
      const f = span(pa) / (span(pb) || 1);
      if (Math.abs(f - 1) >= 0.08) out.push({ kind: "timing", property: prop, factor: Math.round(f * 100) / 100, text: `${la.name} › ${prop}: thời lượng ×${Math.round(f * 100) / 100}` });
      const spatial = pb.path[pb.path.length - 1] === "ADBE Position";
      const seg = (p) => segmentCurve(p.keys[0], p.keys[1], spatial);
      const cb = seg(pb), ca = seg(pa);
      if (cb && ca && cb.type === "curve" && ca.type === "curve" && cb.name !== ca.name && ca.name) out.push({ kind: "easing", property: prop, from: cb.name, to: ca.name, text: `${la.name} › ${prop}: easing ${cb.name || "?"} → ${ca.name}` });
      if (cb && ca && cb.delta && ca.delta) {
        const g = Math.abs(ca.delta / cb.delta);
        if (Math.abs(g - 1) >= 0.1) out.push({ kind: "distance", property: prop, factor: Math.round(g * 100) / 100, text: `${la.name} › ${prop}: biên độ ×${Math.round(g * 100) / 100}` });
      }
    }
  }
  return out;
}

/**
 * @param {Function} def
 * @param {{ runJsx: Function, workDir: string, dryRun?: boolean, compArg: any, layerArg: any, curveArg: any }} h
 */
export function addProTools(def, { runJsx, workDir: WORK, dryRun, compArg, layerArg, curveArg }) {
  const layerList = z.array(z.union([z.string(), z.number()])).min(1);
  const READ = { undoName: null };
  let counter = 0;
  const frameFile = (tag, i) => path.join(WORK, `${tag}-${Date.now()}-${counter++}-${i}.png`);

  // ---------- 1. Tự kiểm tra trên AE thật ----------
  def(
    "ae_self_test",
    "Tự kiểm tra các tính năng trên After Effects đang chạy: tạo comp tạm, thử từng nhóm API mà các tool dùng (effect, text animator, shape, camera, mask, marker, menu, font, preset, render…), rồi xoá comp tạm. Trả về danh sách đạt/lỗi kèm thông báo — gửi kết quả này cho người phát triển để sửa đúng chỗ.",
    {},
    async () =>
      text(
        await runJsx(
          `
  var R = [], comp = null, txt = null, shp = null, sol = null, cam = null;
  function check(name, fn) {
    try { var info = fn(); R.push({ check: name, ok: true, info: info === undefined ? null : info }); }
    catch (e) { R.push({ check: name, ok: false, error: e.toString() + (e.line ? " (dòng " + e.line + ")" : "") }); }
  }
  function names(g, n) { var o = []; for (var i = 1; i <= Math.min(n, g.numProperties); i++) o.push(i + ":" + g.property(i).name + "=" + g.property(i).matchName); return o.join(", "); }
  check("Tạo comp tạm", function () { comp = app.project.items.addComp("__claude_self_test__", 640, 360, 1, 4, 30); return "AE " + app.version; });
  if (!comp) return { results: R };
  check("Text layer + Source Text", function () {
    txt = comp.layers.addText("Test"); var d = txt.property("ADBE Text Properties").property("ADBE Text Document").value; return d.font;
  });
  check("Shape layer (rect + fill)", function () {
    shp = comp.layers.addShape();
    shp.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
    var g = shp.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group");
    g.addProperty("ADBE Vector Shape - Rect"); g.addProperty("ADBE Vector Graphic - Fill");
    g = shp.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group");
    g.property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue([1, 0, 0]);
    return "ok";
  });
  check("Shape path (Shape object)", function () {
    var g = shp.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group");
    g.addProperty("ADBE Vector Shape - Group");
    g = shp.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group");
    var s = new Shape(); s.vertices = [[0, 0], [100, 0], [100, 100]]; s.closed = false;
    g.property(g.numProperties).property("ADBE Vector Shape").setValue(s); return "ok";
  });
  check("Shape modifiers: Trim Paths, Repeater, Round Corners", function () {
    var root = shp.property("ADBE Root Vectors Group");
    root.addProperty("ADBE Vector Filter - Trim"); root.addProperty("ADBE Vector Filter - Repeater"); root.addProperty("ADBE Vector Filter - RC");
    root = shp.property("ADBE Root Vectors Group");
    root.property("ADBE Vector Filter - Trim").property("ADBE Vector Trim End").setValue(50);
    var rp = root.property("ADBE Vector Filter - Repeater");
    rp.property("ADBE Vector Repeater Copies").setValue(4);
    rp.property("ADBE Vector Repeater Transform").property("ADBE Vector Repeater Position").setValue([50, 0]);
    rp.property("ADBE Vector Repeater Transform").property("ADBE Vector Repeater Opacity 2").setValue(30);
    root.property("ADBE Vector Filter - RC").property("ADBE Vector RoundCorner Radius").setValue(10);
    return "ok";
  });
  check("Stroke line cap / join", function () {
    var g = shp.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group");
    g.addProperty("ADBE Vector Graphic - Stroke");
    g = shp.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group");
    var st = g.property("ADBE Vector Graphic - Stroke");
    st.property("ADBE Vector Stroke Line Cap").setValue(2); st.property("ADBE Vector Stroke Line Join").setValue(2); return "ok";
  });
  check("Solid + Gaussian Blur (tham số theo index)", function () {
    sol = comp.layers.addSolid([0.2, 0.2, 0.2], "S", 640, 360, 1);
    sol.property("ADBE Effect Parade").addProperty("ADBE Gaussian Blur 2");
    return names(sol.property("ADBE Effect Parade").property(1), 3);
  });
  check("Linear Wipe (tham số 1–3)", function () {
    sol.property("ADBE Effect Parade").addProperty("ADBE Linear Wipe");
    return names(sol.property("ADBE Effect Parade").property(2), 3);
  });
  check("Gradient Ramp (tham số 1–5)", function () {
    sol.property("ADBE Effect Parade").addProperty("ADBE Ramp");
    var fx = sol.property("ADBE Effect Parade").property(3);
    fx.property(2).setValue([1, 0, 0]); fx.property(4).setValue([0, 0, 1]);
    return names(fx, 5);
  });
  check("Keyframe + temporal ease", function () {
    var p = sol.property("ADBE Transform Group").property("ADBE Position");
    p.setValueAtTime(0, [100, 100]); p.setValueAtTime(1, [300, 100]);
    __easeKey(p, 2, 80, 80); return "ease 1 chiều cho Position (spatial)";
  });
  check("Đường cong cubic-bezier (easeOutBack)", function () {
    var p = sol.property("ADBE Transform Group").property("ADBE Scale");
    p.setValueAtTime(0, [0, 0, 100]); p.setValueAtTime(1, [100, 100, 100]);
    __curveSegment(p, 1, 2, [0.34, 1.56, 0.64, 1]);
    var e = p.keyOutTemporalEase(1); return "speed " + Math.round(e[0].speed) + ", influence " + Math.round(e[0].influence);
  });
  check("Marker của comp", function () { comp.markerProperty.setValueAtTime(1, new MarkerValue("x")); return comp.markerProperty.numKeys; });
  check("Mask", function () {
    sol.property("ADBE Mask Parade").addProperty("ADBE Mask Atom");
    var s = new Shape(); s.vertices = [[0, 0], [100, 0], [100, 100], [0, 100]]; s.closed = true;
    sol.property("ADBE Mask Parade").property(1).property("ADBE Mask Shape").setValue(s); return "ok";
  });
  check("Track matte API", function () { return typeof sol.setTrackMatte === "function" ? "setTrackMatte (AE 2023+)" : "trackMatteType (AE cũ)"; });
  check("Camera + Point of Interest", function () {
    cam = comp.layers.addCamera("C", [320, 180]);
    return cam.property("ADBE Transform Group").property("ADBE Anchor Point").name;
  });
  check("Roving keyframe (orbit)", function () {
    var p = cam.property("ADBE Transform Group").property("ADBE Position");
    p.setValueAtTime(0, [320, 180, -800]); p.setValueAtTime(1, [500, 180, -700]); p.setValueAtTime(2, [600, 180, -500]);
    p.setRovingAtKey(2, true); return "ok";
  });
  check("Text animator + Expression Selector", function () {
    txt.property("ADBE Text Properties").property("ADBE Text Animators").addProperty("ADBE Text Animator");
    var an = txt.property("ADBE Text Properties").property("ADBE Text Animators").property(1);
    var ap = an.property("ADBE Text Animator Properties");
    ap.addProperty("ADBE Text Opacity"); ap.addProperty("ADBE Text Position 3D"); ap.addProperty("ADBE Text Scale 3D"); ap.addProperty("ADBE Text Blur"); ap.addProperty("ADBE Text Rotation");
    an = txt.property("ADBE Text Properties").property("ADBE Text Animators").property(1);
    an.property("ADBE Text Selectors").addProperty("ADBE Text Expressible Selector");
    an = txt.property("ADBE Text Properties").property("ADBE Text Animators").property(1);
    var sel = an.property("ADBE Text Selectors").property(1);
    sel.property("ADBE Text Range Type2").setValue(3);
    sel.property("ADBE Text Expressible Amount").expression = "[50, 50, 50]";
    return names(an.property("ADBE Text Animator Properties"), 5) + " | " + names(sel, 3);
  });
  check("Typewriter (Range Selector)", function () {
    txt.property("ADBE Text Properties").property("ADBE Text Animators").addProperty("ADBE Text Animator");
    var an = txt.property("ADBE Text Properties").property("ADBE Text Animators").property(2);
    an.property("ADBE Text Selectors").addProperty("ADBE Text Selector");
    an = txt.property("ADBE Text Properties").property("ADBE Text Animators").property(2);
    an.property("ADBE Text Selectors").property(1).property("ADBE Text Percent Start").setValue(50); return "ok";
  });
  check("Range Selector nâng cao: Offset, Shape Ramp, Based On (ae_text_animate keyframes)", function () {
    var an = txt.property("ADBE Text Properties").property("ADBE Text Animators").property(2);
    var rs = an.property("ADBE Text Selectors").property(1), adv = rs.property("ADBE Text Range Advanced");
    adv.property("ADBE Text Range Shape").setValue(2); adv.property("ADBE Text Range Type2").setValue(2); adv.property("ADBE Text Range Units").setValue(1);
    rs.property("ADBE Text Percent Offset").setValueAtTime(0, -50); return "ok";
  });
  check("Màu nhãn keyframe (lớp chuyển động, AE 22.6+)", function () {
    var p = sol.property("ADBE Transform Group").property("ADBE Position");
    p.setLabelAtKey(1, 9); return "nhãn key 1 = " + p.keyLabel(1);
  });
  check("Slider Control + keyframe (counter / typing)", function () {
    var fx = sol.property("ADBE Effect Parade").addProperty("ADBE Slider Control");
    sol.property("ADBE Effect Parade").property(fx.propertyIndex).property("ADBE Slider Control-0001").setValueAtTime(0, 5); return "ok";
  });
  check("Marker có thời lượng + màu", function () {
    var mv = new MarkerValue("in"); mv.duration = 0.5; mv.label = 9;
    sol.property("ADBE Marker").setValueAtTime(0.2, mv); return "ok";
  });
  check("Lệnh menu Convert Audio to Keyframes (ae_audio_react)", function () {
    var id = app.findMenuCommandId("Convert Audio to Keyframes");
    if (!id) throw new Error("không tìm thấy — AE không chạy tiếng Anh? ae_audio_react sẽ không dùng được");
    return id;
  });
  check("Thư mục Presets (ae_apply_preset)", function () {
    var roots = [Folder.appPackage.fsName + "/Presets", Folder.appPackage.parent.fsName + "/Presets"], found = [];
    for (var i = 0; i < roots.length; i++) if (new Folder(roots[i]).exists) found.push(roots[i]);
    if (!found.length) throw new Error("không thấy thư mục Presets cạnh app");
    return found.join(" | ");
  });
  check("Danh sách font (AE 2024+)", function () { if (!app.fonts) throw new Error("app.fonts không có"); return app.fonts.allFonts.length + " họ font"; });
  check("saveFrameToPng (xem frame)", function () { if (typeof comp.saveFrameToPng !== "function") throw new Error("không có (cần AE 2022+)"); return "ok"; });
  check("Output module templates (render)", function () {
    var rq = app.project.renderQueue.items.add(comp), t = rq.outputModule(1).templates, keep = [];
    for (var i = 0; i < t.length; i++) if (/H\\.264|Quality|Lossless|PNG|Alpha/i.test(t[i])) keep.push(t[i]);
    rq.remove(); return keep.join(" | ");
  });
  check("aerender (render nền)", function () {
    var f = $.os.indexOf("Windows") >= 0 ? new File(Folder.appPackage.fsName + "/aerender.exe") : new File(Folder.appPackage.parent.fsName + "/aerender");
    if (!f.exists) throw new Error("không thấy " + f.fsName);
    return f.fsName;
  });
  check("Lệnh Undo (ae_undo)", function () { return "id 16 — không chạy thử tự động để khỏi hoàn tác nhầm; thử bằng ae_undo"; });
  check("Xoá comp tạm", function () { comp.remove(); return "ok"; });
  var ok = 0; for (var k = 0; k < R.length; k++) if (R[k].ok) ok++;
  return { aeVersion: app.version, os: $.os, passed: ok, failed: R.length - ok, results: R };
`,
          { undoName: "Claude: self test" }
        )
      )
  );

  // ---------- 2. Video ref: quét bằng số liệu, xem bằng contact sheet ----------
  /** Import (hoặc dùng lại) footage + tạo comp tạm cho video; trả về JSX mở đầu dùng chung. */
  const refSetupJsx = (file) => `
  var f = new File(${L(file)}), item = null, newItem = false;
  for (var i = 1; i <= app.project.numItems; i++) {
    var it = app.project.item(i);
    try { if (it instanceof FootageItem && it.file && it.file.fsName === f.fsName) { item = it; break; } } catch (e) {}
  }
  if (!item) {
    try { item = app.project.importFile(new ImportOptions(f)); newItem = true; }
    catch (e) { throw new Error("After Effects không mở được file này (định dạng không hỗ trợ?): " + f.name); }
  }
  if (!item.hasVideo) throw new Error("File không có hình.");
  var fps = item.frameRate || 30, dur = item.duration || 5;`;
  const cleanupJsx = (ids) => `
  var ids = ${L(ids)};
  for (var i = app.project.numItems; i >= 1; i--) { var it = app.project.item(i); for (var k = 0; k < ids.length; k++) if (it.id === ids[k]) { it.remove(); break; } }
  return true;`;

  def(
    "ae_reference_frames",
    "Xem video ref: mặc định trả về MỘT ảnh contact sheet (lưới frame kèm nhãn thời gian, ghép ngay trong AE — rẻ hơn nhiều ảnh rời) để so sánh các frame cạnh nhau. Mặc định 12 frame trải đều; dùng start/end + count để xem dày quanh một chuyển động (lấy start/end từ ae_reference_scan), hoặc times. layout 'frames' trả ảnh rời cỡ lớn. keepInProject=false (khi chỉ học) dọn footage/comp tạm; true giữ comp 'REF <tên>' để so sánh bằng ae_compare_reference.",
    {
      path: z.string().describe("đường dẫn file video, cho phép ~"),
      count: z.number().int().min(2).max(24).default(12),
      start: z.number().min(0).optional(),
      end: z.number().min(0).optional(),
      times: z.array(z.number().min(0)).min(1).max(24).optional(),
      layout: z.enum(["sheet", "frames"]).default("sheet"),
      maxSize: z.number().int().min(160).max(1568).optional().describe("sheet: chiều rộng ảnh (mặc định 1568); frames: cạnh dài mỗi ảnh (mặc định 480)"),
      keepInProject: z.boolean().default(true),
    },
    async (a) => {
      const file = expandHome(a.path);
      if (!dryRun && !fs.existsSync(file)) throw new Error(`Không tìm thấy file: ${file}`);
      const tag = `ref-${Date.now()}-${counter++}`;
      const sheet = a.layout === "sheet";
      const r = await runJsx(
        `${refSetupJsx(file)}
  var name = "REF " + item.name, c = null, newComp = false;
  for (var j = 1; j <= app.project.numItems; j++) { var x = app.project.item(j); if (x instanceof CompItem && x.name === name) { c = x; break; } }
  if (!c) { c = app.project.items.addComp(name, item.width, item.height, item.pixelAspect || 1, dur, fps); c.layers.add(item); newComp = true; }
  var times = ${L(a.times || null)};
  if (!times) {
    var s = ${a.start ?? 0}, e = Math.min(${a.end ?? "dur"}, dur - c.frameDuration), n = ${a.count};
    times = [];
    for (var k = 0; k < n; k++) times.push(s + (e - s) * k / (n - 1));
  }
  for (var q = 0; q < times.length; q++) times[q] = Math.max(0, Math.min(times[q], c.duration - c.frameDuration));
  var out = [], ids = [];
  if (newComp && !${L(a.keepInProject)}) ids.push(c.id);
  if (newItem && !${L(a.keepInProject)}) ids.push(item.id);
  ${sheet ? `
  // Contact sheet: lưới các bản footage, mỗi ô dời thời gian để hiện đúng frame cần xem, có nhãn thời gian
  var W = ${a.maxSize ?? 1568}, n2 = times.length, portrait = item.height > item.width;
  var cols = Math.min(n2, portrait ? 6 : 4), rows = Math.ceil(n2 / cols), gap = 4;
  var cw = Math.floor((W - gap * (cols + 1)) / cols), ch = Math.round(cw * item.height / item.width), lab = Math.max(14, Math.round(cw / 14));
  var H = rows * (ch + lab + gap) + gap;
  var sh = app.project.items.addComp("__claude_sheet__", W, H % 2 ? H + 1 : H, 1, 1, fps);
  sh.bgColor = [0.08, 0.08, 0.08];
  for (var m = 0; m < n2; m++) {
    var col = m % cols, row = Math.floor(m / cols), L1 = sh.layers.add(item);
    L1.startTime = -times[m];
    var sc = cw / item.width * 100;
    L1.property("ADBE Transform Group").property("ADBE Scale").setValue([sc, sc]);
    L1.property("ADBE Transform Group").property("ADBE Position").setValue([gap + col * (cw + gap) + cw / 2, gap + row * (ch + lab + gap) + lab + ch / 2]);
    var tl = sh.layers.addText(Math.round(times[m] * 100) / 100 + "s · f" + Math.round(times[m] * fps));
    var td = tl.property("ADBE Text Properties").property("ADBE Text Document"), dv = td.value;
    dv.fontSize = lab * 0.8; dv.fillColor = [0.85, 0.85, 0.85]; dv.applyFill = true; dv.justification = ParagraphJustification.LEFT_JUSTIFY; td.setValue(dv);
    tl.property("ADBE Transform Group").property("ADBE Position").setValue([gap + col * (cw + gap) + 2, gap + row * (ch + lab + gap) + lab * 0.8]);
  }
  var sf = new File(${L(WORK)} + "/${tag}-sheet.png");
  sh.saveFrameToPng(0, sf);
  ids.push(sh.id);
  out.push({ file: sf.fsName, times: times });` : `
  for (var q2 = 0; q2 < times.length; q2++) {
    var ff = new File(${L(WORK)} + "/${tag}-" + q2 + ".png");
    c.saveFrameToPng(times[q2], ff);
    out.push({ time: Math.round(times[q2] * 1000) / 1000, frame: Math.round(times[q2] * fps), file: ff.fsName });
  }`}
  return { comp: c.name, cleanup: ids, width: item.width, height: item.height, fps: fps, duration: dur, frames: out };
`,
        { undoName: "Claude: video ref" }
      );
      if (r && r.dryRun) return text(r);
      const head = { file: path.basename(file), comp: a.keepInProject ? r.comp : undefined, size: [r.width, r.height], fps: r.fps, duration: r.duration };
      const content = [];
      try {
        if (sheet) {
          const t = r.frames[0].times.map((x) => Math.round(x * 100) / 100);
          content.push({ type: "text", text: JSON.stringify({ ...head, sheet: `${t.length} frame, đọc trái→phải, trên→dưới`, times: t }) });
          content.push(await imageBlock(r.frames[0].file, 4096));
        } else {
          content.push({ type: "text", text: JSON.stringify(head) });
          for (const fr of r.frames) {
            content.push({ type: "text", text: `REF ${fr.time}s (frame ${fr.frame})` });
            content.push(await imageBlock(fr.file, a.maxSize ?? 480));
          }
        }
      } finally {
        // dọn sau khi file ảnh đã ghi xong (saveFrameToPng bất đồng bộ); chỉ xoá những gì lần gọi này tạo
        if (r.cleanup.length) await runJsx(cleanupJsx(r.cleanup), { undoName: null });
      }
      return { content };
    }
  );

  def(
    "ae_reference_scan",
    "BƯỚC 1 khi học một video ref: quét toàn bộ video bằng số liệu (không cần xem ảnh) — tìm điểm cắt cảnh, các đoạn có chuyển động, và với mỗi đoạn: thời lượng, nhóm easing (ease-out / ease-in / in-out / linear, đáng tin), cubic-bezier ước lượng (gần đúng). Sau đó dùng ae_reference_frames với start/end quanh từng đoạn để xem chi tiết. Đo tốc độ chung của cả khung hình: chính xác khi mỗi lúc có một chuyển động chính.",
    {
      path: z.string(),
      sampleFps: z.number().min(4).max(60).optional().describe("số frame lấy mẫu mỗi giây; mặc định = fps video, tối đa 30, tự giảm cho video dài"),
      maxFrames: z.number().int().min(20).max(400).default(240),
    },
    async (a) => {
      const file = expandHome(a.path);
      if (!dryRun && !fs.existsSync(file)) throw new Error(`Không tìm thấy file: ${file}`);
      const tag = `scan-${Date.now()}-${counter++}`;
      const r = await runJsx(
        `${refSetupJsx(file)}
  // comp nhỏ (rộng 192px) để lấy mẫu nhanh
  var sw = 192, shh = Math.max(2, Math.round(sw * item.height / item.width / 2) * 2);
  var c = app.project.items.addComp("__claude_scan__", sw, shh, 1, dur, fps), ly = c.layers.add(item);
  var sc = sw / item.width * 100;
  ly.property("ADBE Transform Group").property("ADBE Scale").setValue([sc, sc]);
  ly.property("ADBE Transform Group").property("ADBE Position").setValue([sw / 2, shh / 2]);
  var rate = ${a.sampleFps ?? "Math.min(fps, 30)"};
  if (dur * rate > ${a.maxFrames}) rate = ${a.maxFrames} / dur;
  var dt = 1 / rate, n = Math.floor((dur - c.frameDuration) / dt) + 1, files = [];
  for (var k = 0; k < n; k++) { var ff = new File(${L(WORK)} + "/${tag}-" + k + ".png"); c.saveFrameToPng(k * dt, ff); files.push(ff.fsName); }
  // Scene Edit Detection có sẵn của AE (22.3+): điểm cắt thành marker
  var aeCuts = null;
  try {
    ly.doSceneEditDetection(SceneEditDetectionMode.MARKERS);
    var mk = ly.property("ADBE Marker"); aeCuts = [];
    for (var m = 1; m <= mk.numKeys; m++) aeCuts.push(Math.round(mk.keyTime(m) * 1000) / 1000);
  } catch (e) {}
  var ids = [c.id]; if (newItem) ids.push(item.id);
  return { fps: fps, duration: dur, width: item.width, height: item.height, dt: dt, files: files, aeCuts: aeCuts, cleanup: ids };
`,
        { undoName: null }
      );
      if (r && r.dryRun) return text(r);
      try {
        for (const f of r.files) if (!(await waitForFile(f, 50))) throw new Error("AE không xuất được frame để quét.");
        const res = await analyzeFrames(r.files, r.dt, { step: 1 });
        const cuts = r.aeCuts && r.aeCuts.length ? r.aeCuts : res.cuts;
        const per10 = r.duration > 0 ? Math.round((cuts.length / r.duration) * 10 * 100) / 100 : 0;
        return text({
          file: path.basename(file), duration: r.duration, fps: r.fps, size: [r.width, r.height],
          sampledEvery: Math.round(r.dt * 1000) / 1000, cuts, cutSource: r.aeCuts && r.aeCuts.length ? "AE Scene Edit Detection" : "độ chênh điểm ảnh", cutsPer10s: per10,
          motion: res.segments,
          next: "Xem chi tiết từng đoạn: ae_reference_frames với start/end của đoạn (count 6–8). Lưu kết quả bằng ae_save_reference_study (kèm cutsPer10s).",
        });
      } finally {
        for (const f of r.files) { try { fs.unlinkSync(f); } catch {} }
        await runJsx(cleanupJsx(r.cleanup), { undoName: null });
      }
    }
  );

  const MEDIA = { video: /\.(mp4|mov|m4v|avi|mkv|webm|gif|mxf)$/i, image: /\.(png|jpe?g|webp|tiff?|psd|heic)$/i };
  def(
    "ae_list_media",
    "Liệt kê video (và tuỳ chọn ảnh) trong một thư mục trên máy người dùng, kể cả thư mục con, kèm đánh dấu video nào ĐÃ HỌC (có bài trong references/; file sửa sau khi học thì coi như chưa học). onlyNew=true chỉ trả về video chưa học — dùng khi học tiếp. Chỉ đọc.",
    {
      folder: z.string().describe("đường dẫn thư mục, cho phép ~"),
      types: z.array(z.enum(["video", "image"])).default(["video"]),
      recursive: z.boolean().default(true),
      onlyNew: z.boolean().default(false),
      limit: z.number().int().min(1).max(500).default(200),
    },
    async (a) => {
      const root = expandHome(a.folder);
      if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`Không có thư mục: ${root}`);
      const studied = studiedIndex();
      const out = [];
      let skipped = 0, alreadyStudied = 0;
      const walk = (dir, depth) => {
        let names;
        try { names = fs.readdirSync(dir); } catch { return; }
        for (const n of names.sort()) {
          if (n.startsWith(".")) continue;
          const f = path.join(dir, n);
          let st;
          try { st = fs.statSync(f); } catch { continue; }
          if (st.isDirectory()) { if (a.recursive && depth < 8) walk(f, depth + 1); continue; }
          const kind = a.types.find((t) => MEDIA[t].test(n));
          if (!kind) continue;
          const s = studied.get(f);
          const isStudied = !!s && (s.mtimeMs === undefined || Math.abs(s.mtimeMs - st.mtimeMs) < 1000);
          if (isStudied) alreadyStudied++;
          if (a.onlyNew && isStudied) continue;
          if (out.length >= a.limit) { skipped++; continue; }
          out.push({ path: f, name: n, kind, sizeMB: Math.round((st.size / 1048576) * 10) / 10, modified: st.mtime.toISOString().slice(0, 10), studied: isStudied ? s.title : false });
        }
      };
      walk(root, 0);
      return text({ folder: root, count: out.length, alreadyStudied, notListed: skipped || undefined, files: out });
    }
  );

  const segmentSchema = z.object({
    category: z.enum(Object.keys(CATEGORIES)).describe(Object.entries(CATEGORIES).map(([k, v]) => `${k}=${v}`).join(", ")),
    element: z.string().optional().describe("vd 'tiêu đề 2 dòng', 'logo tròn'"),
    property: z.enum(["position", "scale", "opacity", "rotation", "mask", "blur", "color", "path", "camera", "other"]).optional(),
    duration: z.number().positive().optional().describe("giây"),
    easing: z.union([z.string(), z.array(z.number()).length(4)]).optional().describe("tên (easeOutExpo…) hoặc cubic-bezier"),
    stagger: z.number().min(0).optional().describe("giây lệch giữa các phần tử"),
    distance: z.number().min(0).optional().describe("px di chuyển (theo khung 1920 ngang)"),
    overshoot: z.boolean().optional(),
    measured: z.boolean().optional().describe("true nếu số lấy từ ae_reference_scan, false nếu ước lượng bằng mắt"),
    notes: z.string().optional(),
  });

  def(
    "ae_save_reference_study",
    "Lưu bài học một video ref DẠNG CÓ CẤU TRÚC: mỗi chuyển động là một segment (loại, thuộc tính, thời lượng, easing, lệch, quãng đường, overshoot) + chuyển cảnh, font, màu, nhịp cắt. Lưu references/<tên>.json + .md, rồi TỰ TẠO LẠI hồ sơ style trong ghi chú motion (thống kê qua mọi video: trung vị, tỉ lệ easing, thấy ở bao nhiêu video). Ưu tiên số đo từ ae_reference_scan.",
    {
      video: z.string().describe("đường dẫn video đã phân tích"),
      title: z.string().describe("tên ngắn"),
      summary: z.string().describe("1–3 câu: video này nói lên style gì"),
      segments: z.array(segmentSchema).max(30).default([]),
      transitions: z.array(z.string()).default([]).describe("vd 'cắt thẳng', 'mask wipe ngang', 'zoom blur'"),
      fonts: z.array(z.string()).default([]),
      palette: z.array(z.string()).default([]).describe("mã màu #RRGGBB"),
      cutsPer10s: z.number().min(0).optional(),
      design: z
        .object(Object.fromEntries(Object.entries(DESIGN_FIELDS).map(([k, label]) => [k, z.array(z.string()).max(8).default([]).describe(label)])))
        .partial()
        .default({})
        .describe("design, bố cục, style — mỗi mục vài cụm ngắn CÓ SỐ khi được, để gộp được qua nhiều video. style: 'flat UI tối', 'glassmorphism', '3D clay'; layout: 'bento grid 3 cột', 'chữ giữa + UI nổi dưới', 'lề 120px'; typography: 'sans đậm 140px, chữ thường', 'nhấn 1 từ bằng màu'; color: 'nền tối #0B0B0F + 1 màu nhấn tím', 'glow mềm'; background: 'gradient mesh chuyển chậm'; camera: 'push-in chậm 100→108% trong 3s', 'UI nghiêng 3D xoay nhẹ', 'parallax 3 lớp'; ui: 'cắt UI thành thẻ rời bay vào', 'con trỏ thao tác thật', 'zoom vào nút rồi click'; rhythm: 'mỗi cảnh 1.5–2s', 'cắt theo beat nhạc', 'hook 3s đầu'"),
      analysis: z.string().optional().describe("markdown chi tiết thêm (không bắt buộc)"),
      tags: z.array(z.string()).default([]),
    },
    async (a) => {
      const dir = referencesDir();
      fs.mkdirSync(dir, { recursive: true });
      const video = expandHome(a.video);
      // học lại cùng một video thì ghi đè bài cũ, không tạo bản trùng
      const old = readStudies().find((s) => s.video === video);
      let slug = old ? path.basename(old.file, ".json") : recipeSlug(a.title);
      if (!old) { let n = 2; const base = slug; while (fs.existsSync(path.join(dir, slug + ".json"))) slug = `${base}-${n++}`; }
      let st = null;
      try { st = fs.statSync(video); } catch {}
      const study = {
        title: a.title, video, videoSize: st ? st.size : undefined, videoMtimeMs: st ? st.mtimeMs : undefined, studiedAt: new Date().toISOString(),
        summary: a.summary, segments: a.segments, transitions: a.transitions, fonts: a.fonts, palette: a.palette, cutsPer10s: a.cutsPer10s, design: a.design, tags: a.tags,
      };
      fs.writeFileSync(path.join(dir, slug + ".json"), JSON.stringify(study, null, 2));
      const segLines = a.segments.map((s) => `- **${CATEGORIES[s.category]}**${s.element ? ` (${s.element})` : ""}: ${[s.property, s.duration && `${s.duration}s`, s.easing && (Array.isArray(s.easing) ? `cubic-bezier(${s.easing.join(",")})` : s.easing), s.stagger && `lệch ${s.stagger}s`, s.distance && `${s.distance}px`, s.overshoot && "overshoot", s.measured ? "đo bằng số liệu" : "ước lượng"].filter(Boolean).join(", ")}${s.notes ? ` — ${s.notes}` : ""}`);
      fs.writeFileSync(path.join(dir, slug + ".md"), [`# ${a.title}`, "", `- Video: ${video}`, `- Ngày học: ${study.studiedAt.slice(0, 10)}`, "", a.summary, "", ...((d) => (d.length ? ["## Design & bố cục", ...d, ""] : []))(Object.entries(DESIGN_FIELDS).filter(([k]) => a.design[k] && a.design[k].length).map(([k, label]) => `- **${label}:** ${a.design[k].join("; ")}`)), "## Chuyển động", ...segLines, "", a.transitions.length ? `Chuyển cảnh: ${a.transitions.join(", ")}` : "", a.analysis ? `\n${a.analysis.trim()}` : "", ""].join("\n"));
      const profile = rebuildProfile();
      return text({ saved: path.join(dir, slug + ".json"), replacedEarlierStudy: !!old, profile: { videos: profile.videos, categories: profile.categories.map((c) => `${c.label}: ${c.segments} đoạn / ${c.videos} video`) } });
    }
  );

  def(
    "ae_compare_reference",
    "So sánh comp đang dựng với comp REF (tạo bởi ae_reference_frames) ở cùng thời điểm: trả về từng cặp ảnh REF / ĐANG DỰNG để chỉnh cho giống. refOffset dời thời gian bên REF nếu hai bên không bắt đầu cùng lúc.",
    {
      comp: compArg,
      reference: z.string().optional().describe("tên comp REF; bỏ trống = comp đầu tiên có tên bắt đầu bằng 'REF '"),
      times: z.array(z.number().min(0)).min(1).max(8).optional(),
      count: z.number().int().min(2).max(8).default(4),
      refOffset: z.number().default(0),
      maxSize: z.number().int().min(160).max(1280).default(400),
    },
    async (a) => {
      const tag = `cmp-${Date.now()}-${counter++}`;
      const r = await runJsx(
        `
  var c = findComp(${L(a.comp)}), ref = null, rn = ${L(a.reference || null)};
  for (var i = 1; i <= app.project.numItems; i++) {
    var it = app.project.item(i);
    if (it instanceof CompItem && (rn ? it.name === rn : it.name.indexOf("REF ") === 0)) { ref = it; break; }
  }
  if (!ref) throw new Error(rn ? "Không có comp REF: " + rn : "Chưa có comp REF nào. Gọi ae_reference_frames trước.");
  if (ref === c) throw new Error("comp và reference đang là cùng một comp.");
  var times = ${L(a.times || null)};
  if (!times) {
    times = []; var e = Math.min(c.duration, ref.duration - ${a.refOffset}) - c.frameDuration;
    for (var k = 0; k < ${a.count}; k++) times.push(e * k / (${a.count} - 1));
  }
  var out = [];
  for (var q = 0; q < times.length; q++) {
    var t = Math.max(0, Math.min(times[q], c.duration - c.frameDuration));
    var tr = Math.max(0, Math.min(times[q] + ${a.refOffset}, ref.duration - ref.frameDuration));
    var f1 = new File(${L(WORK)} + "/${tag}-r" + q + ".png"), f2 = new File(${L(WORK)} + "/${tag}-o" + q + ".png");
    ref.saveFrameToPng(tr, f1); c.saveFrameToPng(t, f2);
    out.push({ time: Math.round(t * 1000) / 1000, refTime: Math.round(tr * 1000) / 1000, ref: f1.fsName, ours: f2.fsName });
  }
  return { comp: c.name, reference: ref.name, pairs: out };
`,
        READ
      );
      if (r && r.dryRun) return text(r);
      const content = [{ type: "text", text: `So sánh "${r.reference}" (REF) với "${r.comp}" (ĐANG DỰNG)` }];
      for (const p of r.pairs) {
        content.push({ type: "text", text: `REF ${p.refTime}s` }, await imageBlock(p.ref, a.maxSize));
        content.push({ type: "text", text: `ĐANG DỰNG ${p.time}s` }, await imageBlock(p.ours, a.maxSize));
      }
      return { content };
    }
  );

  // ---------- 3. Thư viện công thức animation ----------
  /** Lưu animation của các layer thành công thức; dùng bởi ae_library_save và ae_learn_animation. */
  async function saveRecipe(a) {
      const dir = recipeDir(a.name);
      if (!dryRun && fs.existsSync(path.join(dir, "recipe.json")) && !a.overwrite) {
        throw new Error(`Đã có công thức "${a.name}". Truyền overwrite: true để ghi đè.`);
      }
      const data = await runJsx(
        `
  var c = findComp(${L(a.comp)}), refs = ${L(a.layers)}, ls = [], t0 = 1e9;
  for (var i = 0; i < refs.length; i++) { var l = findLayer(c, refs[i]); ls.push(l); if (l.inPoint < t0) t0 = l.inPoint; }
  function ser(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === "number" || v instanceof Array) return v;
    if (v instanceof Shape) return { shape: true, v: v.vertices, i: v.inTangents, o: v.outTangents, c: v.closed };
    return null; // TextDocument, marker… không lưu
  }
  function eases(arr) { var o = []; for (var i = 0; i < arr.length; i++) o.push([arr[i].speed, arr[i].influence]); return o; }
  var out = [], maxT = 0;
  for (var n = 0; n < ls.length; n++) {
    var l = ls[n], props = [], fxs = [];
    __walkProps(l, function (p) {
      var hasK = p.numKeys > 0, hasE = __hasExpr(p);
      if (!hasK && !hasE) return;
      var e = { path: propPathOf(p), name: p.name, keys: [] };
      for (var k = 1; k <= p.numKeys; k++) {
        var d = __keyData(p, k), sv = ser(d.value);
        if (sv === null) { e.skippedValues = true; continue; }
        var kd = { t: d.time - t0, v: sv, it: __interpName(d.inType), ot: __interpName(d.outType), ie: eases(d.inEase), oe: eases(d.outEase) };
        if (d.inTan) { kd.tin = d.inTan; kd.tout = d.outTan; }
        if (d.tContinuous) kd.tc = true;
        e.keys.push(kd);
        if (d.time - t0 > maxT) maxT = d.time - t0;
      }
      if (hasE) e.expression = p.expression;
      props.push(e);
    });
    var parade = l.property("ADBE Effect Parade");
    if (${L(a.includeEffects)} && parade) {
      for (var f = 1; f <= parade.numProperties; f++) {
        var fx = parade.property(f), params = [];
        for (var q = 1; q <= fx.numProperties; q++) {
          try { var pp = fx.property(q); if (pp.propertyType === PropertyType.PROPERTY && pp.numKeys === 0) { var sv2 = ser(pp.value); if (sv2 !== null) params.push([q, sv2]); } } catch (e) {}
        }
        fxs.push({ name: fx.name, matchName: fx.matchName, params: params });
      }
    }
    out.push({ name: l.name, type: l.matchName, offset: l.inPoint - t0, duration: l.outPoint - l.inPoint, threeD: !!l.threeDLayer, props: props, effects: fxs });
  }
  return { fps: c.frameRate, comp: c.name, width: c.width, height: c.height, duration: maxT, layers: out };
`,
        READ
      );
      if (data && data.dryRun) return { dryRun: true, recipe: { name: a.name, layers: [] } };
      const recipe = {
        name: a.name, description: a.description, tags: a.tags, savedAt: new Date().toISOString(),
        source: { comp: data.comp, size: [data.width, data.height], fps: data.fps }, duration: data.duration, layers: data.layers,
        reference: a.reference ? { ...a.reference, video: expandHome(a.reference.video) } : undefined,
      };
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "recipe.json"), JSON.stringify(recipe, null, 2));
      if (a.notes) fs.writeFileSync(path.join(dir, "notes.md"), a.notes);
      const keys = data.layers.reduce((s, l) => s + l.props.reduce((t, p) => t + p.keys.length, 0), 0);
      return { saved: a.name, folder: dir, layers: data.layers.length, keyframes: keys, duration: data.duration, recipe };
  }

  def(
    "ae_library_save",
    "Lưu animation của một hoặc nhiều layer thành công thức trong thư viện (~/Documents/AE Claude/library): keyframe thật kèm easing, expression, effect và mô tả. Dùng lại ở mọi project/cuộc trò chuyện bằng ae_library_apply. Lưu cả mô tả bằng lời (nhịp, cảm giác, nguồn ref) vào `notes`.",
    {
      name: z.string().min(1),
      comp: compArg,
      layers: layerList,
      description: z.string().default(""),
      tags: z.array(z.string()).default([]),
      notes: z.string().optional().describe("markdown: phân tích ref, cách dùng"),
      reference: z.object({ video: z.string(), start: z.number().optional(), end: z.number().optional() }).optional().describe("video ref mà công thức này dựng lại (sau khi so khớp bằng ae_compare_reference)"),
      includeEffects: z.boolean().default(true),
      overwrite: z.boolean().default(false),
    },
    async (a) => {
      const r = await saveRecipe(a);
      delete r.recipe;
      return text(r);
    }
  );

  def(
    "ae_learn_animation",
    "HỌC cách người dùng tự animate: đọc keyframe thật của các layer (mặc định: layer đang chọn trong timeline), phân tích thời lượng, quãng đường, đường cong easing (cubic-bezier + tên gần nhất), độ lệch giữa các layer; LƯU thành công thức trong thư viện (dùng lại bằng ae_library_apply ở mọi project) và GHI một dòng tóm tắt vào ghi chú motion. Dùng khi người dùng nói 'học cái này', 'nhớ cách mình animate', 'lưu lại animation này'.",
    {
      comp: compArg,
      layers: layerList.optional().describe("bỏ trống = các layer đang chọn"),
      name: z.string().optional().describe("tên công thức; bỏ trống = đặt theo tên layer"),
      description: z.string().default(""),
      tags: z.array(z.string()).default([]),
      notes: z.string().optional().describe("nhận xét thêm bằng lời (cảm giác, khi nào dùng) để lưu kèm"),
      addToMotionNotes: z.boolean().default(true),
    },
    async (a) => {
      let refs = a.layers;
      let compName = a.comp;
      if (!refs) {
        const sel = await runJsx(
          `
  var c = findComp(${L(a.comp)}), out = [];
  for (var i = 0; i < c.selectedLayers.length; i++) out.push(c.selectedLayers[i].index);
  return { comp: c.name, layers: out };
`,
          READ
        );
        if (sel && sel.dryRun) refs = [1];
        else {
          if (!sel.layers.length) throw new Error("Chưa chọn layer nào. Chọn các layer đã animate trong timeline, hoặc truyền layers.");
          refs = sel.layers;
          compName = sel.comp;
        }
      }
      // tên mặc định theo layer; tránh ghi đè công thức cũ
      let name = a.name;
      if (!name) {
        const first = typeof refs[0] === "string" ? refs[0] : `layer ${refs[0]}`;
        name = `Học từ ${first}${refs.length > 1 ? ` +${refs.length - 1}` : ""}`;
      }
      if (!dryRun) {
        let n = 2, base = name;
        while (fs.existsSync(path.join(recipeDir(name), "recipe.json"))) name = `${base} (${n++})`;
      }
      const saved = await saveRecipe({ name, comp: compName, layers: refs, description: a.description, tags: ["học từ người dùng", ...a.tags], includeEffects: true, overwrite: false });
      if (saved.dryRun) return text(saved);
      if (!saved.keyframes) {
        fs.rmSync(saved.folder, { recursive: true, force: true });
        throw new Error("Các layer này chưa có keyframe hoặc expression nào để học.");
      }
      const analysis = analyzeRecipe(saved.recipe);
      const md = [`# ${name}`, "", a.description || "", "## Phân tích (tự động)", ...analysis.lines.map((l) => `- ${l}`), "", a.notes ? `## Nhận xét\n${a.notes}` : "", "", `Áp lại: ae_library_apply "${name}"`].join("\n");
      fs.writeFileSync(path.join(saved.folder, "notes.md"), md);
      let noteLine = null;
      if (a.addToMotionNotes) {
        const day = new Date().toISOString().slice(0, 10);
        const ease = analysis.easings.length ? ` Easing: ${analysis.easings.join(", ")}.` : "";
        const st = analysis.stagger ? ` Lệch ${analysis.stagger}s giữa các layer.` : "";
        noteLine = `- [${day}] Đã học "${name}" (${analysis.total}s).${ease}${st}${a.notes ? " " + a.notes : ""} Dùng lại: ae_library_apply "${name}".`;
        writeNotes(appendToSection(readNotes(), SECTION.learned, noteLine));
      }
      return text({ learned: name, folder: saved.folder, keyframes: saved.keyframes, analysis: analysis.lines, easings: analysis.easings, stagger: analysis.stagger, addedToMotionNotes: noteLine });
    }
  );

  def(
    "ae_library_list",
    "Xem các công thức animation trong thư viện (tên, mô tả, tag). Truyền name để xem chi tiết một công thức kèm ghi chú.",
    { query: z.string().default(""), name: z.string().optional() },
    async (a) => {
      if (a.name) {
        const r = readRecipe(a.name);
        const notesFile = path.join(recipeDir(r.name), "notes.md");
        return text({
          name: r.name, description: r.description, tags: r.tags, duration: r.duration, source: r.source,
          layers: r.layers.map((l) => ({ name: l.name, type: l.type, offset: l.offset, effects: l.effects.map((e) => e.name), animated: l.props.map((p) => `${p.path.join(" > ")} (${p.keys.length} key${p.expression ? ", expression" : ""})`) })),
          notes: fs.existsSync(notesFile) ? fs.readFileSync(notesFile, "utf8") : null,
        });
      }
      return text({ library: libraryDir(), recipes: listRecipes(a.query) });
    }
  );

  def(
    "ae_library_apply",
    "Áp công thức từ thư viện lên layer. Công thức một layer: áp cho từng layer đích (có stagger). Công thức nhiều layer: layer thứ i của công thức → layer đích thứ i, giữ độ lệch thời gian giữa chúng. Position được áp tương đối quanh vị trí hiện tại của layer đích (relative) để dùng được ở bố cục khác. timeScale > 1 chậm hơn.",
    {
      name: z.string(),
      comp: compArg,
      layers: layerList,
      start: z.number().optional().describe("giây; mặc định in point của layer đích đầu tiên"),
      timeScale: z.number().positive().default(1),
      stagger: z.number().min(0).default(0),
      relative: z.boolean().default(true),
      includeEffects: z.boolean().default(true),
      includeExpressions: z.boolean().default(true),
      replace: z.boolean().default(true),
    },
    async (a) => {
      const recipe = dryRun ? { name: a.name, layers: [{ name: "x", offset: 0, props: [], effects: [] }] } : readRecipe(a.name);
      return text(
        await runJsx(
          `
  var c = findComp(${L(a.comp)}), R = ${L(recipe)}, refs = ${L(a.layers)}, out = [];
  var single = R.layers.length === 1, ts = ${a.timeScale};
  function toVal(v) {
    if (v && v.shape) { var s = new Shape(); s.vertices = v.v; s.inTangents = v.i; s.outTangents = v.o; s.closed = v.c; return s; }
    return v;
  }
  function interp(n) { return n === "linear" ? KeyframeInterpolationType.LINEAR : n === "hold" ? KeyframeInterpolationType.HOLD : KeyframeInterpolationType.BEZIER; }
  function mkEase(arr) { var o = []; for (var i = 0; i < arr.length; i++) o.push(new KeyframeEase(arr[i][0] / ts, arr[i][1])); return o; }
  var first = findLayer(c, refs[0]);
  var base = ${a.start !== undefined ? a.start : "first.inPoint"};
  for (var n = 0; n < refs.length; n++) {
    var tl = findLayer(c, refs[n]), rl = single ? R.layers[0] : R.layers[n];
    if (!rl) break;
    var b = single ? base + n * ${a.stagger} : base, done = [], skipped = [];
    if (${L(a.includeEffects)}) {
      var dp = tl.property("ADBE Effect Parade");
      for (var e = 0; dp && e < rl.effects.length; e++) {
        var ef = rl.effects[e];
        if (dp.property(ef.name) || !dp.canAddProperty(ef.matchName)) continue;
        var nf = dp.addProperty(ef.matchName), ni = nf.propertyIndex;
        nf = tl.property("ADBE Effect Parade").property(ni); nf.name = ef.name;
        for (var q = 0; q < ef.params.length; q++) { try { nf.property(ef.params[q][0]).setValue(toVal(ef.params[q][1])); } catch (e2) {} }
      }
    }
    for (var i = 0; i < rl.props.length; i++) {
      var rp = rl.props[i], p;
      try { p = findProp(tl, rp.path); } catch (e3) { skipped.push(rp.path.join(" > ")); continue; }
      var isPos = rp.path[rp.path.length - 1] === "ADBE Position" || rp.path[rp.path.length - 1] === "ADBE Anchor Point" && tl.matchName === "ADBE Camera Layer";
      var delta = null;
      if (${L(a.relative)} && isPos && rp.keys.length && rp.keys[0].v instanceof Array) {
        var cur = p.numKeys ? p.valueAtTime(b, true) : p.value, f0 = rp.keys[0].v;
        delta = []; for (var d = 0; d < cur.length; d++) delta.push(cur[d] - (f0[d] || 0));
      }
      if (rp.keys.length) {
        if (${L(a.replace)}) while (p.numKeys > 0) p.removeKey(1);
        for (var k = 0; k < rp.keys.length; k++) {
          var kd = rp.keys[k], v = toVal(kd.v);
          if (delta) { v = v.slice(0); for (var dd = 0; dd < delta.length && dd < v.length; dd++) v[dd] += delta[dd]; }
          var idx = p.addKey(b + (rl.offset + kd.t) * ts);
          try { p.setValueAtKey(idx, v); } catch (e4) { if (v instanceof Array && v.length === 3) p.setValueAtKey(idx, [v[0], v[1]]); else throw e4; }
          try { p.setTemporalEaseAtKey(idx, mkEase(kd.ie), mkEase(kd.oe)); } catch (e5) {}
          try { p.setInterpolationTypeAtKey(idx, interp(kd.it), interp(kd.ot)); } catch (e6) {}
          if (kd.tin) { try { p.setSpatialTangentsAtKey(idx, kd.tin, kd.tout); } catch (e7) {} }
          if (kd.tc) { try { p.setTemporalContinuousAtKey(idx, true); } catch (e8) {} }
        }
      }
      if (${L(a.includeExpressions)} && rp.expression) p.expression = rp.expression;
      done.push(rp.name);
    }
    out.push({ layer: tl.name, from: rl.name, start: Math.round(b * 1000) / 1000, applied: done, skipped: skipped });
  }
  return { recipe: R.name, layers: out };
`,
          { undoName: `Claude: công thức ${a.name}` }
        )
      );
    }
  );

  // ---------- 4. Ghi chú motion của người dùng ----------
  def(
    "ae_motion_notes",
    `Đọc hoặc ghi ghi chú motion của người dùng (~/Documents/AE Claude/motion-notes.md). Gồm các mục: "${SECTION.rules}" (người dùng viết — ưu tiên cao nhất), "Hồ sơ style" (tự động từ video ref), "${SECTION.edits}", "${SECTION.learned}". Khi người dùng nói "nhớ là…", "lần sau luôn…" về motion: append — dòng được thêm vào mục quy tắc. replace thay toàn bộ file (chỉ khi người dùng yêu cầu).`,
    { action: z.enum(["read", "append", "replace"]).default("read"), text: z.string().optional() },
    async (a) => {
      if (a.action === "read") return text({ file: notesPath(), notes: readNotes() });
      if (!a.text) throw new Error("Thiếu text.");
      const cur = readNotes();
      if (a.action === "replace") writeNotes(a.text);
      else writeNotes(appendToSection(cur, rulesTitle(cur), a.text.trim().startsWith("-") ? a.text.trim() : `- ${a.text.trim()}`));
      return text({ file: notesPath(), saved: true });
    }
  );

  // Mục tự tạo lại từ dữ liệu (không viết gọn tay: lần học sau sẽ ghi đè)
  const AUTO_SECTIONS = [SECTION.profile, SECTION.edits];
  const sectionsOf = (txt) => {
    const out = [];
    const re = /^## (.+?)\s*$/gm;
    let m;
    const heads = [];
    while ((m = re.exec(txt))) heads.push({ title: m[1], at: m.index, end: m.index + m[0].length });
    heads.forEach((h, i) => out.push({ title: h.title, text: txt.slice(h.end, i + 1 < heads.length ? heads[i + 1].at : txt.length).trim() }));
    return out;
  };
  def(
    "ae_notes_compact",
    "Xem lại và VIẾT GỌN mọi ghi chú của người dùng (để tốn ít token mỗi lượt): ghi chú motion (các mục người dùng / đã học; bỏ qua mục tự động) + kiến thức người dùng thêm (knowledge/*.md). collect: đọc tất cả kèm số ký tự. apply: ghi bản đã viết gọn (sections: [{title, text}] cho ghi chú motion, knowledge: [{topic, text}]); TỰ SAO LƯU bản cũ vào backups/ trước khi ghi. Quy tắc khi viết gọn: không bỏ quy tắc nào của người dùng, gộp ý trùng, giữ mọi con số, câu ngắn dạng gạch đầu dòng; ý mâu thuẫn thì hỏi người dùng trước, đừng tự chọn.",
    {
      action: z.enum(["collect", "apply"]).default("collect"),
      sections: z.array(z.object({ title: z.string(), text: z.string() })).default([]),
      knowledge: z.array(z.object({ topic: z.string(), text: z.string() })).default([]),
    },
    async (a) => {
      const kdir = knowledgeDir();
      const kfiles = fs.existsSync(kdir) ? fs.readdirSync(kdir).filter((f) => f.endsWith(".md")) : [];
      const notes = readNotes();
      if (a.action === "collect") {
        const secs = sectionsOf(notes).map((x) => ({ ...x, auto: AUTO_SECTIONS.includes(x.title), chars: x.text.length }));
        const know = kfiles.map((f) => { const t = fs.readFileSync(path.join(kdir, f), "utf8"); return { topic: f.replace(/\.md$/, ""), chars: t.length, text: t }; });
        return text({
          motionNotes: secs.map((x) => (x.auto ? { title: x.title, auto: true, chars: x.chars, note: "tự tạo lại — không viết gọn" } : x)),
          knowledge: know,
          totalChars: notes.length + know.reduce((n, k) => n + k.chars, 0),
          next: "Viết gọn từng mục (không bỏ quy tắc, giữ số liệu, gộp trùng; mâu thuẫn → hỏi người dùng), cho người dùng xem trước bản gọn, rồi gọi action apply.",
        });
      }
      if (!a.sections.length && !a.knowledge.length) throw new Error("apply cần sections hoặc knowledge.");
      const bad = a.sections.filter((x) => AUTO_SECTIONS.includes(x.title));
      if (bad.length) throw new Error(`Không viết gọn mục tự động: ${bad.map((x) => x.title).join(", ")}.`);
      // sao lưu trước khi ghi
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const bdir = path.join(dataDir(), "backups", stamp);
      fs.mkdirSync(path.join(bdir, "knowledge"), { recursive: true });
      fs.writeFileSync(path.join(bdir, "motion-notes.md"), notes);
      for (const f of kfiles) fs.copyFileSync(path.join(kdir, f), path.join(bdir, "knowledge", f));
      let next = notes;
      for (const sec of a.sections) next = setSection(next, sec.title, sec.text);
      writeNotes(next);
      fs.mkdirSync(kdir, { recursive: true });
      const kOut = [];
      for (const k of a.knowledge) {
        const f = path.join(kdir, recipeSlug(k.topic) + ".md");
        const before = fs.existsSync(f) ? fs.readFileSync(f, "utf8").length : 0;
        fs.writeFileSync(f, k.text.trim() + "\n");
        kOut.push({ topic: k.topic, before, after: k.text.trim().length + 1 });
      }
      return text({ backup: bdir, motionNotes: { before: notes.length, after: next.length }, knowledge: kOut });
    }
  );

  def(
    "ae_style_profile",
    "Hồ sơ style tổng hợp từ mọi video ref đã học. show: xem hồ sơ (truyền category để xem chi tiết một loại kèm số đo của từng video — gọi trước khi làm loại việc đó, vd lower_third). rebuild: tính lại và ghi vào ghi chú motion. confirm: ghi điều người dùng xác nhận/sửa khi duyệt hồ sơ vào mục quy tắc (ưu tiên hơn hồ sơ tự động).",
    {
      action: z.enum(["show", "rebuild", "confirm"]).default("show"),
      category: z.enum(Object.keys(CATEGORIES)).optional(),
      text: z.string().optional().describe("confirm: điều người dùng xác nhận hoặc sửa, viết thành quy tắc có số đo"),
    },
    async (a) => {
      if (a.action === "confirm") {
        if (!a.text) throw new Error("Thiếu text.");
        const cur = readNotes();
        writeNotes(appendToSection(cur, rulesTitle(cur), `- ${a.text.trim().replace(/^-\s*/, "")} (đã xác nhận ${new Date().toISOString().slice(0, 10)})`));
        return text({ saved: true, section: rulesTitle(cur) });
      }
      const studies = readStudies();
      const profile = a.action === "rebuild" ? rebuildProfile() : buildProfile(studies);
      if (!a.category) return text({ videos: profile.videos, profile: renderProfile(profile), rebuilt: a.action === "rebuild" });
      const cat = profile.categories.find((c) => c.key === a.category);
      const examples = studies.flatMap((s) => (s.segments || []).filter((g) => g.category === a.category).map((g) => ({ video: s.title, ...g })));
      return text({ category: CATEGORIES[a.category], summary: cat || "chưa có dữ liệu cho loại này", examples: examples.slice(0, 20) });
    }
  );

  // ---------- Học từ các lần người dùng sửa animation của Claude ----------
  const editsDir = () => path.join(path.dirname(notesPath()), "edits");
  def(
    "ae_snapshot_animation",
    "Chụp lại keyframe của các layer Claude VỪA animate (gọi sau khi làm xong một animation cho người dùng). Lần sau, ae_learn_from_edits so sánh với bản người dùng đã chỉnh để học thói quen sửa của họ.",
    { comp: compArg, layers: layerList },
    async (a) => {
      const data = await runJsx(snapshotJsx(a.comp, a.layers), READ);
      if (data && data.dryRun) return text(data);
      fs.mkdirSync(editsDir(), { recursive: true });
      const id = `${Date.now()}-${counter++}`;
      fs.writeFileSync(path.join(editsDir(), id + ".json"), JSON.stringify({ id, takenAt: new Date().toISOString(), ...data }));
      return text({ snapshot: id, layers: data.layers.length, props: data.layers.reduce((n, l) => n + l.props.length, 0) });
    }
  );

  def(
    "ae_learn_from_edits",
    "So sánh animation Claude đã làm (ảnh chụp từ ae_snapshot_animation) với bản hiện tại sau khi người dùng tự chỉnh: phát hiện kéo dài/rút ngắn thời lượng, đổi easing, đổi biên độ; ghi vào mục 'Bạn hay chỉnh' của ghi chú motion để lần sau làm đúng ý ngay. Chỉ xét ảnh chụp của project đang mở; ảnh chụp đã học được cập nhật theo bản của người dùng (không đếm trùng).",
    { quiet: z.boolean().default(false).describe("true: không báo gì nếu không có thay đổi") },
    async (a) => {
      const dir = editsDir();
      const snaps = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))) : [];
      if (!snaps.length) return text(a.quiet ? { changes: [] } : { changes: [], note: "Chưa có ảnh chụp nào (ae_snapshot_animation)." });
      const proj = await runJsx(`return app.project.file ? app.project.file.fsName : null;`, READ);
      if (proj && proj.dryRun) return text(proj);
      const mine = snaps.filter((s) => s.project === proj);
      const found = [];
      for (const snap of mine) {
        let now;
        try { now = await runJsx(snapshotJsx(snap.comp, snap.layers.map((l) => l.index)), READ); } catch { continue; } // comp/layer đã bị xoá
        const changes = compareSnapshots(snap, now);
        if (changes.length) {
          found.push(...changes);
          fs.writeFileSync(path.join(dir, snap.id + ".json"), JSON.stringify({ ...snap, layers: now.layers, takenAt: new Date().toISOString() }));
        }
      }
      if (found.length) {
        const log = [...readEditsLog(), ...found.map((c) => ({ ...c, at: new Date().toISOString() }))];
        fs.writeFileSync(editsLogPath(), JSON.stringify(log, null, 1));
        writeNotes(setSection(readNotes(), SECTION.edits, renderEdits(log)));
      }
      return text({ changes: found.map((c) => c.text), checkedSnapshots: mine.length });
    }
  );

  // ---------- 5. Animate chữ theo ký tự / từ / dòng ----------
  const TEXT_PRESETS = {
    fade: [["ADBE Text Opacity", 0]],
    rise: [["ADBE Text Position 3D", "D"], ["ADBE Text Opacity", 0]],
    drop: [["ADBE Text Position 3D", "-D"], ["ADBE Text Opacity", 0]],
    slide: [["ADBE Text Position 3D", "X"], ["ADBE Text Opacity", 0]],
    scale: [["ADBE Text Scale 3D", [0, 0, 100]], ["ADBE Text Opacity", 0]],
    pop: [["ADBE Text Scale 3D", [0, 0, 100]], ["ADBE Text Opacity", 0]],
    blur: [["ADBE Text Blur", [30, 30]], ["ADBE Text Opacity", 0]],
    rotate: [["ADBE Text Rotation", -45], ["ADBE Text Position 3D", "D2"], ["ADBE Text Opacity", 0]],
  };
  def(
    "ae_text_animate",
    "Animate chữ theo từng ký tự / từ / dòng bằng text animator: fade, rise, drop, slide, scale, pop (overshoot), blur, rotate. order: forward (trái→phải), reverse, center (từ giữa ra), random. stagger = độ lệch giữa các đơn vị (giây). method keyframes (mặc định, sạch & sửa được trên timeline): Range Selector dạng Ramp, KEYFRAME Offset có đường cong; expression: Expression Selector, đường cong chính xác cho từng ký tự (dùng cho center, hoặc khi cần pop có overshoot từng ký tự). Mỗi lần gọi thêm một animator tên 'Claude Text …'.",
    {
      comp: compArg,
      layers: layerList,
      preset: z.enum(Object.keys(TEXT_PRESETS)),
      by: z.enum(["characters", "words", "lines"]).default("characters"),
      order: z.enum(["forward", "reverse", "center", "random"]).default("forward"),
      mode: z.enum(["in", "out"]).default("in"),
      start: z.number().optional().describe("giây; in: mặc định in point; out: out point − tổng thời lượng"),
      duration: z.number().positive().default(0.5).describe("thời lượng của mỗi đơn vị"),
      stagger: z.number().min(0).optional().describe("giây; mặc định 0.03 ký tự, 0.08 từ, 0.15 dòng"),
      distance: z.number().default(40),
      curve: curveArg,
      method: z.enum(["keyframes", "expression"]).default("keyframes"),
    },
    async (a) => {
      // overshoot từng ký tự (pop) và thứ tự từ giữa ra chỉ làm được bằng expression
      const useKeys = a.method === "keyframes" && a.order !== "center" && a.preset !== "pop";
      const curveName = a.curve ?? (a.preset === "pop" ? (a.mode === "in" ? "easeOutBack" : "easeInBack") : a.mode === "in" ? "easeOutCubic" : "easeInCubic");
      const c = resolveCurve(curveName);
      const st = a.stagger ?? { characters: 0.03, words: 0.08, lines: 0.15 }[a.by];
      const basedOn = { characters: 2, words: 3, lines: 4 }[a.by];
      const orderExpr = {
        forward: "textIndex - 1",
        reverse: "textTotal - textIndex",
        center: "Math.abs(textIndex - (textTotal + 1) / 2)",
        random: "(seedRandom(textIndex, true), Math.floor(random(0, textTotal)))",
      }[a.order];
      const props = TEXT_PRESETS[a.preset].map(([m, v]) => [
        m,
        v === "D" ? [0, a.distance, 0] : v === "-D" ? [0, -a.distance, 0] : v === "X" ? [a.distance, 0, 0] : v === "D2" ? [0, a.distance / 2, 0] : v,
      ]);
      return text(
        await runJsx(
          `
  var c = findComp(${L(a.comp)}), refs = ${L(a.layers)}, out = [], props = ${L(props)};
  for (var n = 0; n < refs.length; n++) {
    var l = findLayer(c, refs[n]), tp = l.property("ADBE Text Properties");
    if (!tp) throw new Error("'" + l.name + "' không phải text layer.");
    var txt = tp.property("ADBE Text Document").value.text, units;
    if (${basedOn} === 2) units = txt.replace(/\\s/g, "").length;
    else if (${basedOn} === 3) units = txt.replace(/^\\s+|\\s+$/g, "").split(/\\s+/).length;
    else units = txt.split(/\\r|\\n/).length;
    var maxK = ${L(a.order)} === "center" ? (units - 1) / 2 : units - 1, total = maxK * ${st} + ${a.duration};
    var t0 = ${a.start !== undefined ? a.start : `${L(a.mode)} === "in" ? l.inPoint : l.outPoint - total`};
    tp.property("ADBE Text Animators").addProperty("ADBE Text Animator");
    var anims = l.property("ADBE Text Properties").property("ADBE Text Animators"), ai = anims.numProperties;
    anims.property(ai).name = "Claude Text " + ${L(`${a.preset} ${a.mode}`)};
    for (var i = 0; i < props.length; i++) anims.property(ai).property("ADBE Text Animator Properties").addProperty(props[i][0]);
    var ap = l.property("ADBE Text Properties").property("ADBE Text Animators").property(ai).property("ADBE Text Animator Properties");
    for (var j = 0; j < props.length; j++) {
      var pr = ap.property(props[j][0]), v = props[j][1];
      try { pr.setValue(v); } catch (e) { if (v instanceof Array) pr.setValue(v.length === 3 ? [v[0], v[1]] : [v[0], v[1], 0]); else throw e; }
    }
    var method = "expression";
    if (${L(useKeys)}) {
      // Range Selector dạng ramp, keyframe Offset: mỗi đơn vị chuyển trạng thái khi dải ramp quét qua
      l.property("ADBE Text Properties").property("ADBE Text Animators").property(ai).property("ADBE Text Selectors").addProperty("ADBE Text Selector");
      var rs = l.property("ADBE Text Properties").property("ADBE Text Animators").property(ai).property("ADBE Text Selectors").property(1);
      var adv = rs.property("ADBE Text Range Advanced");
      adv.property("ADBE Text Range Units").setValue(1);
      adv.property("ADBE Text Range Type2").setValue(${basedOn});
      if (${L(a.order)} === "random") adv.property("ADBE Text Randomize Order").setValue(1);
      // in: ẩn → hiện; xuôi = Ramp Up quét -w → 100; ngược = Ramp Down quét 100 → -w; out thì đổi dạng ramp
      var fwd = ${L(a.order)} !== "reverse", isIn = ${L(a.mode)} === "in";
      var shape = (fwd === isIn) ? 2 : 3;
      adv.property("ADBE Text Range Shape").setValue(shape);
      var w = units > 1 ? Math.min(100, 100 * ${a.duration} / Math.max(0.001, (units - 1) * ${st})) : 100;
      rs.property("ADBE Text Percent Start").setValue(0);
      rs.property("ADBE Text Percent End").setValue(w);
      var off = rs.property("ADBE Text Percent Offset");
      var o0 = fwd ? -w : 100, o1 = fwd ? 100 : -w;
      var k0 = off.addKey(__snapT(c, t0)); off.setValueAtKey(k0, o0);
      var k1 = off.addKey(__snapT(c, t0 + total)); off.setValueAtKey(k1, o1);
      __curveSegment(off, off.nearestKeyIndex(__snapT(c, t0)), off.nearestKeyIndex(__snapT(c, t0 + total)), ${L(resolveCurve(a.curve ?? "easeInOutSine"))});
      __setKeyRole(off, off.nearestKeyIndex(__snapT(c, t0)), ${L(a.mode)}); __setKeyRole(off, off.nearestKeyIndex(__snapT(c, t0 + total)), ${L(a.mode)});
      method = "keyframes";
      out.push({ layer: l.name, animator: "Claude Text " + ${L(`${a.preset} ${a.mode}`)}, method: method, units: units, rampWidth: Math.round(w), from: Math.round(t0 * 1000) / 1000, to: Math.round((t0 + total) * 1000) / 1000 });
      continue;
    }
    l.property("ADBE Text Properties").property("ADBE Text Animators").property(ai).property("ADBE Text Selectors").addProperty("ADBE Text Expressible Selector");
    var sel = l.property("ADBE Text Properties").property("ADBE Text Animators").property(ai).property("ADBE Text Selectors").property(1);
    sel.property("ADBE Text Range Type2").setValue(${basedOn});
    var ex = ${L(bezierExpressionFn("__ez", c))} + "\\n" +
      "var k = " + ${L(orderExpr)} + ";\\n" +
      "var p = (time - " + t0 + " - k * ${st}) / ${a.duration};\\n" +
      "p = Math.min(Math.max(p, 0), 1);\\n" +
      "var a = " + (${L(a.mode)} === "in" ? "(1 - __ez(p)) * 100" : "__ez(p) * 100") + ";\\n" +
      "[a, a, a]";
    sel.property("ADBE Text Expressible Amount").expression = ex;
    out.push({ layer: l.name, animator: "Claude Text " + ${L(`${a.preset} ${a.mode}`)}, units: units, from: Math.round(t0 * 1000) / 1000, to: Math.round((t0 + total) * 1000) / 1000 });
  }
  return { preset: ${L(a.preset)}, by: ${L(a.by)}, curve: ${L(Array.isArray(curveName) ? curveName : curveName)}, layers: out };
`,
          { undoName: `Claude: chữ ${a.preset}` }
        )
      );
    }
  );

  // ---------- 6. Shape nâng cao ----------
  def(
    "ae_add_path",
    "Vẽ đường path tự do (shape layer) qua các điểm theo toạ độ comp: đường thẳng hoặc cong mượt (smooth), mở hoặc kín, stroke/fill, đầu nét tròn. drawOn tạo hiệu ứng vẽ nét bằng Trim Paths.",
    {
      comp: compArg,
      name: z.string().optional(),
      points: z.array(z.array(z.number()).length(2)).min(2),
      closed: z.boolean().default(false),
      smooth: z.boolean().default(false).describe("tự tạo tiếp tuyến cong mượt qua các điểm"),
      stroke: z.string().default("#FFFFFF"),
      strokeWidth: z.number().min(0).default(6),
      fill: z.string().optional(),
      lineCap: z.enum(["butt", "round", "square"]).default("round"),
      drawOn: z.object({ start: z.number().default(0), duration: z.number().positive().default(1), reverse: z.boolean().default(false), curve: curveArg }).optional(),
    },
    async (a) => {
      const P = a.points, n = P.length;
      const tin = [], tout = [];
      for (let i = 0; i < n; i++) {
        if (!a.smooth) { tin.push([0, 0]); tout.push([0, 0]); continue; }
        const prev = P[i - 1] ?? (a.closed ? P[n - 1] : P[i]);
        const next = P[i + 1] ?? (a.closed ? P[0] : P[i]);
        const t = [(next[0] - prev[0]) / 6, (next[1] - prev[1]) / 6];
        tout.push(t); tin.push([-t[0], -t[1]]);
      }
      const dc = a.drawOn ? resolveCurve(a.drawOn.curve ?? "easeInOutCubic") : null;
      return text(
        await runJsx(
          `
  var c = findComp(${L(a.comp)}), l = c.layers.addShape();
  ${a.name ? `l.name = ${L(a.name)};` : ""}
  l.property("ADBE Transform Group").property("ADBE Position").setValue([0, 0]);
  l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Group");
  function G() { return l.property("ADBE Root Vectors Group").property(1).property("ADBE Vectors Group"); }
  G().addProperty("ADBE Vector Shape - Group");
  ${a.stroke && a.stroke !== "none" ? `G().addProperty("ADBE Vector Graphic - Stroke");` : ""}
  ${a.fill ? `G().addProperty("ADBE Vector Graphic - Fill");` : ""}
  var s = new Shape(); s.vertices = ${L(P)}; s.inTangents = ${L(tin)}; s.outTangents = ${L(tout)}; s.closed = ${L(a.closed)};
  G().property("ADBE Vector Shape - Group").property("ADBE Vector Shape").setValue(s);
  ${a.stroke && a.stroke !== "none" ? `var st = G().property("ADBE Vector Graphic - Stroke");
  st.property("ADBE Vector Stroke Color").setValue(rgb(${L(a.stroke)}));
  st.property("ADBE Vector Stroke Width").setValue(${a.strokeWidth});
  st.property("ADBE Vector Stroke Line Cap").setValue(${{ butt: 1, round: 2, square: 3 }[a.lineCap]});
  st.property("ADBE Vector Stroke Line Join").setValue(2);` : ""}
  ${a.fill ? `G().property("ADBE Vector Graphic - Fill").property("ADBE Vector Fill Color").setValue(rgb(${L(a.fill)}));` : ""}
  ${a.drawOn ? `
  l.property("ADBE Root Vectors Group").addProperty("ADBE Vector Filter - Trim");
  var tr = l.property("ADBE Root Vectors Group").property("ADBE Vector Filter - Trim").property(${L(a.drawOn.reverse ? "ADBE Vector Trim Start" : "ADBE Vector Trim End")});
  var k1 = tr.addKey(${a.drawOn.start}), k2 = tr.addKey(${a.drawOn.start + a.drawOn.duration});
  tr.setValueAtKey(k1, ${a.drawOn.reverse ? 100 : 0}); tr.setValueAtKey(k2, ${a.drawOn.reverse ? 0 : 100});
  __curveKeys(tr, [tr.nearestKeyIndex(${a.drawOn.start}), tr.nearestKeyIndex(${a.drawOn.start + a.drawOn.duration})], ${L(dc)});` : ""}
  return layerInfo(l);
`,
          { undoName: "Claude: path" }
        )
      );
    }
  );

  def(
    "ae_shape_modifiers",
    "Thêm modifier cho shape layer (áp lên toàn bộ nội dung): trimPaths (cắt nét; drawOn để animate vẽ nét), repeater (nhân bản: copies, position, scale, rotation, độ mờ dần), roundCorners (bo góc).",
    {
      comp: compArg,
      layer: layerArg,
      trimPaths: z.object({
        start: z.number().min(0).max(100).default(0), end: z.number().min(0).max(100).default(100), offset: z.number().default(0),
        drawOn: z.object({ start: z.number().default(0), duration: z.number().positive().default(1), reverse: z.boolean().default(false), curve: curveArg }).optional(),
      }).optional(),
      repeater: z.object({
        copies: z.number().min(1).default(3), offset: z.number().default(0),
        position: z.array(z.number()).length(2).default([100, 0]), scale: z.number().default(100), rotation: z.number().default(0),
        startOpacity: z.number().min(0).max(100).default(100), endOpacity: z.number().min(0).max(100).default(100),
      }).optional(),
      roundCorners: z.object({ radius: z.number().min(0) }).optional(),
    },
    async (a) => {
      const dc = a.trimPaths?.drawOn ? resolveCurve(a.trimPaths.drawOn.curve ?? "easeInOutCubic") : null;
      return text(
        await runJsx(
          `
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)}), done = [];
  if (l.matchName !== "ADBE Vector Layer") throw new Error("'" + l.name + "' không phải shape layer.");
  function root() { return l.property("ADBE Root Vectors Group"); }
  ${a.trimPaths ? `
  root().addProperty("ADBE Vector Filter - Trim");
  var tm = root().property(root().numProperties);
  tm.property("ADBE Vector Trim Start").setValue(${a.trimPaths.start});
  tm.property("ADBE Vector Trim End").setValue(${a.trimPaths.end});
  tm.property("ADBE Vector Trim Offset").setValue(${a.trimPaths.offset});
  ${a.trimPaths.drawOn ? `
  var tp = tm.property(${L(a.trimPaths.drawOn.reverse ? "ADBE Vector Trim Start" : "ADBE Vector Trim End")});
  var t1 = ${a.trimPaths.drawOn.start}, t2 = t1 + ${a.trimPaths.drawOn.duration};
  tp.setValueAtKey(tp.addKey(t1), ${a.trimPaths.drawOn.reverse ? 100 : 0}); tp.setValueAtKey(tp.addKey(t2), ${a.trimPaths.drawOn.reverse ? 0 : 100});
  __curveKeys(tp, [tp.nearestKeyIndex(t1), tp.nearestKeyIndex(t2)], ${L(dc)});` : ""}
  done.push("Trim Paths");` : ""}
  ${a.repeater ? `
  root().addProperty("ADBE Vector Filter - Repeater");
  var rp = root().property(root().numProperties), rt;
  rp.property("ADBE Vector Repeater Copies").setValue(${a.repeater.copies});
  rp.property("ADBE Vector Repeater Offset").setValue(${a.repeater.offset});
  rt = rp.property("ADBE Vector Repeater Transform");
  rt.property("ADBE Vector Repeater Position").setValue(${L(a.repeater.position)});
  rt.property("ADBE Vector Repeater Scale").setValue([${a.repeater.scale}, ${a.repeater.scale}]);
  rt.property("ADBE Vector Repeater Rotation").setValue(${a.repeater.rotation});
  rt.property("ADBE Vector Repeater Opacity 1").setValue(${a.repeater.startOpacity});
  rt.property("ADBE Vector Repeater Opacity 2").setValue(${a.repeater.endOpacity});
  done.push("Repeater");` : ""}
  ${a.roundCorners ? `
  root().addProperty("ADBE Vector Filter - RC");
  root().property(root().numProperties).property("ADBE Vector RoundCorner Radius").setValue(${a.roundCorners.radius});
  done.push("Round Corners");` : ""}
  if (!done.length) throw new Error("Chưa chọn modifier nào (trimPaths, repeater, roundCorners).");
  return { layer: l.name, added: done };
`,
          { undoName: "Claude: shape modifiers" }
        )
      );
    }
  );

  def(
    "ae_gradient",
    "Tô gradient (tuyến tính hoặc tròn) bằng effect Gradient Ramp. Solid/footage: áp trực tiếp. Shape/text: tạo solid gradient phía trên và dùng layer đó làm track matte alpha, giữ đúng hình dáng và animation. Toạ độ startPoint/endPoint theo comp; mặc định từ trên xuống dưới khung layer.",
    {
      comp: compArg,
      layer: layerArg,
      startColor: z.string(),
      endColor: z.string(),
      type: z.enum(["linear", "radial"]).default("linear"),
      startPoint: z.array(z.number()).length(2).optional(),
      endPoint: z.array(z.number()).length(2).optional(),
    },
    async (a) =>
      text(
        await runJsx(
          `
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)}), target = l, mode = "direct";
  var r = l.sourceRectAtTime(c.time, false), tl = l.property("ADBE Transform Group");
  var pos = tl.property("ADBE Position").value, anc = tl.property("ADBE Anchor Point").value;
  var top = pos[1] - anc[1] + r.top, cx = pos[0] - anc[0] + r.left + r.width / 2;
  var sp = ${a.startPoint ? L(a.startPoint) : "[cx, top]"}, ep = ${a.endPoint ? L(a.endPoint) : "[cx, top + r.height]"};
  var direct = l.matchName === "ADBE AV Layer" && !(l.source instanceof CompItem);
  if (!direct) {
    target = c.layers.addSolid([1, 1, 1], l.name + " Gradient", c.width, c.height, 1);
    target.moveBefore(l);
    if (typeof target.setTrackMatte === "function") target.setTrackMatte(l, TrackMatteType.ALPHA);
    else { l.moveBefore(target); target.trackMatteType = TrackMatteType.ALPHA; }
    mode = "track matte";
  } else { sp = [sp[0] - pos[0] + anc[0], sp[1] - pos[1] + anc[1]]; ep = [ep[0] - pos[0] + anc[0], ep[1] - pos[1] + anc[1]]; }
  var parade = target.property("ADBE Effect Parade");
  parade.addProperty("ADBE Ramp");
  var fx = target.property("ADBE Effect Parade").property(target.property("ADBE Effect Parade").numProperties);
  fx.property(1).setValue(sp); fx.property(2).setValue(rgb(${L(a.startColor)}));
  fx.property(3).setValue(ep); fx.property(4).setValue(rgb(${L(a.endColor)}));
  fx.property(5).setValue(${a.type === "radial" ? 2 : 1});
  return { layer: l.name, gradientLayer: target.name, mode: mode };
`,
          { undoName: "Claude: gradient" }
        )
      )
  );

  // ---------- 7. Đổi khung hình ----------
  const FORMATS = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5, "4:3": 4 / 3, "21:9": 21 / 9 };
  def(
    "ae_reframe_comp",
    "Tạo bản comp ở khung hình khác (9:16, 1:1, 4:5, 16:9…) từ comp gốc: nhân bản comp, đổi kích thước, layer phủ kín khung (nền, footage, precomp) được scale phủ đầy; các layer khác được thu/phóng và đặt lại quanh tâm để vừa khung, kể cả keyframe. Cạnh ngắn của comp gốc được giữ (1920×1080 → 1080×1920, 1080×1080, 1080×1350). Xem lại bằng ae_preview_frame sau khi tạo.",
    {
      comp: compArg,
      formats: z.array(z.enum(Object.keys(FORMATS))).min(1).default(["9:16", "1:1"]),
      elementScale: z.number().positive().default(1).describe("hệ số thêm cho layer nội dung (chữ, logo) sau khi thu cho vừa"),
    },
    async (a) => {
      const targets = a.formats.map((f) => [f, FORMATS[f]]);
      return text(
        await runJsx(
          `
  var src = findComp(${L(a.comp)}), targets = ${L(targets)}, out = [];
  var w = src.width, h = src.height, short = Math.min(w, h);
  function even(n) { n = Math.round(n); return n % 2 ? n + 1 : n; }
  function mapPos(v, s, W, H) { var r = v.slice(0); r[0] = W / 2 + (v[0] - w / 2) * s; r[1] = H / 2 + (v[1] - h / 2) * s; return r; }
  function mulScale(v, s) { var r = v.slice(0); r[0] *= s; r[1] *= s; return r; }
  function eachValue(p, fn) {
    if (p.numKeys === 0) { p.setValue(fn(p.value)); return; }
    for (var k = 1; k <= p.numKeys; k++) p.setValueAtKey(k, fn(p.keyValue(k)));
  }
  for (var i = 0; i < targets.length; i++) {
    var ratio = targets[i][1], W, H;
    if (ratio >= 1) { H = even(short); W = even(short * ratio); } else { W = even(short); H = even(short / ratio); }
    if (W === w && H === h) continue;
    var d = src.duplicate();
    d.name = src.name + " " + targets[i][0].replace(":", "x");
    d.width = W; d.height = H;
    var sx = W / w, sy = H / h, fit = Math.min(sx, sy), cover = Math.max(sx, sy), report = [];
    for (var n = 1; n <= d.numLayers; n++) {
      var l = d.layer(n);
      if (l.matchName === "ADBE Camera Layer" || l.matchName === "ADBE Light Layer" || l.parent) continue;
      var full = false;
      try { var rc = l.sourceRectAtTime(0, false); full = l.adjustmentLayer || (rc.width >= w * 0.9 && rc.height >= h * 0.9); } catch (e) {}
      var s = full ? cover : fit * ${a.elementScale};
      var tg = l.property("ADBE Transform Group");
      try {
        eachValue(tg.property("ADBE Position"), function (v) { return mapPos(v, full ? cover : fit, W, H); });
      } catch (e2) {
        if (tg.property("ADBE Position").dimensionsSeparated) {
          eachValue(tg.property("ADBE Position_0"), function (v) { return W / 2 + (v - w / 2) * (full ? cover : fit); });
          eachValue(tg.property("ADBE Position_1"), function (v) { return H / 2 + (v - h / 2) * (full ? cover : fit); });
        }
      }
      eachValue(tg.property("ADBE Scale"), function (v) { return mulScale(v, s); });
      report.push(l.name + (full ? " (phủ kín)" : ""));
    }
    out.push({ comp: d.name, size: [W, H], layers: report });
  }
  return { source: src.name, created: out, note: "Precomp bên trong giữ khung gốc (bị cắt/phủ). Kiểm tra bằng ae_preview_frame." };
`,
          { undoName: "Claude: đổi khung hình" }
        )
      );
    }
  );

  // ---------- 8. Tạo nhiều phiên bản từ dữ liệu ----------
  def(
    "ae_data_versions",
    "Tạo nhiều phiên bản từ một comp mẫu và dữ liệu (rows hoặc file CSV): mỗi dòng → một comp nhân bản, thay chữ / màu / số / file footage theo mapping cột → layer. Tuỳ chọn đưa tất cả vào Render Queue. Chỉ thay được layer nằm trực tiếp trong comp mẫu (precomp lồng bên trong dùng chung giữa các bản).",
    {
      comp: compArg,
      rows: z.array(z.record(z.union([z.string(), z.number()]))).optional(),
      csvPath: z.string().optional(),
      nameField: z.string().optional().describe("cột dùng đặt tên comp; mặc định số thứ tự"),
      mapping: z.record(
        z.union([
          z.string().describe("tên layer chữ: thay Source Text"),
          z.object({
            layer: z.union([z.string(), z.number()]),
            type: z.enum(["text", "color", "number", "file"]).default("text"),
            propertyPath: z.array(z.union([z.string(), z.number()])).optional().describe("color/number: property cần đặt; color mặc định = màu chữ"),
          }),
        ])
      ).describe("cột dữ liệu → layer"),
      addToRenderQueue: z.boolean().default(false),
      outputDir: z.string().optional().describe("thư mục xuất khi addToRenderQueue (mặc định ~/Movies/AE Claude)"),
    },
    async (a) => {
      let rows = a.rows;
      if (!rows && a.csvPath) rows = dryRun ? [{ a: "1" }] : parseCsv(fs.readFileSync(expandHome(a.csvPath), "utf8"));
      if (!rows || !rows.length) throw new Error("Cần rows hoặc csvPath.");
      if (rows.length > 200) throw new Error("Tối đa 200 dòng mỗi lần.");
      const maps = Object.entries(a.mapping).map(([col, m]) => (typeof m === "string" ? { col, layer: m, type: "text" } : { col, ...m }));
      for (const m of maps) if (!(m.col in rows[0]) && !dryRun) throw new Error(`Không có cột "${m.col}". Cột hiện có: ${Object.keys(rows[0]).join(", ")}`);
      const data = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, String(v)])));
      for (const m of maps) if (m.type === "file") for (const r of data) r[m.col] = expandHome(r[m.col]);
      const outDir = a.addToRenderQueue ? expandHome(a.outputDir || "~/Movies/AE Claude") : null;
      return text(
        await runJsx(
          `
  var src = findComp(${L(a.comp)}), rows = ${L(data)}, maps = ${L(maps)}, out = [], imported = {};
  function footage(p) {
    if (imported[p]) return imported[p];
    var f = new File(p);
    if (!f.exists) throw new Error("Không thấy file: " + p);
    for (var i = 1; i <= app.project.numItems; i++) { var it = app.project.item(i); try { if (it instanceof FootageItem && it.file && it.file.fsName === f.fsName) return (imported[p] = it); } catch (e) {} }
    return (imported[p] = app.project.importFile(new ImportOptions(f)));
  }
  for (var r = 0; r < rows.length; r++) {
    var row = rows[r], d = src.duplicate();
    var label = ${a.nameField ? `row[${L(a.nameField)}]` : "String(r + 1)"};
    d.name = src.name + " - " + label;
    for (var m = 0; m < maps.length; m++) {
      var mp = maps[m], val = row[mp.col], l = findLayer(d, mp.layer);
      if (mp.type === "text") {
        var tp = l.property("ADBE Text Properties");
        if (!tp) throw new Error("Layer '" + l.name + "' không phải text (cột " + mp.col + ").");
        tp = tp.property("ADBE Text Document"); var td = tp.value; td.text = val.replace(/\\n/g, "\\r"); tp.setValue(td);
      } else if (mp.type === "color" && !mp.propertyPath) {
        var tp2 = l.property("ADBE Text Properties").property("ADBE Text Document"), td2 = tp2.value; td2.fillColor = rgb(val); tp2.setValue(td2);
      } else if (mp.type === "color" || mp.type === "number") {
        var pr = findProp(l, mp.propertyPath), v = mp.type === "color" ? rgb(val) : Number(val);
        if (pr.numKeys) pr.setValueAtTime(d.time, v); else pr.setValue(v);
      } else if (mp.type === "file") {
        l.replaceSource(footage(val), false);
      }
    }
    var info = { comp: d.name };
    ${outDir ? `
    var rq = app.project.renderQueue.items.add(d), om = rq.outputModule(1), tpl = om.templates, pick = null;
    for (var t = 0; t < tpl.length; t++) if (/H\\.264/.test(tpl[t])) { pick = tpl[t]; break; }
    if (pick) om.applyTemplate(pick);
    var folder = new Folder(${L(outDir)}); if (!folder.exists) folder.create();
    om.file = new File(${L(outDir)} + "/" + d.name.replace(/[\\\\\\/:*?"<>|]/g, "_") + (pick ? ".mp4" : ".mov"));
    info.output = om.file.fsName;` : ""}
    out.push(info);
  }
  return { template: src.name, versions: out.length, comps: out };
`,
          { undoName: `Claude: ${rows.length} phiên bản` }
        )
      );
    }
  );

  def(
    "ae_render_status",
    "Xem tiến độ các lần render nền (ae_render với background: true): trạng thái, frame hiện tại/tổng, file đầu ra. action cancel để huỷ một job.",
    { jobId: z.string().optional(), action: z.enum(["status", "cancel"]).default("status") },
    async (a) => {
      const list = a.jobId ? [jobs.get(a.jobId)].filter(Boolean) : [...jobs.values()];
      if (a.jobId && !list.length) throw new Error(`Không có job ${a.jobId}.`);
      if (a.action === "cancel") {
        for (const j of list) if (j.status === "running") { j.status = "cancelled"; try { j.proc.kill(); } catch {} }
      }
      return text(list.map((j) => ({
        id: j.id, comp: j.comp, status: j.status, output: j.output,
        progress: j.totalFrames ? `${j.frame}/${j.totalFrames} frame (${Math.min(100, Math.round((j.frame / j.totalFrames) * 100))}%)` : `${j.frame} frame`,
        elapsedSeconds: Math.round(((j.finishedAt || Date.now()) - j.startedAt) / 1000),
        error: j.error, lastLog: j.status === "failed" ? j.log.slice(-600) : undefined,
      })));
    }
  );
}
