// Tự cập nhật panel từ GitHub Release: kiểm tra bản mới, tải Claude-AE-Panel-v*.zip, giải nén đè lên thư mục extension.
// Dùng https của Node (CEP) để theo được redirect sang máy chủ tải file của GitHub. Repo public nên không cần đăng nhập.
import https from "https";
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";

export const REPO = "hdhai03/after-effects-mcp";
export const BUNDLE_ID = "com.hdhai.ae.claude";

/** So sánh "1.10.0" với "v1.9.2": >0 nếu a mới hơn. */
export function compareVersions(a, b) {
  const pa = String(a).replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Đường dẫn từ getSystemPath("extension") của CEP (có thể là file:///… và mã hoá URL) → đường dẫn hệ thống. */
export function normalizeExtensionPath(p) {
  let s = decodeURIComponent(String(p || "")).replace(/^file:\/\//, "");
  if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1); // /C:/… trên Windows
  return s;
}

export function pickAssets(release) {
  const assets = release.assets || [];
  return {
    panel: assets.find((a) => /^Claude-AE-Panel-v.*\.zip$/.test(a.name)) || null,
    mcpb: assets.find((a) => /\.mcpb$/.test(a.name)) || null,
  };
}

/**
 * URL → object cấu hình cho http(s).get. Không đưa thẳng object URL vào http.get: trong panel CEP (--mixed-context)
 * `URL` toàn cục là URL của trình duyệt, Node không nhận ra và coi nó như options → mất đường dẫn (request về "/").
 */
export function requestOptions(url, headers) {
  const u = new URL(String(url));
  return {
    protocol: u.protocol,
    hostname: u.hostname.replace(/^\[|\]$/g, ""),
    port: u.port ? Number(u.port) : undefined,
    path: (u.pathname || "/") + (u.search || ""),
    headers,
  };
}

function request(url, { accept = "application/vnd.github+json", hops = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const opts = requestOptions(url, { "User-Agent": "claude-ae-panel", Accept: accept });
    const lib = opts.protocol === "http:" ? http : https;
    const req = lib.get(opts, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hops > 5) return reject(new Error("Quá nhiều lần chuyển hướng khi tải."));
        const next = new URL(res.headers.location, url).toString();
        return resolve(request(next, { accept, hops: hops + 1 }));
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.setTimeout(60000, () => req.destroy(new Error("Hết thời gian chờ GitHub.")));
  });
}

/** @returns {Promise<{ version: string, tag: string, url: string, notes: string, assets: { panel: any, mcpb: any } }>} */
export async function getLatestRelease({ apiBase = "https://api.github.com" } = {}) {
  const r = await request(`${apiBase}/repos/${REPO}/releases/latest`);
  if (r.status === 404) throw new Error("Chưa có bản phát hành nào trên GitHub.");
  if (r.status === 403 || r.status === 429) throw new Error("GitHub tạm giới hạn số lần kiểm tra. Thử lại sau ít phút.");
  if (r.status !== 200) throw new Error(`GitHub trả về lỗi ${r.status}.`);
  let rel;
  try { rel = JSON.parse(r.body.toString("utf8")); } catch { throw new Error("Phản hồi của GitHub không đọc được."); }
  if (!rel || typeof rel.tag_name !== "string") throw new Error("Phản hồi của GitHub không phải bản phát hành (kiểm tra kết nối mạng / proxy).");
  return { version: rel.tag_name.replace(/^v/, ""), tag: rel.tag_name, url: rel.html_url, notes: rel.body || "", assets: pickAssets(rel) };
}

const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, { windowsHide: true }, (e, out, err) => (e ? rej(new Error(err || e.message)) : res(out))));

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name), d = path.join(dst, name);
    if (fs.statSync(s).isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

/**
 * Tải zip của panel và chép đè lên thư mục extension đang chạy.
 * @param {{ asset: { url: string, name: string }, extensionDir: string, onProgress?: (s: string) => void }} opts
 */
export async function installPanelUpdate({ asset, extensionDir, onProgress = () => {} }) {
  if (!fs.existsSync(path.join(extensionDir, "CSXS", "manifest.xml")) || !fs.readFileSync(path.join(extensionDir, "CSXS", "manifest.xml"), "utf8").includes(BUNDLE_ID)) {
    throw new Error(`Không nhận ra thư mục panel (${extensionDir}); không cập nhật để tránh ghi nhầm chỗ.`);
  }
  if (fs.existsSync(path.join(extensionDir, "src")) || fs.existsSync(path.join(extensionDir, "..", "package.json"))) {
    throw new Error("Panel đang chạy từ thư mục mã nguồn (bản dev): cập nhật bằng git pull + npm run install-panel.");
  }
  onProgress("Đang tải…");
  const r = await request(asset.url, { accept: "application/octet-stream" });
  if (r.status !== 200) throw new Error(`Tải ${asset.name} lỗi ${r.status}.`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ae-claude-update-"));
  const zip = path.join(tmp, asset.name);
  fs.writeFileSync(zip, r.body);
  onProgress("Đang giải nén…");
  const outDir = path.join(tmp, "x");
  fs.mkdirSync(outDir);
  if (process.platform === "win32") await run("tar", ["-xf", zip, "-C", outDir]);
  else await run("/usr/bin/unzip", ["-q", "-o", zip, "-d", outDir]);
  const src = path.join(outDir, BUNDLE_ID);
  if (!fs.existsSync(path.join(src, "CSXS", "manifest.xml")) || !fs.existsSync(path.join(src, "dist", "panel.js"))) {
    throw new Error("File cập nhật không đúng cấu trúc (thiếu CSXS/manifest.xml hoặc dist/panel.js).");
  }
  onProgress("Đang cài…");
  copyDir(src, extensionDir);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  return true;
}

/** Mở link trong trình duyệt mặc định. */
export function openUrl(url) {
  const cep = typeof window !== "undefined" && window.cep && window.cep.util;
  if (cep && cep.openURLInDefaultBrowser) return cep.openURLInDefaultBrowser(url);
  if (process.platform === "win32") execFile("cmd", ["/c", "start", "", url], { windowsHide: true });
  else execFile("open", [url]);
}
