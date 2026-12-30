// ae_open_link: đọc ảnh xem trước của trang, tải file trực tiếp, chặn mạng nội bộ. Dùng máy chủ HTTP cục bộ.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-claude-data-"));
process.env.AE_MCP_DATA_DIR = dataDir;
const { createTools } = await import("../server/tools.js");
const { checkUrl, isPrivateIp, parsePreview, pinVideo } = await import("../server/tools-link.js");
const tool = createTools({ runJsx: async () => ({}), workDir: os.tmpdir() }).find((t) => t.name === "ae_open_link");
const open = async (url) => { const r = await tool.handler({ url }); return { ...JSON.parse(r.content[0].text), image: r.content.find((c) => c.type === "image") }; };

for (const u of ["http://127.0.0.1/", "http://2130706433/", "http://[::1]/", "http://10.0.0.5/x", "http://localhost:3000", "http://nas.local/", "http://router/", "file:///etc/passwd", "https://u:p@pinterest.com/"]) assert.throws(() => checkUrl(u), Error, u);
checkUrl("https://www.pinterest.com/pin/1/");
assert.deepEqual(["8.8.8.8", "192.168.1.1", "172.20.0.1", "169.254.169.254", "::ffff:127.0.0.1", "fd00::1", "2606:4700::1111"].map(isPrivateIp), [false, true, true, true, true, true, false]);
await assert.rejects(open("http://127.0.0.1:1/"), /nội bộ/);
console.log("ok - chỉ mở link http(s) công cộng");

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64");
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(64)]);
const page = (m) => `<html><head><title>x</title>${m}</head></html>`;
const routes = {
  "/pin": [200, "text/html", page(`<meta content="Poster &amp;amp; &#39;grid&#39;" name="og:title" property="og:title"/><meta content="/i.png?a=1&amp;b=2" property="og:image"/>`)],
  "/film": [200, "text/html", page(`<meta property='og:image' content='/i.png'><meta property="og:type" content="video.other"><meta property="og:video" content="https://player.x/embed/1"><meta property="og:video:type" content="text/html">`)],
  "/clip": [200, "text/html", page(`<meta property="og:video" content="/v.mp4"><meta property="og:image" content="/i.png">`)],
  "/ld": [200, "text/html", page(`<meta property="og:image" content="/i.png"><script data-x="1" type="application/ld+json">{bad json</script><script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"VideoObject","caption":{"@type":"MediaObject","contentUrl":""},"contentUrl":"/v.mp4"}]}</script>`)],
  "/hls": [200, "text/html", page(`<meta property="og:image" content="/i.png"><script type="application/ld+json">{"@type":"VideoObject","contentUrl":"/v.m3u8"}</script>`)],
  "/i.png": [200, "text/plain", png], "/v.mp4": [200, "video/mp4", mp4], "/none": [200, "text/html", page("")], "/login": [403, "text/html", "no"], "/short": [302, "/pin"],
};
const srv = http.createServer((q, s) => { const r = routes[q.url.split("?")[0]]; if (r[0] === 302) { s.writeHead(302, { Location: r[1] }); return s.end(); } s.writeHead(r[0], { "Content-Type": r[1] }); s.end(r[2]); });
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${srv.address().port}`;
process.env.AE_LINK_ALLOW_LOCAL = "1";
let r = await open(base + "/short"); // link rút gọn như pin.it
assert.deepEqual([r.title, r.image.mimeType, r.videoFile], ["Poster & 'grid'", "image/png", undefined]);
assert.ok(fs.readFileSync(r.imageFile).equals(png) && r.imageFile.startsWith(path.join(dataDir, "references", "links")));
assert.match((await open(base + "/film")).note, /ẢNH BÌA/);
r = await open(base + "/clip");
assert.ok(r.videoFile.endsWith(".mp4") && /ae_reference_scan/.test(r.next) && !r.note);
r = await open(base + "/ld"); // pin video Pinterest: file nằm trong JSON-LD
assert.ok(r.videoFile && fs.readFileSync(r.videoFile).equals(mp4) && r.image && /ae_reference_frames/.test(r.next));
r = await open(base + "/hls");
assert.ok(!r.videoFile && /ẢNH BÌA/.test(r.note), "không tải stream");
r = await open(base + "/i.png");
assert.ok(r.image && !r.note);
await assert.rejects(open(base + "/none"), /không có ảnh xem trước/);
await assert.rejects(open(base + "/login"), /HTTP 403.*chụp màn hình/);
assert.equal(parsePreview(page(""), base).image, null);
// Pinterest: link mp4 trong dữ liệu trình phát; hai video khác nhau trên trang → không đoán
const h1 = "99d74b4890d46548bd52b7b5ebfcd935", h2 = "8993a572686296c6575d470e3357b1f5";
const mk = (h, q, t = "") => `"https:\\/\\/v1.pinimg.com\\/videos\\/${q}\\/99\\/d7\\/4b\\/${h}${t}.mp4"`;
const want = `https://v1.pinimg.com/videos/mc/720p/99/d7/4b/${h1}.mp4`;
assert.equal(pinVideo(mk(h1, "iht/hevcMp4V2", "_t1") + mk(h1, "mc/720p")), want);
assert.equal(pinVideo(mk(h1, "mc/720p") + mk(h2, "mc/720p")), null);
assert.equal(parsePreview(mk(h1, "mc/720p"), "https://in.pinterest.com/pin/1/").video, want);
assert.equal(parsePreview(mk(h1, "mc/720p"), "https://blog.example.com/").video, null);
delete process.env.AE_LINK_ALLOW_LOCAL;
srv.close();
fs.rmSync(dataDir, { recursive: true, force: true });
console.log("ok - trang có ảnh xem trước, link rút gọn, video bìa, file trực tiếp, trang chặn\n\n2 test link ref ok");
