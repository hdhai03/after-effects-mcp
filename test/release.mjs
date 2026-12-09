// Kiểm tra file phát hành (dist/release) và cơ chế tự cập nhật của panel, không cần mạng / AE.
// Chạy: npm run test:release  (build dist/release trước)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLatestRelease, installPanelUpdate, compareVersions, normalizeExtensionPath, pickAssets } from "../panel/src/updater.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const v = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const zipPath = path.join(root, `dist/release/Claude-AE-Panel-v${v}.zip`);
assert.ok(fs.existsSync(zipPath), "chạy npm run release:build trước");
assert.ok(fs.existsSync(path.join(root, `dist/release/After-Effects-MCP-v${v}.mcpb`)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ae-release-test-"));

// 1. Script cài trên Mac: HOME giả, lệnh defaults/xattr giả
const unz = path.join(tmp, "unz");
execFileSync("unzip", ["-q", zipPath, "-d", unz]);
const bin = path.join(tmp, "bin");
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "defaults"), `#!/bin/sh\necho "$@" >> "${tmp}/defaults.log"\n`, { mode: 0o755 });
fs.writeFileSync(path.join(bin, "xattr"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
const home = path.join(tmp, "home");
fs.mkdirSync(home);
try {
  execFileSync("bash", [path.join(unz, "Cai dat tren Mac.command")], {
    env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
    input: "x",
    stdio: ["pipe", "pipe", "pipe"],
  });
} catch (e) {
  if (!fs.existsSync(path.join(home, "Library"))) throw e; // `read` hết input → mã thoát khác 0, không sao
}
const installed = path.join(home, "Library/Application Support/Adobe/CEP/extensions/com.hdhai.ae.claude");
for (const f of ["CSXS/manifest.xml", "dist/panel.js", "index.html", "style.css"]) assert.ok(fs.existsSync(path.join(installed, f)), f);
assert.match(fs.readFileSync(path.join(tmp, "defaults.log"), "utf8"), /write com\.adobe\.CSXS\.12 PlayerDebugMode 1/);
console.log("ok - script cài trên Mac chép đúng 4 mục và bật PlayerDebugMode");

// 2. Tự cập nhật: GitHub API giả, asset chuyển hướng sang URL tải như GitHub
const seen = [];
const server = http.createServer((req, res) => {
  seen.push({ url: req.url, auth: req.headers.authorization || null, accept: req.headers.accept });
  const base = `http://127.0.0.1:${server.address().port}`;
  if (req.url === "/repos/hdhai03/after-effects-mcp/releases/latest") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({
      tag_name: "v99.0.0",
      html_url: "https://github.com/hdhai03/after-effects-mcp/releases/tag/v99.0.0",
      body: "notes",
      assets: [
        { name: "After-Effects-MCP-v99.0.0.mcpb", url: `${base}/asset/1` },
        { name: "Claude-AE-Panel-v99.0.0.zip", url: `${base}/asset/2` },
      ],
    }));
  }
  if (req.url === "/asset/2") { res.writeHead(302, { Location: "/download/panel.zip?sig=x" }); return res.end(); }
  if (req.url.startsWith("/download/panel.zip")) { res.writeHead(200); return res.end(fs.readFileSync(zipPath)); }
  res.writeHead(404);
  res.end();
});
// Chưa có release → báo rõ
const empty = http.createServer((req, res) => { res.writeHead(404); res.end("{}"); });
await new Promise((r) => empty.listen(0, "127.0.0.1", r));
await assert.rejects(getLatestRelease({ apiBase: `http://127.0.0.1:${empty.address().port}` }), /Chưa có bản phát hành/);
empty.close();
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const apiBase = `http://127.0.0.1:${server.address().port}`;
// Giả lập panel CEP (--mixed-context): `URL` toàn cục là URL của trình duyệt, không phải class URL của Node.
// http.get không nhận ra object này → nếu đưa thẳng vào, request sẽ đi về "/" (lỗi của v1.5–1.6.1).
const NodeURL = globalThis.URL;
globalThis.URL = class BrowserURL {
  constructor(u, base) {
    const n = new NodeURL(u, base);
    for (const k of ["href", "protocol", "host", "hostname", "port", "pathname", "search", "hash", "origin"]) this[k] = n[k];
  }
  toString() { return this.href; }
};
// Node trong CEP (cũ hơn) chỉ nhận object URL của chính Node; object khác bị coi là options và tham số thứ 2
// ({headers}) bị hiểu thành callback → phản hồi không bao giờ được xử lý, nút "Kiểm tra cập nhật" treo mãi.
// Bắt chước hành vi đó: chỉ chấp nhận http.get(options có `path`, callback).
const realGet = http.get;
http.get = function (input, cb) {
  if (typeof input !== "object" || typeof input.path !== "string" || typeof cb !== "function") {
    throw new Error("updater phải gọi http.get(options có path, callback) để chạy được trên Node của CEP");
  }
  return realGet.call(this, input, cb);
};
try {
  const rel = await getLatestRelease({ apiBase });
  assert.ok(seen.some((x) => x.url === "/repos/hdhai03/after-effects-mcp/releases/latest"), "phải gọi đúng đường dẫn API");
  assert.equal(rel.version, "99.0.0");
  assert.equal(rel.assets.panel.name, "Claude-AE-Panel-v99.0.0.zip");

  // Bản "cũ" đang cài: panel.js khác
  const ext = path.join(tmp, "Adobe/CEP/extensions/com.hdhai.ae.claude");
  fs.cpSync(installed, ext, { recursive: true });
  fs.writeFileSync(path.join(ext, "dist/panel.js"), "// bản cũ");
  const steps = [];
  await installPanelUpdate({ asset: rel.assets.panel, extensionDir: ext, onProgress: (s) => steps.push(s) });
  assert.equal(fs.readFileSync(path.join(ext, "dist/panel.js"), "utf8"), fs.readFileSync(path.join(installed, "dist/panel.js"), "utf8"));
  assert.deepEqual(steps, ["Đang tải…", "Đang giải nén…", "Đang cài…"]);
  assert.equal(seen.find((s) => s.url === "/asset/2").accept, "application/octet-stream");
  assert.ok(seen.every((s) => s.auth === null), "không gửi thông tin đăng nhập nào");
  console.log("ok - panel tìm thấy bản mới, tải (qua chuyển hướng) và cài đè lên bản cũ");

  await assert.rejects(installPanelUpdate({ asset: rel.assets.panel, extensionDir: tmp }), /Không nhận ra thư mục panel/);
  await assert.rejects(installPanelUpdate({ asset: rel.assets.panel, extensionDir: path.join(root, "panel") }), /bản dev/);
  console.log("ok - từ chối cập nhật vào thư mục lạ / thư mục mã nguồn");
} finally {
  server.close();
  globalThis.URL = NodeURL;
  http.get = realGet;
}

assert.ok(compareVersions("1.10.0", "v1.9.9") > 0 && compareVersions("1.5.0", "1.5.0") === 0 && compareVersions("1.4.9", "1.5") < 0);
assert.equal(normalizeExtensionPath("file:///Users/a%20b/Library/x"), "/Users/a b/Library/x");
assert.equal(normalizeExtensionPath("file:///C:/Users/x/AppData"), "C:/Users/x/AppData");
assert.deepEqual(pickAssets({ assets: [] }), { panel: null, mcpb: null });
console.log("ok - so sánh phiên bản, đường dẫn extension");
fs.rmSync(tmp, { recursive: true, force: true });
