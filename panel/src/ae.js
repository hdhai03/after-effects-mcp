// Chạy ExtendScript trong AE từ panel CEP (window.__adobe_cep__.evalScript), không cần osascript.
import RUNTIME from "../../server/runtime.jsx"; // esbuild nạp file này dưới dạng chuỗi
import { buildScript, unwrapResult } from "../../server/jsx.js";
import { SELECTION_JSX } from "../../server/tools-motion.js";

// AE không trả lời khi có hộp thoại đang mở, hoặc khi đang bận (render, "Cache Frames When Idle", preview).
// Báo cho UI khi một lệnh NGƯỜI DÙNG đang chờ chạy quá lâu; lệnh nền (đọc selection định kỳ) thì im lặng.
const SLOW_MS = 8000;
const slowListeners = new Set();
/** fn(startedAt | null): thời điểm lệnh đang chờ bắt đầu, null = AE đã trả lời. */
export function onSlow(fn) { slowListeners.add(fn); return () => slowListeners.delete(fn); }
let pending = 0;
export const isBusy = () => pending > 0;

function evalRaw(script, background) {
  return new Promise((resolve, reject) => {
    const cep = typeof window !== "undefined" && window.__adobe_cep__;
    if (!cep) return reject(new Error("Panel không chạy trong After Effects (không có CEP)."));
    pending++;
    const startedAt = Date.now();
    let slow = false, counted = true;
    const release = () => { if (counted) { counted = false; pending--; } };
    const timer = setTimeout(() => {
      // Lệnh nền: thôi chờ để không giữ hàng đợi của lệnh người dùng (kết quả tới muộn thì bỏ).
      if (background) {
        setTimeout(release, 60000); // lỡ AE không bao giờ gọi lại: cho đọc selection tiếp
        return reject(new Error("AE đang bận."));
      }
      slow = true;
      slowListeners.forEach((f) => f(startedAt));
    }, SLOW_MS);
    cep.evalScript(script, (r) => {
      clearTimeout(timer);
      release();
      if (slow) slowListeners.forEach((f) => f(null));
      resolve(r);
    });
  });
}

// AE chỉ chạy một script tại một thời điểm: xếp hàng để kết quả không lẫn nhau.
let queue = Promise.resolve();

export function runJsx(body, { undoName = "Claude", background = false } = {}) {
  const job = queue.then(async () => {
    const raw = await evalRaw(buildScript(RUNTIME, body, { undoName }), background);
    if (raw == null || raw === "EvalScript error.") throw new Error("After Effects không chạy được script (EvalScript error).");
    let res;
    try { res = JSON.parse(raw); } catch { throw new Error("Không đọc được kết quả từ AE: " + String(raw).slice(0, 300)); }
    return unwrapResult(res);
  });
  queue = job.catch(() => {});
  return job;
}

// ---- Truy vấn chỉ đọc cho UI (không tạo undo group) ----

// Comp đang mở, layer và property/effect đang được chọn (cùng đoạn JSX với tool ae_get_selection).
export function getSelection({ background = false } = {}) {
  return runJsx(SELECTION_JSX, { undoName: null, background });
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
