// Nhóm tool đọc/sửa animation, motion preset, marker, mask, audio, preset, font, undo.
// Ý tưởng tham khảo từ các MCP motion khác (describe-comp, edit-keyframes, animate/stagger,
// copy-animation, find-expression-errors, audio-react…); code viết lại cho project này.
import { z } from "zod";
import { resolveCurve } from "./easing.js";

const L = (v) => JSON.stringify(v);
const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });

// Đọc comp đang mở + layer/property đang chọn. Dùng chung cho tool ae_get_selection và panel.
export const SELECTION_JSX = `
  var a = app.project.activeItem, proj = null;
  try { proj = app.project.file ? app.project.file.fsName : null; } catch (e) {}
  if (!(a && a instanceof CompItem)) return { project: proj, comp: null, layers: [], props: [] };
  var out = { project: proj, comp: a.name, time: a.time, layers: [], props: [] };
  var sl = a.selectedLayers;
  for (var i = 0; i < sl.length; i++) out.layers.push({ index: sl[i].index, name: sl[i].name, type: sl[i].matchName });
  var sp = a.selectedProperties;
  for (var j = 0; j < sp.length && j < 40; j++) {
    var p = sp[j], lay = layerOfProp(p);
    var kind = p.propertyType === PropertyType.PROPERTY ? "property" : "group";
    if (p.parentProperty && p.parentProperty.matchName === "ADBE Effect Parade") kind = "effect";
    if (p.parentProperty && p.parentProperty.matchName === "ADBE Mask Parade") kind = "mask";
    var o = { kind: kind, name: p.name, matchName: p.matchName, path: propPathOf(p), layerIndex: lay.index, layerName: lay.name };
    if (kind === "property") {
      try { var sk = p.selectedKeys; if (sk && sk.length) { o.selectedKeys = []; for (var k = 0; k < sk.length; k++) o.selectedKeys.push({ index: sk[k], time: p.keyTime(sk[k]) }); } } catch (e) {}
    }
    out.props.push(o);
  }
  return out;
`;

// Hướng dẫn motion design gửi cho Claude (MCP instructions + system prompt của panel).
export const MOTION_GUIDE = `Motion design defaults (override when the user asks otherwise; the user's own notes from ae_motion_notes win over these):
- Durations: small UI elements 0.25–0.4s, titles and cards 0.5–0.8s, full-screen moves 0.8–1.2s. Exits ~70% of entrance duration.
- Easing: never leave movement linear. Prefer exact curves via \`curve\` (easeOutExpo / easeOutQuint for confident entrances, easeInOutCubic for moves between two states, easeInCubic for exits, easeOutBack only for playful overshoot).
- Stagger related elements by 2–4 frames (0.06–0.12s at 30fps); letters 1–2 frames (ae_text_animate by characters), words 2–3 frames.
- Typography: animate per character/word/line with ae_text_animate rather than moving the whole layer.
- Offset positions modestly (40–150px); don't fly things in from off-screen unless asked.
- After animating, check the motion with ae_preview_frame using times/count (several frames across the animation), not just one frame.

Keyframes first, and clean (the user edits your work on the timeline):
- Build motion with KEYFRAMES, not expressions: entrances, exits, moves, camera, text reveals (ae_text_animate defaults to method keyframes), counters and typing (ae_motion_pattern drives them with keyframed Slider Controls). Use an expression only for things keyframes can't express (wiggle/loops, linking many layers, per-character overshoot) or when the user asks; say so when you do.
- Minimum keys: 2 per move; 3 for one overshoot (start → peak → settle) instead of a bounce expression; a key at each end of a hold; never bake every frame. Keys sit on whole frames (the tools round to frames). Every moving span has easing (curve), never linear by accident. Motion paths straight unless the design needs a curve.
- One idea per property and time block; drive groups of layers with a parent null instead of copying keys onto every layer.
- Motion layers = keyframe label colours, set automatically by the tools: in = Vào (Green), out = Ra (Red), action = chuyển động chính (Yellow), camera (Blue), secondary = phụ/theo sau (Lavender), loop (Cyan), transition (Orange). ae_set_keyframes takes role (auto by default). Use ae_keyframe_roles to work on a whole layer of motion at once: "cho phần vào chậm lại" → retime role in, "dời phần ra sớm hơn 0.3s" → shift role out, "chọn key camera" → select. Before you finish a piece, run ae_clean_keyframes on the layers you animated (snap, redundant keys, labels; simplify=true for dense/baked keys) and report its warnings briefly.

Matching a reference move exactly (numbers, not eyeballing): ae_reference_scan → for each important motion segment ae_reference_motion {path, start, end} (tracks every element and the camera at full frame rate and returns the fewest clean keys + bezier per span, overshoot as its own key) → create/prepare the layer at its REST state (final position/scale/opacity for elements that end on screen, start state for exits; camera moves go on a scene precomp or null) → ae_apply_reference_motion {motionFile, element, layer} → ae_compare_motion {motionFile, autoFix: 2} until every score is ≥ 90 → offer ae_library_save. Report which parts were measured and which were approximated (rotation is not measured; morphing/overlapping elements have high matchError).

Design knowledge (SaaS product videos, explainers, layout, workflow):
- Before planning a SaaS / product / app promo or an explainer, or when asked for a "SaaS style" or "explainer style", call ae_knowledge read with the matching topic (saas, explainer) and also design; for a whole video also workflow. Use their numbers (safe areas, type sizes, durations, hold times, stagger) unless the user's notes say otherwise. Topics the user added (ae_knowledge list → yours) win over built-in ones.
- For a whole video, first propose a short storyboard (scenes with time ranges, message per scene, the key motion and transition per scene) and get a go-ahead, then build scene by scene.
- Use ae_motion_pattern for the standard UI moments instead of hand-building them: counter (numbers/KPIs), bar_chart, zoom_to_region (focus on part of a UI screenshot), cursor_click, callout, toast, typing, checklist, browser_frame (wrap a screenshot in a window), shape_wipe / circle_reveal transitions. Tweak the result with the other tools afterwards.
- Keep learning: when the user explains a design principle, a client's brand rule, or why they prefer something (e.g. "our SaaS videos always hold the UI 2s before zooming"), save it with ae_knowledge add under a fitting topic (saas, explainer, design, or a brand/client name) and say so in one line. Save timing/easing preferences with ae_motion_notes as before. After the user approves a finished SaaS/explainer piece, offer to save its best moves with ae_learn_animation / ae_library_save.

Figma: when the user gives a figma.com link, call ae_figma_import (it fetches the design through the Figma API and builds an editable comp named after the Figma layers); if it returns a frame list, ask which frame. Then animate the imported layers. Report missing fonts and any notes it returns.

Learning and reuse (you CAN save — never tell the user that saving or file writing is disabled; these tools write to ~/Documents/AE Claude and work in every project and chat):
- Priority when animating: the user's rules ("Quy tắc của tôi") > "Bạn hay chỉnh" (how they corrected you) > the style profile (from reference videos) > these defaults. Before animating a kind of element that the profile covers (title, lower third, logo, transition…), call ae_style_profile show with that category for the measured numbers.
- When the user animated something themselves and asks you to learn / remember / save it, call ae_learn_animation (defaults to the selected layers), then explain in a few lines what you learned.
- After you finish animating layers for the user, call ae_snapshot_animation on them; at the start of the next request call ae_learn_from_edits (quiet) so the user's later tweaks teach you. (The After Effects panel does both automatically.)
- Studying reference videos (folder or single file), per video: (1) ae_reference_scan — measured cuts and motion segments with duration and easing family; (1b) for the 2–4 most important segments, ae_reference_motion for exact per-element numbers (duration, easing, overshoot, camera) — use those numbers in the study with measured=true; (2) ae_reference_frames as a contact sheet: one overview sheet, then one sheet with start/end around each important motion segment (count 6–8); (3) ae_save_reference_study with STRUCTURED segments (category, property, duration, easing, stagger, distance, overshoot, measured=true when the number came from the scan), transitions, fonts, palette, cutsPer10s, AND the design object (style, layout, typography, color, background, camera, ui, rhythm — short phrases with numbers: sizes, margins, grid, zoom %, scene length), so the profile covers design and camera, not only motion. Camera: note every push-in / pull-out / pan / 3D tilt / parallax with its scale or distance and duration, both as a design.camera phrase and as a segment with category camera. The style profile in the motion notes is rebuilt automatically. YouTube or other web links cannot be opened by these tools: ask the user to save the videos into a local folder first, then study that folder. Use ae_list_media with onlyNew=true to continue a folder without re-studying, and keepInProject=false. Before a large batch, tell the user how many videos and that each costs some usage; skip files After Effects can't open and report them.
- After a batch, show the user the profile (ae_style_profile show) in a short list and ask them to confirm or correct it; record what they say with ae_style_profile confirm.
- For the 3–5 most representative moves across the videos, offer to rebuild them: build in a scratch comp, compare with ae_compare_reference until it matches, save with ae_library_save including reference {video, start, end}, then delete the scratch comp. This is the most expensive step: do it only when the user agrees.
- Recreating one reference video on request: ae_reference_scan → ae_reference_frames (keepInProject=true) to see the layout → ae_reference_motion on each motion segment for exact keys → build the layers at rest → ae_apply_reference_motion → ae_compare_motion with autoFix → ae_compare_reference for a final visual check → offer ae_library_save with reference.
- Before building a common motion from scratch, check ae_library_list for a saved recipe and apply it with ae_library_apply.`;

/**
 * @param {(name: string, description: string, shape: any, handler: (a: any) => Promise<any>) => void} def
 * @param {{ runJsx: Function, compArg: any, layerArg: any, propPathArg: any, vec: any, curveArg: any }} h
 */
export function addMotionTools(def, { runJsx, compArg, layerArg, propPathArg, vec, curveArg }) {
  const layerList = z.array(z.union([z.string(), z.number()])).min(1).describe("tên hoặc index các layer");
  const READ = { undoName: null };

  // ---- Đọc ----
  def(
    "ae_get_selection",
    "Comp đang mở, playhead, layer / property / effect / keyframe người dùng đang chọn trong timeline. Gọi khi người dùng nói \"layer này\", \"cái đang chọn\".",
    {},
    async () => text(await runJsx(SELECTION_JSX, READ))
  );

  def(
    "ae_describe_comp",
    "Toàn cảnh một comp trong một lần gọi: mọi layer với loại, parent, thời gian, switch (3D, solo, shy, lock, adjustment, blend mode, track matte), effect, các property đang có keyframe/expression (kèm propertyPath), text, và marker của comp. Gọi trước khi sửa một comp có sẵn.",
    { comp: compArg, includeAnimated: z.boolean().default(true) },
    async (a) =>
      text(
        await runJsx(
          `
  var c = findComp(${L(a.comp)});
  var out = { name: c.name, width: c.width, height: c.height, fps: c.frameRate, duration: c.duration, time: c.time,
              workArea: [c.workAreaStart, c.workAreaStart + c.workAreaDuration], layers: [], markers: [] };
  try {
    var mp = c.markerProperty;
    for (var m = 1; m <= mp.numKeys; m++) out.markers.push({ time: mp.keyTime(m), comment: mp.keyValue(m).comment, duration: mp.keyValue(m).duration });
  } catch (e) {}
  for (var i = 1; i <= c.numLayers; i++) {
    var l = c.layer(i), o = layerInfo(l), sw = [];
    o.startTime = l.startTime;
    try { if (l.solo) sw.push("solo"); if (l.shy) sw.push("shy"); if (l.adjustmentLayer) sw.push("adjustment"); if (l.motionBlur) sw.push("motionBlur"); if (l.guideLayer) sw.push("guide"); } catch (e) {}
    if (sw.length) o.switches = sw;
    try { if (l.blendingMode !== BlendingMode.NORMAL) o.blendMode = __enumName(BlendingMode, l.blendingMode); } catch (e) {}
    try {
      if (l.trackMatteType !== undefined && l.trackMatteType !== TrackMatteType.NO_TRACK_MATTE) {
        o.trackMatte = { type: __enumName(TrackMatteType, l.trackMatteType) };
        if (l.trackMatteLayer) o.trackMatte.layer = l.trackMatteLayer.name; // AE 2023+
      }
    } catch (e) {}
    try { if (l.label) o.label = l.label; } catch (e) {}
    var parade = null;
    try { parade = l.property("ADBE Effect Parade"); } catch (e) {}
    if (parade && parade.numProperties) {
      o.effects = [];
      for (var k = 1; k <= parade.numProperties; k++) o.effects.push({ name: parade.property(k).name, matchName: parade.property(k).matchName, enabled: parade.property(k).enabled });
    }
    try {
      var td = l.property("ADBE Text Properties").property("ADBE Text Document").value;
      o.text = td.text.length > 120 ? td.text.substr(0, 120) + "…" : td.text;
      o.font = td.font; o.fontSize = td.fontSize;
    } catch (e) {}
    if (${L(a.includeAnimated)}) {
      var anim = [];
      __walkProps(l, function (p) {
        if (anim.length >= 40) return;
        var hasKeys = p.numKeys > 0, hasEx = __hasExpr(p);
        if (!hasKeys && !hasEx) return;
        var e = { path: propPathOf(p), name: p.name };
        if (hasKeys) { e.keys = p.numKeys; e.from = p.keyTime(1); e.to = p.keyTime(p.numKeys); }
        if (hasEx) { e.expression = p.expression.length > 160 ? p.expression.substr(0, 160) + "…" : p.expression; if (p.expressionError) e.expressionError = p.expressionError; }
        anim.push(e);
      });
      if (anim.length) o.animated = anim;
    }
    out.layers.push(o);
  }
  return out;
`,
          READ
        )
      )
  );

  def(
    "ae_get_keyframes",
    "Đọc chi tiết keyframe của một property: thời gian, giá trị, kiểu nội suy in/out, temporal ease (speed, influence). Dùng trước ae_edit_keyframes.",
    { comp: compArg, layer: layerArg, propertyPath: propPathArg },
    async (a) =>
      text(
        await runJsx(
          `
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var p = findProp(l, ${L(a.propertyPath)});
  if (p.propertyType !== PropertyType.PROPERTY) throw new Error("'" + p.name + "' là group, không có keyframe.");
  var keys = [];
  for (var k = 1; k <= p.numKeys; k++) {
    var ie = p.keyInTemporalEase(k)[0], oe = p.keyOutTemporalEase(k)[0];
    keys.push({ index: k, time: p.keyTime(k), value: __keyValue(p, k),
      in: __interpName(p.keyInInterpolationType(k)), out: __interpName(p.keyOutInterpolationType(k)),
      easeIn: { speed: ie.speed, influence: ie.influence }, easeOut: { speed: oe.speed, influence: oe.influence } });
  }
  var res = { property: p.name, path: propPathOf(p), numKeys: p.numKeys, keys: keys };
  if (__hasExpr(p)) res.expression = p.expression;
  return res;
`,
          READ
        )
      )
  );

  // ---- Sửa keyframe có sẵn ----
  def(
    "ae_edit_keyframes",
    "Sửa keyframe đã có của một property. action: delete (xoá), shift (dời thời gian `offset` giây), scale (co giãn thời gian theo `factor` quanh `anchorTime`, vd 0.5 = nhanh gấp đôi), ease (đổi easing, hoặc `curve` như easeOutExpo / cubic-bezier cho các đoạn giữa key), setValue (đổi giá trị). Chọn key bằng `keyIndices` (từ ae_get_keyframes) hoặc `timeRange`; bỏ trống = mọi key.",
    {
      comp: compArg,
      layer: layerArg,
      propertyPath: propPathArg,
      action: z.enum(["delete", "shift", "scale", "ease", "setValue"]),
      keyIndices: z.array(z.number().int().min(1)).optional(),
      timeRange: z.array(z.number()).length(2).optional().describe("[từ, đến] giây"),
      offset: z.number().optional().describe("shift: số giây (âm = sớm hơn)"),
      factor: z.number().positive().optional().describe("scale: hệ số thời gian"),
      anchorTime: z.number().optional().describe("scale: mốc giữ cố định; mặc định key đầu tiên được chọn"),
      easing: z.enum(["linear", "easy", "easeIn", "easeOut", "hold"]).optional(),
      influence: z.number().min(0.1).max(100).default(33.33),
      curve: curveArg.describe("ease: đường cong cho các đoạn giữa các key liền kề được chọn"),
      value: vec.optional(),
    },
    async (a) =>
      text(
        await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var p = findProp(l, ${L(a.propertyPath)});
  if (p.propertyType !== PropertyType.PROPERTY || p.numKeys === 0) throw new Error("'" + p.name + "' không có keyframe.");
  ${a.action === "shift" && a.offset === undefined ? `throw new Error("Thiếu offset.");` : ""}
  ${a.action === "scale" && a.factor === undefined ? `throw new Error("Thiếu factor.");` : ""}
  ${a.action === "setValue" && a.value === undefined ? `throw new Error("Thiếu value.");` : ""}
  var act = ${L(a.action)}, sel = [], want = ${L(a.keyIndices || null)}, range = ${L(a.timeRange || null)};
  for (var k = 1; k <= p.numKeys; k++) {
    var t = p.keyTime(k), ok = true;
    if (want) { ok = false; for (var w = 0; w < want.length; w++) if (want[w] === k) ok = true; }
    if (range && (t < range[0] - 1e-6 || t > range[1] + 1e-6)) ok = false;
    if (ok) sel.push(k);
  }
  if (!sel.length) throw new Error("Không có keyframe nào khớp (property có " + p.numKeys + " key).");
  if (act === "delete") {
    for (var d = sel.length - 1; d >= 0; d--) p.removeKey(sel[d]);
  } else if (act === "ease") {
    var mode = ${L(a.easing || "easy")}, curve = ${L(a.curve === undefined ? null : resolveCurve(a.curve))};
    if (curve) { if (sel.length < 2) throw new Error("curve cần ít nhất 2 key liền kề."); __curveKeys(p, sel, curve); }
    else for (var e = 0; e < sel.length; e++) __applyEase(p, sel[e], mode, ${a.influence});
  } else if (act === "setValue") {
    for (var v = 0; v < sel.length; v++) p.setValueAtKey(sel[v], toAeValue(p, ${L(a.value ?? null)}));
  } else {
    // AE không dời được key: đọc lại toàn bộ, xoá, rồi tạo ở thời điểm mới
    var data = [];
    for (var r = 0; r < sel.length; r++) data.push(__keyData(p, sel[r]));
    for (var x = sel.length - 1; x >= 0; x--) p.removeKey(sel[x]);
    var anchor = ${a.anchorTime !== undefined ? a.anchorTime : "data[0].time"};
    for (var y = 0; y < data.length; y++) {
      var nt = act === "shift" ? data[y].time + ${a.offset ?? 0} : anchor + (data[y].time - anchor) * ${a.factor ?? 1};
      __restoreKey(p, data[y], nt);
    }
  }
  var times = [];
  for (var z2 = 1; z2 <= p.numKeys; z2++) times.push(Math.round(p.keyTime(z2) * 1000) / 1000);
  return { property: p.name, action: act, affected: sel.length, keyTimes: times };
`)
      )
  );

  // ---- Motion preset ----
  def(
    "ae_animate",
    "Áp motion dựng sẵn, easing đã tinh chỉnh, cho một hoặc nhiều layer, có stagger. preset: fade, slide (theo direction), rise (trồi lên nhẹ), pop (phóng to có overshoot), scale, rotate, blur, wipe (Linear Wipe theo direction), typewriter (chỉ text layer: hiện từng ký tự). mode in = xuất hiện (từ trạng thái ẩn về giá trị hiện tại), out = biến mất. Keyframe đặt tại `start` (mặc định in point / out point của từng layer).",
    {
      comp: compArg,
      layers: layerList,
      preset: z.enum(["fade", "slide", "rise", "pop", "scale", "rotate", "blur", "wipe", "typewriter"]),
      mode: z.enum(["in", "out"]).default("in"),
      start: z.number().optional().describe("giây; in: mặc định in point của layer, out: out point − duration"),
      duration: z.number().positive().default(0.6),
      stagger: z.number().min(0).default(0).describe("giây lệch giữa các layer theo thứ tự đã cho"),
      direction: z.enum(["left", "right", "up", "down"]).default("up").describe("slide/wipe: hướng chuyển động"),
      distance: z.number().positive().optional().describe("px cho slide/rise (mặc định slide 150, rise 60)"),
      style: z.enum(["smooth", "snappy", "gentle"]).default("smooth").describe("độ gắt của easing"),
      curve: curveArg.describe("đường cong chính xác thay cho style, vd easeOutExpo; mode out nên dùng easeIn…"),
    },
    async (a) =>
      text(
        await runJsx(`
  var c = findComp(${L(a.comp)}), refs = ${L(a.layers)}, res = [];
  var preset = ${L(a.preset)}, mode = ${L(a.mode)}, dur = ${a.duration}, dir = ${L(a.direction)};
  var dist = ${a.distance ?? (a.preset === "rise" ? 60 : 150)};
  // Easing: in = giảm tốc khi tới nơi; out = tăng tốc khi rời đi
  var ST = { smooth: [33, 80], snappy: [10, 92], gentle: [50, 60] }[${L(a.style)}];
  var soft = mode === "in" ? ST[0] : ST[1], hard = mode === "in" ? ST[1] : ST[0];
  var curve = ${L(a.curve === undefined ? null : resolveCurve(a.curve))};

  function T(prop) { return findProp(__lay, [prop]); }
  function keys(p, t0, vals, times) {
    // vals/times viết cho mode in (ẩn → bình thường); mode out lật cả giá trị lẫn thời gian
    if (mode === "out") {
      var rv = [], rt = [];
      for (var m = vals.length - 1; m >= 0; m--) { rv.push(vals[m]); rt.push(1 - times[m]); }
      vals = rv; times = rt;
    }
    for (var i = 0; i < vals.length; i++) p.setValueAtKey(p.addKey(__snapT(c, t0 + times[i] * dur)), vals[i]);
    if (curve) {
      var ks = [];
      for (var q = 0; q < vals.length; q++) ks.push(p.nearestKeyIndex(__snapT(c, t0 + times[q] * dur)));
      __curveKeys(p, ks, curve);
      for (var lq = 0; lq < ks.length; lq++) __setKeyRole(p, ks[lq], mode);
      return;
    }
    for (var k = 0; k < vals.length; k++) {
      var kk = p.nearestKeyIndex(__snapT(c, t0 + times[k] * dur));
      if (k === 0) __easeKey(p, kk, soft, soft);
      else if (k === vals.length - 1) __easeKey(p, kk, hard, hard);
      else __easeKey(p, kk, 50, 50);
      __setKeyRole(p, kk, mode); // lớp chuyển động: in = Vào (xanh lá), out = Ra (đỏ)
    }
  }
  function cur(p, t) { return p.numKeys ? p.valueAtTime(t, true) : p.value; }
  function add(v, dx, dy) { var r = v.slice(0); r[0] += dx; r[1] += dy; return r; }
  function mul(v, f) { var r = v.slice(0); for (var i = 0; i < r.length; i++) r[i] *= f; return r; }
  function fadeKeys(t0, until) {
    var op = T("ADBE Opacity"), v = cur(op, mode === "in" ? t0 + dur : t0);
    keys(op, t0, [0, v], [0, until]);
  }
  function getEffect(matchName) {
    var parade = __lay.property("ADBE Effect Parade");
    if (!parade.canAddProperty(matchName)) throw new Error("AE không có effect " + matchName);
    var fx = parade.addProperty(matchName), i = fx.propertyIndex;
    return __lay.property("ADBE Effect Parade").property(i);
  }

  for (var n = 0; n < refs.length; n++) {
    var __lay = findLayer(c, refs[n]);
    var t0 = ${a.start !== undefined ? a.start : "null"};
    if (t0 === null) t0 = mode === "in" ? __lay.inPoint : __lay.outPoint - dur;
    t0 += n * ${a.stagger};
    var vEnd = mode === "in" ? t0 + dur : t0; // thời điểm layer ở trạng thái "bình thường"
    var dx = 0, dy = 0;
    if (dir === "left") dx = dist; else if (dir === "right") dx = -dist; else if (dir === "up") dy = dist; else dy = -dist;

    if (preset === "fade") fadeKeys(t0, 1);
    else if (preset === "slide" || preset === "rise") {
      if (preset === "rise") { dx = 0; dy = dist; }
      var pos = T("ADBE Position");
      if (pos.dimensionsSeparated) {
        var px = T("ADBE Position_0"), py = T("ADBE Position_1");
        var vx = cur(px, vEnd), vy = cur(py, vEnd);
        if (dx) keys(px, t0, [vx + dx, vx], [0, 1]);
        if (dy) keys(py, t0, [vy + dy, vy], [0, 1]);
      } else {
        var vp = cur(pos, vEnd);
        keys(pos, t0, [add(vp, dx, dy), vp], [0, 1]);
      }
      fadeKeys(t0, 0.6);
    } else if (preset === "pop") {
      var sc = T("ADBE Scale"), vs = cur(sc, vEnd);
      keys(sc, t0, [mul(vs, 0), mul(vs, 1.1), vs], [0, 0.6, 1]);
      fadeKeys(t0, 0.35);
    } else if (preset === "scale") {
      var sc2 = T("ADBE Scale"), vs2 = cur(sc2, vEnd);
      keys(sc2, t0, [mul(vs2, 0.85), vs2], [0, 1]);
      fadeKeys(t0, 0.7);
    } else if (preset === "rotate") {
      var ro = T("ADBE Rotate Z"), vr = cur(ro, vEnd), sc3 = T("ADBE Scale"), vs3 = cur(sc3, vEnd);
      keys(ro, t0, [vr - 15, vr], [0, 1]);
      keys(sc3, t0, [mul(vs3, 0.9), vs3], [0, 1]);
      fadeKeys(t0, 0.6);
    } else if (preset === "blur") {
      var bl = getEffect("ADBE Gaussian Blur 2");
      keys(bl.property(1), t0, [40, 0], [0, 1]);
      fadeKeys(t0, 0.7);
    } else if (preset === "wipe") {
      var wp = getEffect("ADBE Linear Wipe");
      wp.property(2).setValue({ left: 270, right: 90, up: 0, down: 180 }[dir]);
      wp.property(3).setValue(Math.min(__lay.width || 200, 200) * 0.25);
      keys(wp.property(1), t0, [100, 0], [0, 1]);
    } else if (preset === "typewriter") {
      var tp = __lay.property("ADBE Text Properties");
      if (!tp) throw new Error("typewriter chỉ dùng cho text layer ('" + __lay.name + "').");
      tp.property("ADBE Text Animators").addProperty("ADBE Text Animator");
      var anims = __lay.property("ADBE Text Properties").property("ADBE Text Animators");
      var an = anims.property(anims.numProperties);
      an.name = "Typewriter";
      an.property("ADBE Text Animator Properties").addProperty("ADBE Text Opacity");
      an = anims.property(anims.numProperties);
      an.property("ADBE Text Animator Properties").property("ADBE Text Opacity").setValue(0);
      an.property("ADBE Text Selectors").addProperty("ADBE Text Selector");
      an = anims.property(anims.numProperties);
      var selStart = an.property("ADBE Text Selectors").property(1).property("ADBE Text Percent Start");
      var a0 = selStart.addKey(t0), a1 = selStart.addKey(t0 + dur);
      selStart.setValueAtKey(a0, mode === "in" ? 0 : 100);
      selStart.setValueAtKey(a1, mode === "in" ? 100 : 0);
      selStart.setInterpolationTypeAtKey(a0, KeyframeInterpolationType.LINEAR);
      selStart.setInterpolationTypeAtKey(a1, KeyframeInterpolationType.LINEAR);
    }
    res.push({ layer: __lay.name, from: Math.round(t0 * 1000) / 1000, to: Math.round((t0 + dur) * 1000) / 1000 });
  }
  return { preset: preset, mode: mode, layers: res };
`, { undoName: `Claude: ${a.preset} ${a.mode}` })
      )
  );

  def(
    "ae_copy_animation",
    "Sao chép animation (keyframe kèm easing, expression; tuỳ chọn cả effect) từ một layer sang các layer khác. `timeOffset` dời thời gian, `stagger` lệch thêm cho mỗi layer đích, `alignToInPoint` canh theo in point của layer đích.",
    {
      comp: compArg,
      from: layerArg,
      to: layerList,
      keyframes: z.boolean().default(true),
      expressions: z.boolean().default(true),
      effects: z.boolean().default(false).describe("thêm effect còn thiếu ở layer đích (cùng tên) trước khi chép"),
      timeOffset: z.number().default(0),
      stagger: z.number().default(0),
      alignToInPoint: z.boolean().default(false),
      replace: z.boolean().default(true).describe("xoá keyframe cũ của property đích trước khi chép"),
    },
    async (a) =>
      text(
        await runJsx(`
  var c = findComp(${L(a.comp)}), src = findLayer(c, ${L(a.from)}), refs = ${L(a.to)}, out = [];
  var props = [];
  __walkProps(src, function (p) {
    if ((${L(a.keyframes)} && p.numKeys > 0) || (${L(a.expressions)} && __hasExpr(p))) props.push(p);
  });
  if (!props.length) throw new Error("Layer '" + src.name + "' không có animation để chép.");
  for (var n = 0; n < refs.length; n++) {
    var dst = findLayer(c, refs[n]), done = [], skipped = [];
    var off = ${a.timeOffset} + n * ${a.stagger} + (${L(a.alignToInPoint)} ? dst.inPoint - src.inPoint : 0);
    if (${L(a.effects)}) {
      var sp = src.property("ADBE Effect Parade"), dp = dst.property("ADBE Effect Parade");
      for (var e = 1; sp && dp && e <= sp.numProperties; e++) {
        var sfx = sp.property(e);
        if (!dp.property(sfx.name) && dp.canAddProperty(sfx.matchName)) {
          var nfx = dp.addProperty(sfx.matchName); nfx.name = sfx.name;
          var nf = dst.property("ADBE Effect Parade").property(sfx.name);
          for (var q = 1; q <= sfx.numProperties; q++) {
            try { if (sfx.property(q).numKeys === 0 && sfx.property(q).propertyValueType !== PropertyValueType.NO_VALUE) nf.property(q).setValue(sfx.property(q).value); } catch (e2) {}
          }
        }
      }
    }
    for (var i = 0; i < props.length; i++) {
      var p = props[i], path = propPathOf(p), tp;
      try { tp = findProp(dst, path); } catch (e3) { skipped.push(path.join(" > ")); continue; }
      if (${L(a.keyframes)} && p.numKeys > 0) {
        if (${L(a.replace)}) while (tp.numKeys > 0) tp.removeKey(1);
        for (var k = 1; k <= p.numKeys; k++) { var d = __keyData(p, k); __restoreKey(tp, d, d.time + off); }
      }
      if (${L(a.expressions)} && __hasExpr(p)) tp.expression = p.expression;
      done.push(p.name);
    }
    out.push({ layer: dst.name, copied: done, skipped: skipped });
  }
  return out;
`)
      )
  );

  // ---- Marker, mask ----
  def(
    "ae_add_markers",
    "Thêm marker vào comp (bỏ trống layer) hoặc vào một layer. Mỗi marker: time (giây), comment, duration, label (0–16). `clear` xoá marker cũ trước.",
    {
      comp: compArg,
      layer: layerArg.optional(),
      markers: z.array(z.object({ time: z.number(), comment: z.string().default(""), duration: z.number().min(0).optional(), label: z.number().int().min(0).max(16).optional() })).min(1),
      clear: z.boolean().default(false),
    },
    async (a) =>
      text(
        await runJsx(`
  var c = findComp(${L(a.comp)});
  var mp = ${a.layer !== undefined ? `findLayer(c, ${L(a.layer)}).property("ADBE Marker")` : "c.markerProperty"};
  if (!mp) throw new Error("Không truy cập được marker (cần AE mới hơn cho marker của comp).");
  if (${L(a.clear)}) while (mp.numKeys > 0) mp.removeKey(1);
  var ms = ${L(a.markers)};
  for (var i = 0; i < ms.length; i++) {
    var mv = new MarkerValue(ms[i].comment);
    if (ms[i].duration !== undefined) mv.duration = ms[i].duration;
    if (ms[i].label !== undefined) mv.label = ms[i].label;
    mp.setValueAtTime(ms[i].time, mv);
  }
  return { markers: mp.numKeys };
`)
      )
  );

  def(
    "ae_add_mask",
    "Thêm mask chữ nhật (có bo góc) hoặc ellipse vào layer. center/size theo toạ độ của layer; bỏ trống = phủ toàn bộ nội dung layer. Dùng propertyPath ['Masks', <tên>, 'Mask Path'|'Mask Feather'|'Mask Expansion'] để animate sau.",
    {
      comp: compArg,
      layer: layerArg,
      shape: z.enum(["rect", "ellipse"]).default("rect"),
      center: z.array(z.number()).length(2).optional(),
      size: z.array(z.number().positive()).length(2).optional(),
      roundness: z.number().min(0).default(0).describe("bán kính bo góc (rect)"),
      mode: z.enum(["add", "subtract", "intersect", "lighten", "darken", "difference", "none"]).default("add"),
      feather: z.number().min(0).default(0),
      expansion: z.number().default(0),
      inverted: z.boolean().default(false),
      name: z.string().optional(),
    },
    async (a) =>
      text(
        await runJsx(`
  var c = findComp(${L(a.comp)}), l = findLayer(c, ${L(a.layer)});
  var masks = l.property("ADBE Mask Parade");
  if (!masks) throw new Error("Layer '" + l.name + "' không nhận mask.");
  var r = l.sourceRectAtTime(c.time, false);
  var ctr = ${a.center ? L(a.center) : "[r.left + r.width / 2, r.top + r.height / 2]"};
  var sz = ${a.size ? L(a.size) : "[r.width, r.height]"};
  var hw = sz[0] / 2, hh = sz[1] / 2, x = ctr[0], y = ctr[1];
  var sh = new Shape(), v = [], it = [], ot = [];
  if (${L(a.shape)} === "ellipse") {
    var kx = hw * 0.5523, ky = hh * 0.5523;
    v = [[x, y - hh], [x + hw, y], [x, y + hh], [x - hw, y]];
    it = [[-kx, 0], [0, -ky], [kx, 0], [0, ky]];
    ot = [[kx, 0], [0, ky], [-kx, 0], [0, -ky]];
  } else {
    var rr = Math.min(${a.roundness}, hw, hh);
    if (rr <= 0) {
      v = [[x - hw, y - hh], [x + hw, y - hh], [x + hw, y + hh], [x - hw, y + hh]];
      it = [[0, 0], [0, 0], [0, 0], [0, 0]]; ot = it;
    } else {
      var kk = rr * 0.5523;
      v = [[x - hw + rr, y - hh], [x + hw - rr, y - hh], [x + hw, y - hh + rr], [x + hw, y + hh - rr],
           [x + hw - rr, y + hh], [x - hw + rr, y + hh], [x - hw, y + hh - rr], [x - hw, y - hh + rr]];
      it = [[-kk, 0], [0, 0], [0, -kk], [0, 0], [kk, 0], [0, 0], [0, kk], [0, 0]];
      ot = [[0, 0], [kk, 0], [0, 0], [0, kk], [0, 0], [-kk, 0], [0, 0], [0, -kk]];
    }
  }
  sh.vertices = v; sh.inTangents = it; sh.outTangents = ot; sh.closed = true;
  var m = masks.addProperty("ADBE Mask Atom"), mi = m.propertyIndex;
  m = l.property("ADBE Mask Parade").property(mi);
  ${a.name ? `m.name = ${L(a.name)};` : ""}
  m.property("ADBE Mask Shape").setValue(sh);
  m.maskMode = MaskMode.${a.mode.toUpperCase()};
  if (${a.feather}) m.property("ADBE Mask Feather").setValue([${a.feather}, ${a.feather}]);
  if (${a.expansion}) m.property("ADBE Mask Offset").setValue(${a.expansion});
  m.inverted = ${L(a.inverted)};
  return { layer: l.name, mask: m.name, index: mi };
`)
      )
  );

  // ---- Kiểm tra ----
  def(
    "ae_find_expression_errors",
    "Liệt kê mọi expression đang lỗi trong một comp (hoặc cả project với wholeProject), kèm layer, propertyPath và thông báo lỗi.",
    { comp: compArg, wholeProject: z.boolean().default(false) },
    async (a) =>
      text(
        await runJsx(
          `
  var comps = [], out = [];
  if (${L(a.wholeProject)}) { for (var i = 1; i <= app.project.numItems; i++) if (app.project.item(i) instanceof CompItem) comps.push(app.project.item(i)); }
  else comps.push(findComp(${L(a.comp)}));
  for (var j = 0; j < comps.length; j++) {
    var c = comps[j];
    for (var k = 1; k <= c.numLayers; k++) {
      var l = c.layer(k);
      __walkProps(l, function (p) {
        if (!__hasExpr(p)) return;
        try { p.valueAtTime(c.time, false); } catch (e) {}
        if (p.expressionError) out.push({ comp: c.name, layer: k, layerName: l.name, path: propPathOf(p), error: p.expressionError });
      });
    }
  }
  return { errors: out, checkedComps: comps.length };
`,
          READ
        )
      )
  );

  // ---- Preset, font ----
  def(
    "ae_apply_preset",
    "Tìm và áp animation preset .ffx (bộ Presets có sẵn của AE, vd 'Typewriter', 'Fade Up Characters', và User Presets) lên layer. Keyframe của preset bắt đầu ở `time` (mặc định in point của layer). listOnly=true chỉ tìm. Nếu nhiều preset khớp, trả về danh sách để chọn tên chính xác.",
    {
      comp: compArg,
      layers: layerList.optional(),
      preset: z.string().describe("tên (một phần) hoặc đường dẫn tuyệt đối tới file .ffx"),
      time: z.number().optional(),
      listOnly: z.boolean().default(false),
    },
    async (a) =>
      text(
        await runJsx(`
  var q = ${L(a.preset)}, file = null, matches = [];
  if (/\\.ffx$/i.test(q) && new File(q).exists) file = new File(q);
  else {
    if (!$.global.__aeMcpPresets) {
      var roots = [], list = [];
      var app1 = new Folder(Folder.appPackage.fsName + "/Presets"), app2 = new Folder(Folder.appPackage.parent.fsName + "/Presets");
      if (app1.exists) roots.push(app1); if (app2.exists) roots.push(app2);
      var docs = new Folder(Folder.myDocuments.fsName + "/Adobe");
      if (docs.exists) { var vs = docs.getFiles(); for (var v = 0; v < vs.length; v++) { var up = new Folder(vs[v].fsName + "/User Presets"); if (up.exists) roots.push(up); } }
      var scan = function scanFolder(f, d) {
        if (d > 6) return;
        var fs = f.getFiles();
        for (var i = 0; i < fs.length; i++) {
          if (fs[i] instanceof Folder) scanFolder(fs[i], d + 1);
          else if (/\\.ffx$/i.test(fs[i].name)) list.push(fs[i].fsName);
        }
      };
      for (var r = 0; r < roots.length; r++) scan(roots[r], 0);
      $.global.__aeMcpPresets = list;
    }
    var all = $.global.__aeMcpPresets, ql = q.toLowerCase().replace(/\\.ffx$/, "");
    for (var j = 0; j < all.length; j++) {
      var base = decodeURI(all[j].replace(/^.*[\\\\\\/]/, "")).replace(/\\.ffx$/i, "");
      if (base.toLowerCase() === ql) { file = new File(all[j]); matches = [all[j]]; break; }
      if (base.toLowerCase().indexOf(ql) >= 0) matches.push(all[j]);
    }
    if (!file && matches.length === 1) file = new File(matches[0]);
  }
  if (${L(a.listOnly)} || !file) {
    var names = [];
    for (var m = 0; m < matches.length && m < 40; m++) names.push(decodeURI(matches[m].replace(/^.*?Presets[\\\\\\/]/, "")));
    if (!${L(a.listOnly)} && !names.length) throw new Error("Không tìm thấy preset khớp '" + q + "'.");
    return { matches: names, total: matches.length, applied: false, hint: names.length > 1 ? "Truyền tên đầy đủ của một preset để áp." : undefined };
  }
  var c = findComp(${L(a.comp)}), refs = ${L(a.layers || [])}, done = [];
  if (!refs.length) throw new Error("Cần layers để áp preset.");
  for (var n = 0; n < refs.length; n++) {
    var l = findLayer(c, refs[n]);
    for (var s = 1; s <= c.numLayers; s++) c.layer(s).selected = false;
    l.selected = true;
    c.time = ${a.time !== undefined ? a.time : "l.inPoint"};
    l.applyPreset(file);
    done.push(l.name);
  }
  return { applied: true, preset: decodeURI(file.name), layers: done };
`)
      )
  );

  def(
    "ae_find_fonts",
    "Tìm font đã cài theo tên (family/style/PostScript). Trả về postScriptName để dùng cho ae_add_text_layer. Cần AE 2024 trở lên.",
    { query: z.string().default(""), limit: z.number().int().min(1).max(200).default(40) },
    async (a) =>
      text(
        await runJsx(
          `
  if (!app.fonts || !app.fonts.allFonts) throw new Error("Cần After Effects 2024 (24.0) trở lên để liệt kê font.");
  var q = ${L(a.query.toLowerCase())}, all = app.fonts.allFonts, out = [], total = 0;
  for (var i = 0; i < all.length; i++) {
    var fam = all[i];
    for (var j = 0; j < fam.length; j++) {
      var f = fam[j], s = (f.familyName + " " + f.styleName + " " + f.postScriptName).toLowerCase();
      if (s.indexOf(q) < 0) continue;
      total++;
      if (out.length < ${a.limit}) out.push({ postScriptName: f.postScriptName, family: f.familyName, style: f.styleName });
    }
  }
  return { fonts: out, total: total };
`,
          READ
        )
      )
  );

  // ---- Âm thanh ----
  def(
    "ae_audio_react",
    "Cho một property chuyển động theo âm thanh: chạy Convert Audio to Keyframes trên layer audio (tạo layer 'Audio Amplitude'), rồi gắn expression linear() vào property đích. inputRange mặc định = min/max biên độ thực tế. axis: chỉ tác động một thành phần (0=x, 1=y…) với property dạng mảng. Lệnh menu tìm theo tên tiếng Anh.",
    {
      comp: compArg,
      audioLayer: layerArg,
      layer: layerArg.describe("layer đích"),
      propertyPath: propPathArg,
      outputRange: z.array(z.number()).length(2).describe("[giá trị khi im lặng, giá trị khi to nhất], vd Scale [100,130]"),
      inputRange: z.array(z.number()).length(2).optional(),
      channel: z.enum(["both", "left", "right"]).default("both"),
      axis: z.number().int().min(0).max(2).optional(),
      add: z.boolean().default(false).describe("cộng vào giá trị hiện có thay vì thay thế"),
    },
    async (a) =>
      text(
        await runJsx(`
  var c = findComp(${L(a.comp)}), au = findLayer(c, ${L(a.audioLayer)}), target = findLayer(c, ${L(a.layer)});
  if (!au.hasAudio) throw new Error("Layer '" + au.name + "' không có audio.");
  var targetIndex = target.index;
  for (var s = 1; s <= c.numLayers; s++) c.layer(s).selected = false;
  au.selected = true;
  c.openInViewer();
  var cmd = app.findMenuCommandId("Convert Audio to Keyframes");
  if (!cmd) throw new Error("Không tìm thấy lệnh 'Convert Audio to Keyframes' (AE không chạy tiếng Anh?). Hãy chạy lệnh này thủ công rồi dùng ae_set_expression.");
  app.executeCommand(cmd);
  var amp = c.layer(1);
  if (amp.name.indexOf("Audio Amplitude") < 0) throw new Error("Không tạo được layer Audio Amplitude.");
  amp.name = "Audio Amplitude - " + au.name;
  var ch = { left: 1, right: 2, both: 3 }[${L(a.channel)}];
  var slider = amp.property("ADBE Effect Parade").property(ch).property(1);
  var lo = 1e9, hi = -1e9;
  for (var k = 1; k <= slider.numKeys; k++) { var v = slider.keyValue(k); if (v < lo) lo = v; if (v > hi) hi = v; }
  var inR = ${a.inputRange ? L(a.inputRange) : "[lo, hi]"};
  target = c.layer(targetIndex + 1); // layer mới chèn lên đầu đẩy index xuống 1
  var p = findProp(target, ${L(a.propertyPath)});
  var core = "var a = thisComp.layer(" + __aeJson(amp.name) + ").effect(" + ch + ")(1);\\n" +
             "var v = linear(a, " + inR[0] + ", " + inR[1] + ", ${a.outputRange[0]}, ${a.outputRange[1]});\\n";
  var expr;
  if (${a.axis !== undefined ? "true" : "false"}) expr = core + "var r = value.slice(); r[${a.axis ?? 0}] = ${a.add ? `r[${a.axis ?? 0}] + v` : "v"}; r";
  else expr = core + "if (value instanceof Array) { var r = []; for (var i = 0; i < value.length; i++) r.push(${a.add ? "value[i] + v" : "v"}); r } else ${a.add ? "value + v" : "v"}";
  p.expression = expr;
  return { amplitudeLayer: amp.name, amplitudeRange: [lo, hi], inputRange: inR, target: target.name, property: p.name, expressionError: p.expressionError || null };
`)
      )
  );

  // ---- Camera ----
  def(
    "ae_camera_move",
    "Chuyển động camera dựng sẵn, easing hai đầu: dolly_in / dolly_out (tiến/lùi về điểm nhìn), truck_left / truck_right (trượt ngang), crane_up / crane_down (nâng/hạ), orbit_left / orbit_right (quay quanh điểm nhìn, amount = độ), shake (rung bằng wiggle, amount = biên độ px). Tự tạo camera nếu comp chưa có. Camera chỉ tác động layer 3D: truyền make3D để bật 3D cho các layer cần thiết.",
    {
      comp: compArg,
      move: z.enum(["dolly_in", "dolly_out", "truck_left", "truck_right", "crane_up", "crane_down", "orbit_left", "orbit_right", "shake"]),
      camera: layerArg.optional().describe("bỏ trống = camera đầu tiên trong comp, hoặc tạo mới"),
      start: z.number().optional().describe("giây; mặc định playhead"),
      duration: z.number().positive().optional().describe("giây; mặc định 3 (shake: cả comp)"),
      amount: z.number().optional().describe("px (dolly 400, truck 300, crane 200), độ (orbit 30), biên độ (shake 8)"),
      frequency: z.number().positive().default(3).describe("shake: số lần rung mỗi giây"),
      style: z.enum(["smooth", "snappy", "gentle"]).default("smooth"),
      curve: curveArg,
      make3D: layerList.optional(),
    },
    async (a) =>
      text(
        await runJsx(`
  var c = findComp(${L(a.comp)}), cam = null, created = false;
  ${a.camera !== undefined ? `cam = findLayer(c, ${L(a.camera)});
  if (cam.matchName !== "ADBE Camera Layer") throw new Error("'" + cam.name + "' không phải camera.");` : `
  for (var i = 1; i <= c.numLayers; i++) if (c.layer(i).matchName === "ADBE Camera Layer") { cam = c.layer(i); break; }`}
  if (!cam) { cam = c.layers.addCamera("Camera", [c.width / 2, c.height / 2]); created = true; }
  var r3 = ${L(a.make3D || [])};
  for (var m = 0; m < r3.length; m++) findLayer(c, r3[m]).threeDLayer = true;

  var move = ${L(a.move)}, inf = { smooth: 66, snappy: 85, gentle: 45 }[${L(a.style)}];
  var curve = ${L(a.curve === undefined ? null : resolveCurve(a.curve))};
  var t0 = ${a.start !== undefined ? a.start : "c.time"};
  var dur = ${a.duration !== undefined ? a.duration : 'move === "shake" ? null : 3'};
  var amt = ${a.amount !== undefined ? a.amount : "{ dolly_in: 400, dolly_out: 400, truck_left: 300, truck_right: 300, crane_up: 200, crane_down: 200, orbit_left: 30, orbit_right: 30, shake: 8 }[move]"};
  var pos = findProp(cam, ["ADBE Position"]), poi = findProp(cam, ["ADBE Anchor Point"]);
  function cur(p, t) { return p.numKeys ? p.valueAtTime(t, true) : p.value; }
  function plus(v, d) { return [v[0] + d[0], v[1] + d[1], v[2] + d[2]]; }
  var p0 = cur(pos, t0), q0 = cur(poi, t0);
  function path(p, vals) {
    var n = vals.length;
    for (var k = 0; k < n; k++) { var nk = p.addKey(__snapT(c, t0 + dur * k / (n - 1))); p.setValueAtKey(nk, vals[k]); }
    for (var lk = 0; lk < n; lk++) __setKeyRole(p, p.nearestKeyIndex(__snapT(c, t0 + dur * lk / (n - 1))), "camera");
    if (curve && n === 2) { __curveKeys(p, [p.nearestKeyIndex(__snapT(c, t0)), p.nearestKeyIndex(__snapT(c, t0 + dur))], curve); return; }
    for (var j = 0; j < n; j++) {
      var kk = p.nearestKeyIndex(__snapT(c, t0 + dur * j / (n - 1)));
      if (j === 0 || j === n - 1) __easeKey(p, kk, inf, inf);
      else { try { p.setRovingAtKey(kk, true); } catch (e) {} }
    }
  }
  if (move === "shake") {
    var win = dur === null ? "" : "if (time < " + t0 + " || time > " + (t0 + dur) + ") value; else ";
    pos.expression = win + "wiggle(" + ${a.frequency} + ", " + amt + ")";
  } else if (move === "dolly_in" || move === "dolly_out") {
    var d = [q0[0] - p0[0], q0[1] - p0[1], q0[2] - p0[2]], len = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) || 1;
    var f = (move === "dolly_in" ? 1 : -1) * amt / len;
    path(pos, [p0, plus(p0, [d[0] * f, d[1] * f, d[2] * f])]);
  } else if (move.indexOf("truck") === 0 || move.indexOf("crane") === 0) {
    var off = { truck_left: [-amt, 0, 0], truck_right: [amt, 0, 0], crane_up: [0, -amt, 0], crane_down: [0, amt, 0] }[move];
    path(pos, [p0, plus(p0, off)]);
    path(poi, [q0, plus(q0, off)]);
  } else {
    // orbit: quay vector (camera − điểm nhìn) trong mặt phẳng XZ, nhiều key để thành cung tròn
    var th = (move === "orbit_left" ? -1 : 1) * amt * Math.PI / 180, dx = p0[0] - q0[0], dy = p0[1] - q0[1], dz = p0[2] - q0[2], pts = [];
    for (var s = 0; s <= 6; s++) {
      var an = th * s / 6, co = Math.cos(an), si = Math.sin(an);
      pts.push([q0[0] + dx * co - dz * si, q0[1] + dy, q0[2] + dx * si + dz * co]);
    }
    path(pos, pts);
  }
  var n3 = 0;
  for (var l = 1; l <= c.numLayers; l++) { try { if (c.layer(l).threeDLayer) n3++; } catch (e) {} }
  var res = { camera: cam.name, created: created, move: move, from: t0, to: dur === null ? null : t0 + dur, threeDLayers: n3 };
  if (!n3) res.warning = "Comp chưa có layer 3D nào nên camera không có tác dụng. Truyền make3D hoặc bật 3D bằng ae_modify_layer.";
  return res;
`, { undoName: `Claude: camera ${a.move}` })
      )
  );

  // ---- Undo ----
  def(
    "ae_undo",
    "Hoàn tác (Edit > Undo) một hoặc nhiều bước trong After Effects. Mỗi lần gọi tool trước đó là một bước.",
    { steps: z.number().int().min(1).max(20).default(1) },
    async (a) =>
      text(
        await runJsx(
          `
  for (var i = 0; i < ${a.steps}; i++) app.executeCommand(16); // 16 = Edit > Undo
  return { undone: ${a.steps} };
`,
          READ
        )
      )
  );
}
