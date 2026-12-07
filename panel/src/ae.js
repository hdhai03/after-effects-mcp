// Chạy ExtendScript trong AE từ panel CEP (window.__adobe_cep__.evalScript), không cần osascript.
import RUNTIME from "../../server/runtime.jsx"; // esbuild nạp file này dưới dạng chuỗi
import { buildScript, unwrapResult } from "../../server/jsx.js";

function evalRaw(script) {
  return new Promise((resolve, reject) => {
    const cep = typeof window !== "undefined" && window.__adobe_cep__;
    if (!cep) return reject(new Error("Panel không chạy trong After Effects (không có CEP)."));
    cep.evalScript(script, resolve);
  });
}

// AE chỉ chạy một script tại một thời điểm: xếp hàng để kết quả không lẫn nhau.
let queue = Promise.resolve();

export function runJsx(body, { undoName = "Claude" } = {}) {
  const job = queue.then(async () => {
    const raw = await evalRaw(buildScript(RUNTIME, body, { undoName }));
    if (raw == null || raw === "EvalScript error.") throw new Error("After Effects không chạy được script (EvalScript error).");
    let res;
    try { res = JSON.parse(raw); } catch { throw new Error("Không đọc được kết quả từ AE: " + String(raw).slice(0, 300)); }
    return unwrapResult(res);
  });
  queue = job.catch(() => {});
  return job;
}

// ---- Truy vấn chỉ đọc cho UI (không tạo undo group) ----

// Comp đang mở, layer và property/effect đang được chọn.
export function getSelection() {
  return runJsx(
    `
  var a = app.project.activeItem;
  if (!(a && a instanceof CompItem)) return { comp: null, layers: [], props: [] };
  var out = { comp: a.name, time: a.time, layers: [], props: [] };
  var sl = a.selectedLayers;
  for (var i = 0; i < sl.length; i++) out.layers.push({ index: sl[i].index, name: sl[i].name, type: sl[i].matchName });
  var sp = a.selectedProperties;
  for (var j = 0; j < sp.length && j < 40; j++) {
    var p = sp[j], path = [], q = p;
    while (q.parentProperty) {
      var par = q.parentProperty;
      // trong group đánh số (Effects, Contents, Masks) dùng tên để phân biệt các bản; còn lại dùng matchName
      path.unshift(par.propertyType === PropertyType.INDEXED_GROUP ? q.name : q.matchName);
      q = par;
    }
    var kind = p.propertyType === PropertyType.PROPERTY ? "property" : "group";
    if (p.parentProperty && p.parentProperty.matchName === "ADBE Effect Parade") kind = "effect";
    if (p.parentProperty && p.parentProperty.matchName === "ADBE Mask Parade") kind = "mask";
    out.props.push({ kind: kind, name: p.name, matchName: p.matchName, path: path, layerIndex: q.index, layerName: q.name });
  }
  return out;
`,
    { undoName: null }
  );
}

// Mọi layer (kèm effect) của comp đang mở, cho danh sách gợi ý khi gõ @.
export function listLayers() {
  return runJsx(
    `
  var a = app.project.activeItem;
  if (!(a && a instanceof CompItem)) return { comp: null, layers: [] };
  var out = { comp: a.name, layers: [] };
  for (var i = 1; i <= a.numLayers; i++) {
    var l = a.layer(i), fx = [];
    var parade = l.property("ADBE Effect Parade");
    if (parade) for (var k = 1; k <= parade.numProperties; k++) fx.push({ name: parade.property(k).name, matchName: parade.property(k).matchName });
    out.layers.push({ index: l.index, name: l.name, type: l.matchName, effects: fx });
  }
  return out;
`,
    { undoName: null }
  );
}

// Chọn layer trong AE khi người dùng bấm vào mention trong chat.
export function revealLayer(comp, index) {
  return runJsx(
    `
  var c = findComp(${JSON.stringify(comp)});
  for (var i = 1; i <= c.numLayers; i++) c.layer(i).selected = false;
  var l = findLayer(c, ${JSON.stringify(index)});
  l.selected = true;
  c.openInViewer();
  return true;
`,
    { undoName: null }
  );
}
