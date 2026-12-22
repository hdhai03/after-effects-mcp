// Gửi file .jsx sang After Effects đang chạy và đợi kết quả (file JSON do script ghi ra).
//   macOS  : osascript → tell application "Adobe After Effects 20xx" to DoScriptFile (chờ tới khi script chạy xong)
//   Windows: AfterFX.exe -r <file.jsx> (chuyển script cho AE đang mở rồi thoát ngay) → đợi file kết quả xuất hiện
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const defaultExec = (cmd, args, opts) =>
  new Promise((res, rej) => execFile(cmd, args, { windowsHide: true, ...opts }, (e, stdout, stderr) => (e ? rej(Object.assign(e, { stdout, stderr })) : res({ stdout, stderr }))));

// ---------- macOS ----------
export function findAeAppMac(env = process.env, fsi = fs) {
  if (env.AE_APP_NAME && env.AE_APP_NAME.trim()) return env.AE_APP_NAME.trim();
  const dirs = fsi.readdirSync("/Applications").filter((d) => /^Adobe After Effects/.test(d)).sort();
  for (const d of dirs.reverse()) {
    const full = path.join("/Applications", d);
    if (d.endsWith(".app")) return d.replace(/\.app$/, "");
    try {
      const app = fsi.readdirSync(full).find((f) => /^Adobe After Effects.*\.app$/.test(f));
      if (app) return app.replace(/\.app$/, "");
    } catch {}
  }
  throw new Error("Không tìm thấy Adobe After Effects trong /Applications. Hãy điền tên app trong phần cài đặt của extension.");
}

// ---------- Windows ----------
/**
 * Đường dẫn AfterFX.exe: AE_APP_NAME có thể là đường dẫn tới AfterFX.exe, tới thư mục cài AE, hoặc tên thư mục
 * ("Adobe After Effects 2025"); bỏ trống thì tìm bản mới nhất trong Program Files\Adobe.
 */
export function findAfterFxWin(env = process.env, fsi = fs) {
  const p = path.win32;
  const exeIn = (dir) => {
    for (const c of [p.join(dir, "Support Files", "AfterFX.exe"), p.join(dir, "AfterFX.exe")]) if (fsi.existsSync(c)) return c;
    return null;
  };
  const roots = [...new Set([env.ProgramW6432, env.ProgramFiles, "C:\\Program Files"].filter(Boolean))].map((r) => p.join(r, "Adobe"));
  const hint = (env.AE_APP_NAME || "").trim().replace(/^"|"$/g, "");
  if (hint) {
    if (/\.exe$/i.test(hint) && fsi.existsSync(hint)) return hint;
    const direct = fsi.existsSync(hint) ? exeIn(hint) : null;
    if (direct) return direct;
    for (const r of roots) { const e = exeIn(p.join(r, hint)); if (e) return e; }
    throw new Error(`Không tìm thấy AfterFX.exe theo cài đặt "${hint}". Điền đường dẫn đầy đủ, vd C:\\Program Files\\Adobe\\Adobe After Effects 2025\\Support Files\\AfterFX.exe`);
  }
  const found = [];
  for (const r of roots) {
    let names = [];
    try { names = fsi.readdirSync(r); } catch { continue; }
    for (const n of names) if (/^Adobe After Effects/i.test(n)) { const e = exeIn(p.join(r, n)); if (e) found.push({ n, e }); }
  }
  if (!found.length) throw new Error("Không tìm thấy After Effects trong Program Files\\Adobe. Điền đường dẫn AfterFX.exe trong phần cài đặt của extension.");
  // bản mới nhất: so số năm/phiên bản trong tên thư mục
  const ver = (n) => (n.match(/\d+(\.\d+)?/g) || ["0"]).map(Number);
  found.sort((a, b) => { const x = ver(a.n), y = ver(b.n); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; });
  return found[found.length - 1].e;
}

async function aeRunningWin(exec) {
  try {
    const { stdout } = await exec("tasklist", ["/FI", "IMAGENAME eq AfterFX.exe", "/NH"], { timeout: 8000 });
    return /AfterFX\.exe/i.test(stdout);
  } catch { return true; } // không kiểm tra được thì cứ thử gửi
}

/**
 * Chạy jsxPath trong AE, trả về khi outPath đã được ghi xong. Ném lỗi có hướng dẫn khi không gửi được / quá thời gian.
 * @param {{ jsxPath: string, outPath: string, timeoutMs: number, platform?: string, env?: object, exec?: Function, fsi?: object, pollMs?: number }} o
 */
export async function runScriptFile({ jsxPath, outPath, timeoutMs, platform = process.platform, env = process.env, exec = defaultExec, fsi = fs, pollMs = 150 }) {
  if (platform === "darwin") return runMac({ jsxPath, outPath, timeoutMs, env, exec, fsi });
  if (platform === "win32") return runWin({ jsxPath, outPath, timeoutMs, env, exec, fsi, pollMs });
  throw new Error(`Hệ điều hành ${platform} chưa được hỗ trợ (chỉ macOS và Windows).`);
}

async function runMac({ jsxPath, outPath, timeoutMs, env, exec, fsi }) {
  const appName = findAeAppMac(env, fsi);
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  // AppleScript mặc định chỉ chờ Apple Event 120 giây → bọc "with timeout" để lệnh dài (render) không bị cắt.
  const osa = `with timeout of ${Math.ceil(timeoutMs / 1000) + 5} seconds\ntell application "${esc(appName)}" to DoScriptFile "${esc(jsxPath)}"\nend timeout`;
  try {
    await exec("osascript", ["-e", osa], { timeout: timeoutMs + 10000 });
  } catch (e) {
    const dialogs = await openDialogsMac(exec);
    throw new Error(
      (dialogs ? `After Effects đang mở hộp thoại: ${dialogs}. Đóng hộp thoại rồi thử lại (lệnh vừa rồi có thể sẽ chạy sau khi hộp thoại đóng).\n` : "") +
        `Không gửi được lệnh sang ${appName}: ${e.killed ? `quá thời gian ${Math.round(timeoutMs / 1000)}s` : e.stderr || e.message}\n` +
        "Kiểm tra: After Effects đang mở; macOS đã cho phép Claude điều khiển After Effects (System Settings → Privacy & Security → Automation); không có hộp thoại nào đang chặn trong AE."
    );
  }
  if (!fsi.existsSync(outPath)) throw noResultError();
}

// Hộp thoại đang mở trong AE chặn mọi script: đọc tên cửa sổ qua System Events (cần quyền Accessibility; không có thì bỏ qua).
async function openDialogsMac(exec) {
  try {
    const { stdout } = await exec("osascript", ["-e",
      `tell application "System Events" to tell (first process whose name contains "After Effects") to get name of every window whose subrole is "AXDialog" or subrole is "AXSystemDialog"`], { timeout: 5000 });
    const t = String(stdout).trim();
    return t && t !== "missing value" ? t : null;
  } catch { return null; }
}

async function runWin({ jsxPath, outPath, timeoutMs, env, exec, fsi, pollMs }) {
  const exe = findAfterFxWin(env, fsi);
  // AfterFX.exe -r khi AE CHƯA mở sẽ khởi động AE mới → kiểm tra trước để báo rõ
  if (!(await aeRunningWin(exec))) throw new Error("After Effects chưa mở. Mở After Effects (và một project) rồi thử lại.");
  try {
    await exec(exe, ["-r", jsxPath], { timeout: 30000 });
  } catch (e) {
    // AfterFX.exe có thể trả mã khác 0 dù đã chuyển script; chỉ báo lỗi nếu không có kết quả
    if (e.code === "ENOENT") throw new Error(`Không chạy được ${exe}.`);
  }
  const deadline = Date.now() + timeoutMs;
  let last = -1;
  while (Date.now() < deadline) {
    if (fsi.existsSync(outPath)) {
      // đợi file ghi xong (kích thước đứng yên)
      const size = fsi.statSync(outPath).size;
      if (size > 0 && size === last) return;
      last = size;
    }
    await sleep(pollMs);
  }
  throw new Error(
    `After Effects không trả kết quả sau ${Math.round(timeoutMs / 1000)}s. Kiểm tra: After Effects đang mở và không có hộp thoại nào đang chặn; ` +
      "đã bật Edit → Preferences → Scripting & Expressions → “Allow Scripts to Write Files and Access Network”. " +
      "(Lệnh vừa rồi có thể sẽ chạy sau khi hộp thoại đóng.)"
  );
}

function noResultError() {
  return new Error(
    "After Effects chạy script nhưng không ghi được kết quả. Bật: Settings → Scripting & Expressions → " +
      "“Allow Scripts to Write Files and Access Network”, và đóng mọi hộp thoại đang mở trong AE."
  );
}
