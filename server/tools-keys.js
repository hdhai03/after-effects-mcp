// Keyframe sạch + quản lý theo "lớp chuyển động" (màu nhãn keyframe): ae_keyframe_roles, ae_clean_keyframes.
import { z } from "zod";
import { fitMotion } from "./track.js";

const L = (v) => JSON.stringify(v);
const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }] });

export const ROLES = {
  in: { label: 9, color: "Green", vi: "Vào" },
  out: { label: 1, color: "Red", vi: "Ra" },
  action: { label: 2, color: "Yellow", vi: "Chuyển động chính / nhấn" },
  camera: { label: 8, color: "Blue", vi: "Camera" },
  secondary: { label: 5, color: "Lavender", vi: "Phụ / theo sau (overlap)" },
  loop: { label: 14, color: "Cyan", vi: "Lặp / nền" },
  transition: { label: 11, color: "Orange", vi: "Chuyển cảnh" },
};
export const ROLE_NAMES = Object.keys(ROLES);
export const ROLE_LEGEND = Object.entries(ROLES).map(([k, v]) => `${k} = ${v.vi} (${v.color})`).join(", ");

// Chọn layer: danh sách tên/index, hoặc layer đang chọn, hoặc (all) mọi layer có keyframe
const LAYERS_JSX = (layers) => `
  var c = findComp(__compName), targets = [];
  var refs = ${L(layers ?? null)};
  if (refs) { for (var i = 0; i < refs.length; i++) targets.push(findLayer(c, refs[i])); }
  else if (c.selectedLayers.length) { for (var j = 0; j < c.selectedLayers.length; j++) targets.push(c.selectedLayers[j]); }
  else for (var q = 1; q <= c.numLayers; q++) targets.push(c.layer(q));
  function animatedProps(l) { var ps = []; __walkProps(l, function (p) { if (p.numKeys > 0 && p.matchName !== "ADBE Marker") ps.push(p); }, 8); return ps; }`;

/**
 * @param {Function} def
 * @param {{ runJsx: Function, compArg: any }} h
 */
export function addKeyTools(def, { runJsx, compArg }) {
  const layersArg = z.array(z.union([z.string(), z.number()])).optional().describe("tên hoặc index layer; bỏ trống = layer đang chọn, không chọn gì = cả comp");
  const roleArg = z.enum(ROLE_NAMES);

  def(
    "ae_keyframe_roles",
    `Quản lý keyframe theo LỚP CHUYỂN ĐỘNG bằng màu nhãn keyframe (AE 22.6+): ${ROLE_LEGEND}. action: auto (tô màu tự động theo vai trò đoán được), tag (gán vai trò cho key trong khoảng thời gian / property), list (xem các lớp: layer → vai trò → khoảng thời gian, số key; chỉ đọc), select (chọn trong timeline mọi key của một vai trò để người dùng kéo cùng lúc), shift (dời mọi key của vai trò đi 'by' giây), retime (giãn/nén các key của vai trò theo 'factor', neo ở đầu hoặc cuối mỗi khối), markers (đặt marker layer có thời lượng + màu cho từng khối chuyển động). Dùng khi người dùng nói "cho phần vào chậm lại", "dời phần ra sớm hơn", "chọn hết key camera".`,
    {
      comp: compArg,
      action: z.enum(["auto", "tag", "list", "select", "shift", "retime", "markers"]).default("list"),
      layers: layersArg,
      role: roleArg.optional(),
      propertyPath: z.array(z.string()).optional().describe("tag: chỉ property này"),
      from: z.number().optional().describe("tag: từ giây (mặc định toàn bộ)"),
      to: z.number().optional(),
      by: z.number().optional().describe("shift: giây (âm = sớm hơn)"),
      factor: z.number().positive().optional().describe("retime: 1.2 = chậm hơn 20%"),
      anchor: z.enum(["start", "end"]).default("start"),
      overwrite: z.boolean().default(false).describe("auto: tô lại cả key đã có màu"),
      markers: z.boolean().default(false).describe("auto/tag: thêm marker cho mỗi khối"),
    },
    async (a) => {
      const needRole = ["tag", "select", "shift", "retime"].includes(a.action);
      if (needRole && !a.role) throw new Error(`action ${a.action} cần role (${ROLE_NAMES.join(", ")}).`);
      if (a.action === "shift" && a.by === undefined) throw new Error("shift cần by (giây).");
      if (a.action === "retime" && !a.factor) throw new Error("retime cần factor.");
      const body = `
  var __compName = ${L(a.comp)};
  ${LAYERS_JSX(a.layers)}
  var action = ${L(a.action)}, role = ${L(a.role ?? null)}, lab = role ? __ROLE_LABEL[role] : 0, out = [];
  // các khối: key liên tiếp cùng màu trên một property
  function blocks(p) {
    var bl = [], cur = null;
    for (var k = 1; k <= p.numKeys; k++) {
      var lb = __keyLabelOf(p, k);
      if (cur && cur.label === lb) { cur.keys.push(k); cur.t1 = p.keyTime(k); }
      else { cur = { label: lb, keys: [k], t0: p.keyTime(k), t1: p.keyTime(k) }; bl.push(cur); }
    }
    return bl;
  }
  function addMarker(l, r, t0, t1) {
    var mv = new MarkerValue((r ? r : "?") + " " + Math.round((t1 - t0) * 100) / 100 + "s");
    mv.duration = Math.max(0, t1 - t0);
    try { mv.label = __ROLE_LABEL[r] || 0; } catch (e) {}
    l.property("ADBE Marker").setValueAtTime(t0, mv);
  }
  for (var n = 0; n < targets.length; n++) {
    var l = targets[n], ps = animatedProps(l), info = { layer: l.name, index: l.index };
    if (!ps.length) continue;
    if (action === "auto") info.labeled = __labelLayer(l, !${L(a.overwrite)});
    else if (action === "tag") {
      var only = ${L(a.propertyPath ?? null)}, cnt = 0;
      if (only) ps = [findProp(l, only)];
      for (var i = 0; i < ps.length; i++) { var cc = __labelProp(l, ps[i], false, role, ${a.from ?? "undefined"}, ${a.to ?? "undefined"}); cnt += cc[role] || 0; }
      info.tagged = cnt;
    } else if (action === "select") {
      var sc = 0;
      for (var s1 = 0; s1 < ps.length; s1++) for (var k1 = 1; k1 <= ps[s1].numKeys; k1++) {
        var on = __keyLabelOf(ps[s1], k1) === lab;
        try { ps[s1].setSelectedAtKey(k1, on); } catch (e) {}
        if (on) sc++;
      }
      info.selected = sc;
    } else if (action === "shift" || action === "retime") {
      var moved = 0;
      for (var s2 = 0; s2 < ps.length; s2++) {
        var p = ps[s2], bl = blocks(p), plan = [];
        for (var b = 0; b < bl.length; b++) {
          if (bl[b].label !== lab) continue;
          var a0 = ${L(a.anchor)} === "end" ? bl[b].t1 : bl[b].t0;
          for (var kk = 0; kk < bl[b].keys.length; kk++) {
            var t = p.keyTime(bl[b].keys[kk]);
            var nt = action === "shift" ? t + ${a.by ?? 0} : a0 + (t - a0) * ${a.factor ?? 1};
            plan.push({ k: bl[b].keys[kk], t: __snapT(c, nt) });
          }
        }
        if (!plan.length) continue;
        var data = [];
        for (var d = 0; d < plan.length; d++) data.push({ d: __keyData(p, plan[d].k), t: plan[d].t });
        for (var r = plan.length - 1; r >= 0; r--) p.removeKey(plan[r].k);
        for (var w = 0; w < data.length; w++) { __restoreKey(p, data[w].d, data[w].t); moved++; }
      }
      info.moved = moved;
    }
    if (action === "list" || action === "markers" || ${L(a.markers)}) {
      var roles = {};
      for (var s3 = 0; s3 < ps.length; s3++) {
        var bl2 = blocks(ps[s3]);
        for (var b2 = 0; b2 < bl2.length; b2++) {
          var rn = __roleOfLabel(bl2[b2].label) || "chưa phân lớp";
          var e = roles[rn] || (roles[rn] = { from: 1e9, to: -1e9, keys: 0, properties: [] });
          e.from = Math.min(e.from, bl2[b2].t0); e.to = Math.max(e.to, bl2[b2].t1); e.keys += bl2[b2].keys.length;
          var pn = ps[s3].name; if (!__has(e.properties, pn)) e.properties.push(pn);
        }
      }
      for (var rr in roles) { roles[rr].from = Math.round(roles[rr].from * 1000) / 1000; roles[rr].to = Math.round(roles[rr].to * 1000) / 1000; }
      info.roles = roles;
      if (action === "markers" || ${L(a.markers)}) for (var rk in roles) if (__ROLE_LABEL[rk]) addMarker(l, rk, roles[rk].from, roles[rk].to);
    }
    out.push(info);
  }
  return { action: action, layers: out };`;
      const r = await runJsx(body, a.action === "list" ? { undoName: null } : { undoName: `Claude: lớp keyframe ${a.action}` });
      return text(a.action === "list" ? { legend: ROLES, ...r } : r);
    }
  );

  def(
    "ae_clean_keyframes",
    "Dọn keyframe cho sạch (chạy sau khi animate xong): đưa key về đúng frame, gộp key trùng thời điểm, bỏ key thừa (giá trị bằng cả hai key bên cạnh), tô màu lớp chuyển động cho key chưa có màu, và báo lỗi thường gặp (key linear trên chuyển động, expression đè lên keyframe, key quá dày). simplify=true: biến chuỗi key dày đặc (bake từ expression/tracking, ≥ 6 key/giây) thành ít key + đường cong bezier khớp nhất. Chỉ đọc khi dryRun=true.",
    {
      comp: compArg,
      layers: layersArg,
      snap: z.boolean().default(true),
      removeRedundant: z.boolean().default(true),
      label: z.boolean().default(true),
      simplify: z.boolean().default(false),
      dryRun: z.boolean().default(false).describe("chỉ báo cáo, không sửa"),
    },
    async (a) => {
      // Bước 1 (AE): dọn cơ bản + đọc key dày đặc nếu cần simplify
      const body = `
  var __compName = ${L(a.comp)};
  ${LAYERS_JSX(a.layers)}
  var dry = ${L(a.dryRun)}, out = [], dense = [];
  for (var n = 0; n < targets.length; n++) {
    var l = targets[n], ps = animatedProps(l), rep = { layer: l.name, snapped: 0, merged: 0, removed: 0, warnings: [] };
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i], path = propPathOf(p);
      if (__hasExpr(p)) rep.warnings.push(p.name + ": có expression đè lên keyframe (keyframe không có tác dụng)");
      // 1. về đúng frame + gộp key trùng frame (giữ key sau)
      if (${L(a.snap)}) {
        for (var k = p.numKeys; k >= 1; k--) {
          var t = p.keyTime(k), st = __snapT(c, t);
          if (Math.abs(st - t) < 1e-5) continue;
          rep.snapped++;
          if (dry) continue;
          var d = __keyData(p, k);
          p.removeKey(k);
          var exists = -1;
          for (var q = 1; q <= p.numKeys; q++) if (Math.abs(p.keyTime(q) - st) < 1e-5) exists = q;
          if (exists > 0) { rep.merged++; continue; }
          __restoreKey(p, d, st);
        }
      }
      // 2. key thừa: bằng cả hai key bên cạnh (giữa một khoảng đứng yên)
      if (${L(a.removeRedundant)}) {
        for (var m = p.numKeys - 1; m >= 2; m--) {
          if (__valEq(p.keyValue(m), p.keyValue(m - 1)) && __valEq(p.keyValue(m), p.keyValue(m + 1))) { rep.removed++; if (!dry) p.removeKey(m); }
        }
      }
      // 3. cảnh báo: key linear trên đoạn có chuyển động, key quá dày
      var lin = 0;
      for (var z = 1; z < p.numKeys; z++) {
        if (p.keyOutInterpolationType(z) === KeyframeInterpolationType.LINEAR && !__valEq(p.keyValue(z), p.keyValue(z + 1))) lin++;
      }
      if (lin) rep.warnings.push(p.name + ": " + lin + " đoạn linear (chưa có easing)");
      if (p.numKeys >= 6) {
        var span = p.keyTime(p.numKeys) - p.keyTime(1);
        if (span > 0 && p.numKeys / span >= 6) {
          rep.warnings.push(p.name + ": " + p.numKeys + " key trong " + Math.round(span * 100) / 100 + "s (quá dày, có thể simplify)");
          var vals = [], ts = [];
          for (var g = 1; g <= p.numKeys; g++) { ts.push(p.keyTime(g)); vals.push(__keyValue(p, g)); }
          dense.push({ layer: l.index, path: path, name: p.name, times: ts, values: vals, spatial: p.isSpatial });
        }
      }
    }
    if (${L(a.label)} && !dry) rep.labeled = __labelLayer(l, true);
    out.push(rep);
  }
  return { layers: out, dense: dense, fps: c.frameRate };`;
      const r = await runJsx(body, a.dryRun ? { undoName: null } : { undoName: "Claude: dọn keyframe" });
      if (!r || r.dryRun || !a.simplify || a.dryRun || !r.dense || !r.dense.length) return text(r);
      // Bước 2 (Node): khớp lại key dày bằng ít key + bezier; Bước 3 (AE): thay key
      const plans = r.dense.map((d) => {
        const vals = d.values.map((v) => (Array.isArray(v) ? v : [v]));
        const range = Math.max(...vals.flatMap((v) => v)) - Math.min(...vals.flatMap((v) => v));
        const f = fitMotion(d.times, vals, { tol: Math.max(0.01, range * 0.002) });
        return { ...d, fit: f };
      }).filter((p) => !p.fit.static && p.fit.keys.length < p.times.length);
      if (!plans.length) return text({ ...r, simplified: [] });
      const w = await runJsx(
        `
  var c = findComp(${L(a.comp)}), plans = ${L(plans.map((p) => ({ layer: p.layer, path: p.path, from: p.times[0], to: p.times[p.times.length - 1], keys: p.fit.keys, spans: p.fit.spans })))}, out = [];
  for (var i = 0; i < plans.length; i++) {
    var P = plans[i], l = c.layer(P.layer), p = findProp(l, P.path), before = p.numKeys;
    var lb = __keyLabelOf(p, 1);
    for (var k = p.numKeys; k >= 1; k--) { var t = p.keyTime(k); if (t >= P.from - 1e-4 && t <= P.to + 1e-4) p.removeKey(k); }
    var idx = [];
    for (var j = 0; j < P.keys.length; j++) {
      var v = P.keys[j].value, cur = p.value;
      if (cur instanceof Array && !(v instanceof Array)) v = [v];
      if (cur instanceof Array && v.length < cur.length) { var vv = []; for (var q = 0; q < cur.length; q++) vv.push(q < v.length ? v[q] : cur[q]); v = vv; }
      var kk = p.addKey(__snapT(c, P.keys[j].t)); p.setValueAtKey(kk, v); idx.push(kk);
    }
    for (var s = 0; s + 1 < idx.length; s++) {
      var a1 = p.nearestKeyIndex(__snapT(c, P.keys[s].t)), a2 = p.nearestKeyIndex(__snapT(c, P.keys[s + 1].t));
      if (P.spans[s].hold) p.setInterpolationTypeAtKey(a1, p.keyInInterpolationType(a1), KeyframeInterpolationType.HOLD);
      else __curveSegment(p, a1, a2, P.spans[s].bezier);
      if (p.isSpatial) { try { var zz = []; for (var e = 0; e < p.keyValue(a1).length; e++) zz.push(0); p.setSpatialTangentsAtKey(a1, zz, zz); p.setSpatialTangentsAtKey(a2, zz, zz); } catch (er) {} }
    }
    if (lb) for (var m = 0; m < idx.length; m++) { try { p.setLabelAtKey(p.nearestKeyIndex(__snapT(c, P.keys[m].t)), lb); } catch (er2) {} }
    else __labelProp(l, p, true);
    out.push({ layer: l.name, property: p.name, keysBefore: before, keysAfter: p.numKeys });
  }
  return out;`,
        { undoName: "Claude: rút gọn keyframe" }
      );
      return text({ ...r, dense: undefined, simplified: w });
    }
  );
}
