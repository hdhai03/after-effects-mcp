// Cài panel vào thư mục extension CEP của Adobe và bật PlayerDebugMode (cần cho extension chưa ký).
// Dùng: npm run install-panel   (AE_CEP_DIR=... để cài vào thư mục khác, --no-debug-mode để bỏ bước bật debug)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ID = "com.hdhai.ae.claude";
const platform = process.platform;

function extensionsDir() {
  if (process.env.AE_CEP_DIR) return process.env.AE_CEP_DIR;
  if (platform === "darwin") return path.join(os.homedir(), "Library/Application Support/Adobe/CEP/extensions");
  if (platform === "win32") return path.join(process.env.APPDATA, "Adobe/CEP/extensions");
  throw new Error("Chỉ hỗ trợ macOS và Windows. Dùng AE_CEP_DIR để chỉ định thư mục.");
}

if (!fs.existsSync(path.join(root, "panel/dist/panel.js"))) {
  throw new Error("Chưa build panel. Chạy: npm run build:panel");
}

const dest = path.join(extensionsDir(), ID);
fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
for (const item of ["CSXS", "dist", "index.html", "style.css"]) {
  fs.cpSync(path.join(root, "panel", item), path.join(dest, item), { recursive: true });
}
console.log(`Đã cài panel vào: ${dest}`);

if (!process.argv.includes("--no-debug-mode")) {
  for (const v of [11, 12, 13]) {
    try {
      if (platform === "darwin") execFileSync("defaults", ["write", `com.adobe.CSXS.${v}`, "PlayerDebugMode", "1"]);
      else if (platform === "win32") execFileSync("reg", ["add", `HKCU\\Software\\Adobe\\CSXS.${v}`, "/v", "PlayerDebugMode", "/t", "REG_SZ", "/d", "1", "/f"]);
    } catch (e) {
      console.warn(`Không bật được PlayerDebugMode cho CSXS.${v}: ${e.message}`);
    }
  }
  console.log("Đã bật PlayerDebugMode (cho phép extension chưa ký).");
}
console.log("Khởi động lại After Effects, rồi mở Window → Extensions → Claude.");
