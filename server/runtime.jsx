// ===== AE MCP runtime helpers (ExtendScript / ES3) =====
// Được nối vào đầu mỗi script mà MCP gửi sang After Effects.

function __aeJson(v) {
  var t = typeof v;
  if (v === null || v === undefined) return "null";
  if (t === "number") return isFinite(v) ? String(v) : "null";
  if (t === "boolean") return v ? "true" : "false";
  if (t === "string") {
    var s = v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
      .replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t");
    // escape các ký tự điều khiển còn lại để JSON.parse phía Node không vỡ
    return '"' + s.replace(/[\u0000-\u001f\u2028\u2029]/g, function (ch) {
      var h = ch.charCodeAt(0).toString(16);
      while (h.length < 4) h = "0" + h;
      return "\\u" + h;
    }) + '"';
  }
  if (v instanceof Array) {
    var a = [];
    for (var i = 0; i < v.length; i++) a.push(__aeJson(v[i]));
    return "[" + a.join(",") + "]";
  }
  if (t === "object") {
    var o = [];
    for (var k in v) {
      if (v.hasOwnProperty(k) && typeof v[k] !== "function" && v[k] !== undefined) o.push(__aeJson(k) + ":" + __aeJson(v[k]));
    }
    return "{" + o.join(",") + "}";
  }
  return __aeJson(String(v));
}

function __has(arr, v) {
  for (var i = 0; i < arr.length; i++) if (arr[i] === v) return true;
  return false;
}

function findComp(name) {
  if (!name) {
    if (app.project.activeItem && app.project.activeItem instanceof CompItem) return app.project.activeItem;
    throw new Error("Không có comp nào đang mở/được chọn. Hãy truyền tên comp.");
  }
  var names = [];
  for (var i = 1; i <= app.project.numItems; i++) {
    var it = app.project.item(i);
    if (it instanceof CompItem) {
      if (it.name === name) return it;
      names.push(it.name);
    }
  }
  throw new Error("Không tìm thấy comp: " + name + ". Các comp hiện có: " + names.join(", "));
}

function findLayer(comp, ref) {
  if (ref === undefined || ref === null || ref === "") throw new Error("Thiếu tên/index layer.");
  if (typeof ref === "number") {
    if (ref < 1 || ref > comp.numLayers) throw new Error("Index layer " + ref + " ngoài phạm vi (comp '" + comp.name + "' có " + comp.numLayers + " layer).");
    return comp.layer(ref);
  }
  var l = comp.layer(ref);
  if (!l) {
    var names = [];
    for (var i = 1; i <= comp.numLayers; i++) names.push(i + ":" + comp.layer(i).name);
    throw new Error("Không tìm thấy layer '" + ref + "' trong comp '" + comp.name + "'. Layer hiện có: " + names.join(", "));
  }
  return l;
}

// Bí danh cho các group cấp layer, để chạy được trên AE không phải tiếng Anh.
var __PROP_ALIASES = {
  "transform": "ADBE Transform Group",
  "effects": "ADBE Effect Parade",
  "masks": "ADBE Mask Parade",
  "text": "ADBE Text Properties",
  "contents": "ADBE Root Vectors Group",
  "material options": "ADBE Material Options Group",
  "audio": "ADBE Audio Group",
  "time remap": "ADBE Time Remapping",
  "anchor point": "ADBE Anchor Point",
  "position": "ADBE Position",
  "x position": "ADBE Position_0",
  "y position": "ADBE Position_1",
  "z position": "ADBE Position_2",
  "scale": "ADBE Scale",
  "orientation": "ADBE Orientation",
  "x rotation": "ADBE Rotate X",
  "y rotation": "ADBE Rotate Y",
  "rotation": "ADBE Rotate Z",
  "z rotation": "ADBE Rotate Z",
  "opacity": "ADBE Opacity",
  "source text": "ADBE Text Document"
};

function __childNames(p) {
  var n = [];
  try { for (var i = 1; i <= p.numProperties; i++) n.push(p.property(i).name); } catch (e) {}
  return n;
}

// path: mảng tên hoặc matchName, vd ["Transform","Position"] hoặc ["Effects","Gaussian Blur","Blurriness"].
// Cho phép bỏ "Transform" (vd ["Opacity"]) và dùng số (index) cho từng cấp.
function findProp(layer, path) {
  var p = layer;
  for (var i = 0; i < path.length; i++) {
    var key = path[i], next = null;
    if (typeof key === "number" || /^\d+$/.test(key)) {
      try { next = p.property(Number(key)); } catch (e) {}
    } else {
      try { next = p.property(key); } catch (e) {}
      var alias = __PROP_ALIASES[String(key).toLowerCase()];
      if (!next && alias) { try { next = p.property(alias); } catch (e) {} }
      if (!next && i === 0) {
        try { next = p.property("ADBE Transform Group").property(alias || key); } catch (e) {}
      }
    }
    if (!next) {
      throw new Error("Không tìm thấy property: " + path.slice(0, i + 1).join(" > ") +
        ". Các mục con của '" + (p.name || "layer") + "': " + __childNames(p).join(", "));
    }
    p = next;
  }
  return p;
}

// "#RGB", "#RRGGBB" hoặc mảng [r,g,b] (0–1) → mảng màu AE
function rgb(c) {
  if (c instanceof Array) return c;
  var hex = String(c).replace("#", "");
  if (hex.length === 3) hex = hex.charAt(0) + hex.charAt(0) + hex.charAt(1) + hex.charAt(1) + hex.charAt(2) + hex.charAt(2);
  if (!/^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(hex)) throw new Error("Màu không hợp lệ: " + c + " (dùng #RRGGBB)");
  return [parseInt(hex.substr(0, 2), 16) / 255, parseInt(hex.substr(2, 2), 16) / 255, parseInt(hex.substr(4, 2), 16) / 255];
}

// Chuyển giá trị từ người dùng sang giá trị AE (chuỗi '#hex' → màu)
function toAeValue(p, v) {
  if (typeof v === "string" && v.charAt(0) === "#") return rgb(v);
  if (typeof v === "boolean") return v ? 1 : 0;
  if (p && p.propertyValueType === PropertyValueType.TEXT_DOCUMENT && typeof v === "string") {
    var d = p.value; d.text = v.replace(/\n/g, "\r"); return d;
  }
  return v;
}

function propValue(p) {
  var t = p.propertyValueType, v;
  if (t === PropertyValueType.NO_VALUE || t === PropertyValueType.CUSTOM_VALUE) return undefined;
  try { v = p.value; } catch (e) { return null; }
  if (t === PropertyValueType.TEXT_DOCUMENT) {
    var o = { text: v.text };
    try { o.font = v.font; o.fontSize = v.fontSize; } catch (e) {}
    try { if (v.applyFill) o.fillColor = v.fillColor; } catch (e) {}
    return o;
  }
  if (t === PropertyValueType.SHAPE) return { vertices: v.vertices.length, closed: v.closed };
  if (t === PropertyValueType.MARKER) return undefined;
  return v;
}

function dumpProp(p, depth) {
  var o = { name: p.name, matchName: p.matchName };
  if (p.propertyType === PropertyType.PROPERTY) {
    var val = propValue(p);
    if (val !== undefined) o.value = val;
    if (p.numKeys > 0) {
      o.keyframes = [];
      for (var k = 1; k <= p.numKeys && k <= 50; k++) o.keyframes.push({ time: p.keyTime(k), value: propValue({ propertyValueType: p.propertyValueType, value: p.keyValue(k) }) });
    }
    try { if (p.canSetExpression && p.expression) { o.expression = p.expression; if (p.expressionError) o.expressionError = p.expressionError; } } catch (e) {}
  } else {
    o.numProperties = p.numProperties;
    if (depth > 0) {
      o.children = [];
      for (var i = 1; i <= p.numProperties; i++) {
        var c;
        try { c = p.property(i); if (c.elided) continue; } catch (e) { continue; }
        o.children.push(dumpProp(c, depth - 1));
      }
    }
  }
  return o;
}

function layerInfo(l) {
  var o = {
    index: l.index, name: l.name, type: l.matchName,
    inPoint: l.inPoint, outPoint: l.outPoint, enabled: l.enabled,
    parent: l.parent ? l.parent.name : null
  };
  try { if (l.threeDLayer) o.threeD = true; } catch (e) {}
  try { if (l.locked) o.locked = true; } catch (e) {}
  try { if (l.source) o.source = l.source.name; } catch (e) {}
  return o;
}
// ---- Đường dẫn property, duyệt cây, keyframe (dùng chung cho nhiều tool) ----

// Đường dẫn từ layer xuống p: trong group đánh số (Effects, Contents, Masks) dùng tên để phân biệt các bản, còn lại dùng matchName.
function propPathOf(p) {
  var path = [], q = p;
  while (q.parentProperty) {
    var par = q.parentProperty;
    path.unshift(par.propertyType === PropertyType.INDEXED_GROUP ? q.name : q.matchName);
    q = par;
  }
  return path;
}

function layerOfProp(p) {
  var q = p;
  while (q.parentProperty) q = q.parentProperty;
  return q;
}

// Gọi fn(prop) cho mọi property có giá trị bên dưới group (bỏ qua mục ẩn), tối đa maxDepth cấp.
function __walkProps(group, fn, maxDepth) {
  if (maxDepth === undefined) maxDepth = 8;
  for (var i = 1; i <= group.numProperties; i++) {
    var p;
    try { p = group.property(i); if (p.elided) continue; } catch (e) { continue; }
    if (p.propertyType === PropertyType.PROPERTY) fn(p);
    else if (maxDepth > 0) __walkProps(p, fn, maxDepth - 1);
  }
}

function __hasExpr(p) {
  try { return p.canSetExpression && p.expressionEnabled && p.expression !== ""; } catch (e) { return false; }
}

function __easeDims(p) {
  var t = p.propertyValueType;
  if (t === PropertyValueType.TwoD) return 2;
  if (t === PropertyValueType.ThreeD) return 3;
  return 1;
}

// Đặt temporal ease cho key idx: inInf/outInf là influence (0.1–100), speed 0.
function __easeKey(p, idx, inInf, outInf) {
  var dims = __easeDims(p), inE = [], outE = [];
  for (var d = 0; d < dims; d++) {
    inE.push(new KeyframeEase(0, Math.max(0.1, inInf)));
    outE.push(new KeyframeEase(0, Math.max(0.1, outInf)));
  }
  p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.BEZIER);
  p.setTemporalEaseAtKey(idx, inE, outE);
}

// mode: linear | easy | easeIn | easeOut | hold
function __applyEase(p, idx, mode, inf) {
  if (mode === "linear") { p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.LINEAR); return; }
  if (mode === "hold") { p.setInterpolationTypeAtKey(idx, KeyframeInterpolationType.HOLD); return; }
  __easeKey(p, idx, mode === "easeOut" ? 0.1 : inf, mode === "easeIn" ? 0.1 : inf);
}

function __interpName(t) {
  if (t === KeyframeInterpolationType.LINEAR) return "linear";
  if (t === KeyframeInterpolationType.HOLD) return "hold";
  return "bezier";
}

function __keyValue(p, k) {
  return propValue({ propertyValueType: p.propertyValueType, value: p.keyValue(k) });
}

// Đọc đầy đủ một keyframe để có thể tạo lại ở thời điểm khác (AE không có API dời key).
function __keyData(p, k) {
  var d = {
    time: p.keyTime(k), value: p.keyValue(k),
    inType: p.keyInInterpolationType(k), outType: p.keyOutInterpolationType(k),
    inEase: p.keyInTemporalEase(k), outEase: p.keyOutTemporalEase(k)
  };
  try { d.tContinuous = p.keyTemporalContinuous(k); d.tAuto = p.keyTemporalAutoBezier(k); } catch (e) {}
  if (p.isSpatial) {
    try {
      d.inTan = p.keyInSpatialTangent(k); d.outTan = p.keyOutSpatialTangent(k);
      d.sContinuous = p.keySpatialContinuous(k); d.sAuto = p.keySpatialAutoBezier(k);
    } catch (e) {}
  }
  try { d.label = p.keyLabel(k); } catch (e) {}
  return d;
}

function __restoreKey(p, d, time) {
  var idx = p.addKey(time);
  p.setValueAtKey(idx, d.value);
  try { p.setTemporalEaseAtKey(idx, d.inEase, d.outEase); } catch (e) {}
  try { p.setInterpolationTypeAtKey(idx, d.inType, d.outType); } catch (e) {}
  try { if (d.tContinuous !== undefined) { p.setTemporalContinuousAtKey(idx, d.tContinuous); p.setTemporalAutoBezierAtKey(idx, d.tAuto); } } catch (e) {}
  if (d.inTan) {
    try { p.setSpatialTangentsAtKey(idx, d.inTan, d.outTan); p.setSpatialContinuousAtKey(idx, d.sContinuous); p.setSpatialAutoBezierAtKey(idx, d.sAuto); } catch (e) {}
  }
  try { if (d.label) p.setLabelAtKey(idx, d.label); } catch (e) {}
  return idx;
}

function __enumName(enumObj, v) {
  for (var k in enumObj) { try { if (enumObj[k] === v) return k; } catch (e) {} }
  return String(v);
}
// Áp đường cong cubic-bezier c = [x1, y1, x2, y2] cho đoạn giữa key k1 và key k2 (k2 = k1 + 1):
// ease ra của k1 và ease vào của k2, phía còn lại của mỗi key giữ nguyên.
function __curveSegment(p, k1, k2, c) {
  var t1 = p.keyTime(k1), t2 = p.keyTime(k2), dt = t2 - t1;
  if (dt <= 0) return;
  var v1 = p.keyValue(k1), v2 = p.keyValue(k2), dims = __easeDims(p), diffs = [];
  if (v1 instanceof Array) {
    if (dims === 1) { // spatial hoặc màu: một ease theo độ dài quãng đường
      var sum = 0;
      for (var i = 0; i < v1.length; i++) sum += (v2[i] - v1[i]) * (v2[i] - v1[i]);
      diffs = [Math.sqrt(sum)];
    } else for (var j = 0; j < dims; j++) diffs.push(v2[j] - v1[j]);
  } else diffs = [v2 - v1];
  var oi = Math.max(0.1, Math.min(100, c[0] * 100)), ii = Math.max(0.1, Math.min(100, (1 - c[2]) * 100));
  var os = c[1] / Math.max(c[0], 0.01), is = (1 - c[3]) / Math.max(1 - c[2], 0.01);
  var outE = [], inE = [];
  for (var d = 0; d < diffs.length; d++) {
    var avg = diffs[d] / dt;
    outE.push(new KeyframeEase(avg * os, oi));
    inE.push(new KeyframeEase(avg * is, ii));
  }
  p.setInterpolationTypeAtKey(k1, p.keyInInterpolationType(k1), KeyframeInterpolationType.BEZIER);
  p.setInterpolationTypeAtKey(k2, KeyframeInterpolationType.BEZIER, p.keyOutInterpolationType(k2));
  p.setTemporalEaseAtKey(k1, p.keyInTemporalEase(k1), outE);
  p.setTemporalEaseAtKey(k2, inE, p.keyOutTemporalEase(k2));
}

// Áp đường cong cho mọi đoạn liền kề trong danh sách key (đã sắp xếp tăng dần).
function __curveKeys(p, keys, c) {
  for (var i = 0; i + 1 < keys.length; i++) {
    if (keys[i + 1] === keys[i] + 1) __curveSegment(p, keys[i], keys[i + 1], c);
  }
}

// ===== Lớp chuyển động: màu nhãn keyframe theo vai trò (AE 22.6+: setLabelAtKey; bản cũ bỏ qua) =====
var __ROLE_LABEL = { "in": 9, "out": 1, "action": 2, "camera": 8, "secondary": 5, "loop": 14, "transition": 11 };
function __roleOfLabel(lb) {
  for (var r in __ROLE_LABEL) if (__ROLE_LABEL[r] === lb) return r;
  return lb ? "label" + lb : null;
}
function __keyLabelOf(p, k) { try { return p.keyLabel(k); } catch (e) { return 0; } }
function __setKeyRole(p, k, role) {
  if (!role || !__ROLE_LABEL[role]) return false;
  try { p.setLabelAtKey(k, __ROLE_LABEL[role]); return true; } catch (e) { return false; }
}
// Thời điểm làm tròn vào đúng frame của comp
function __snapT(c, t) { var fd = c.frameDuration; return Math.round(t / fd) * fd; }
function __valEq(a, b) {
  if (a instanceof Array) { for (var i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-6) return false; return true; }
  if (typeof a === "number") return Math.abs(a - b) <= 1e-6;
  try { return a.toSource() === b.toSource(); } catch (e) { return a === b; }
}
// Đoán vai trò của đoạn giữa key k1 và k2 (k2 = k1 + 1)
function __autoRole(l, p, k1, k2) {
  if (l.matchName === "ADBE Camera Layer") return "camera";
  var mn = p.matchName, v1 = p.keyValue(k1), v2 = p.keyValue(k2);
  function mag(v) { return v instanceof Array ? Math.max(Math.abs(v[0]), Math.abs(v[1])) : Math.abs(v); }
  if (typeof v1 === "number" || v1 instanceof Array) {
    if (mn === "ADBE Opacity" || mn === "ADBE Scale" || mn === "ADBE Vector Trim End" || mn === "ADBE Text Percent Offset") {
      if (mag(v1) <= 5 && mag(v2) > mag(v1)) return "in";
      if (mag(v2) <= 5 && mag(v1) > mag(v2)) return "out";
    }
  }
  var t1 = p.keyTime(k1), t2 = p.keyTime(k2);
  // chuyển động đầu tiên ngay khi layer xuất hiện = vào; cuối cùng sát lúc layer kết thúc = ra
  if (k1 === 1 && t1 <= l.inPoint + 0.25) return "in";
  if (k2 === p.numKeys && t2 >= l.outPoint - 0.5 && k1 > 1) return "out";
  return "action";
}
// Gán màu cho mọi đoạn có thay đổi trên property p (chỉ key chưa có màu nếu onlyUnlabeled). Trả về {role: số key}.
function __labelProp(l, p, onlyUnlabeled, forceRole, tFrom, tTo) {
  var cnt = {};
  if (!p.numKeys) return cnt;
  for (var k = 1; k <= p.numKeys; k++) {
    var t = p.keyTime(k);
    if (tFrom !== undefined && (t < tFrom - 1e-4 || t > tTo + 1e-4)) continue;
    if (onlyUnlabeled && __keyLabelOf(p, k)) continue;
    var role = forceRole;
    if (!role) {
      // key thuộc đoạn nó KẾT THÚC (đích của chuyển động trước); key đầu thuộc đoạn nó bắt đầu
      if (k > 1 && !__valEq(p.keyValue(k - 1), p.keyValue(k))) role = __autoRole(l, p, k - 1, k);
      else if (k < p.numKeys) role = __autoRole(l, p, k, k + 1);
      else role = "action";
    }
    if (__setKeyRole(p, k, role)) cnt[role] = (cnt[role] || 0) + 1;
  }
  return cnt;
}
function __labelLayer(l, onlyUnlabeled) {
  var total = {};
  __walkProps(l, function (p) {
    if (p.propertyType !== PropertyType.PROPERTY || !p.numKeys || p.matchName === "ADBE Marker") return;
    var c = __labelProp(l, p, onlyUnlabeled);
    for (var r in c) total[r] = (total[r] || 0) + c[r];
  }, 8);
  return total;
}
// ===== end runtime =====
