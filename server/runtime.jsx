// ===== AE MCP runtime helpers (ExtendScript / ES3) =====
// Được nối vào đầu mỗi script mà MCP gửi sang After Effects.

function __aeJson(v) {
  var t = typeof v;
  if (v === null || v === undefined) return "null";
  if (t === "number") return isFinite(v) ? String(v) : "null";
  if (t === "boolean") return v ? "true" : "false";
  if (t === "string") {
    return '"' + v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
      .replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t") + '"';
  }
  if (v instanceof Array) {
    var a = [];
    for (var i = 0; i < v.length; i++) a.push(__aeJson(v[i]));
    return "[" + a.join(",") + "]";
  }
  if (t === "object") {
    var o = [];
    for (var k in v) {
      if (v.hasOwnProperty(k) && typeof v[k] !== "function") o.push(__aeJson(k) + ":" + __aeJson(v[k]));
    }
    return "{" + o.join(",") + "}";
  }
  return '"' + String(v) + '"';
}

function findComp(name) {
  if (!name) {
    if (app.project.activeItem && app.project.activeItem instanceof CompItem) return app.project.activeItem;
    throw new Error("Không có comp nào đang mở. Hãy truyền tên comp.");
  }
  for (var i = 1; i <= app.project.numItems; i++) {
    var it = app.project.item(i);
    if (it instanceof CompItem && it.name === name) return it;
  }
  throw new Error("Không tìm thấy comp: " + name);
}

function findLayer(comp, ref) {
  if (typeof ref === "number") return comp.layer(ref);
  var l = comp.layer(ref);
  if (!l) throw new Error("Không tìm thấy layer: " + ref);
  return l;
}

// path: mảng tên hoặc matchName, vd ["Transform","Position"] hoặc ["Effects","Gaussian Blur","Blurriness"]
function findProp(layer, path) {
  var p = layer;
  for (var i = 0; i < path.length; i++) {
    var next = p.property(path[i]);
    if (!next) throw new Error("Không tìm thấy property: " + path.slice(0, i + 1).join(" > "));
    p = next;
  }
  return p;
}

function rgb(hex) {
  hex = String(hex).replace("#", "");
  return [parseInt(hex.substr(0, 2), 16) / 255, parseInt(hex.substr(2, 2), 16) / 255, parseInt(hex.substr(4, 2), 16) / 255];
}

function layerInfo(l) {
  return {
    index: l.index, name: l.name, type: l.matchName,
    inPoint: l.inPoint, outPoint: l.outPoint, enabled: l.enabled,
    parent: l.parent ? l.parent.name : null
  };
}
// ===== end runtime =====
