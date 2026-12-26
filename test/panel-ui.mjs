// Test giao diện panel trong Chromium (Playwright) với CEP giả và Claude API giả lập (SSE).
// Chạy: npm run build:panel && node test/panel-ui.mjs [thư-mục-ảnh-chụp]
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { READ_ONLY_TOOLS } from "../server/tools.js";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shotDir = process.argv[2];

const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
const start = { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } };
const textBlock = (index, text) => [
  { type: "content_block_start", index, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index, delta: { type: "text_delta", text } },
  { type: "content_block_stop", index },
];
const end = (stop_reason) => [{ type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 20 } }, { type: "message_stop" }];

const responses = [
  sse([
    start,
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Người dùng muốn Glow mạnh hơn." } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "sig" } },
    { type: "content_block_stop", index: 0 },
    ...textBlock(1, "Mình tăng **Glow Intensity** của @Title/Glow."),
    { type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "toolu_1", name: "ae_set_property", input: {} } },
    { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"comp":"Main","layer":3,"properties":[{"propertyPath":["ADBE Effect Parade","Glow","Glow Intensity"],"value":2}]}' } },
    { type: "content_block_stop", index: 2 },
    ...end("tool_use"),
  ]),
  sse([start, ...textBlock(0, "Xong: Glow Intensity của @Title/Glow giờ là 2. Nền @BG giữ nguyên."), ...end("end_turn")]),
  sse([start, ...textBlock(0, "Panel đang ở chế độ chỉ đọc."), ...end("end_turn")]),
  sse([start, ...textBlock(0, "Ảnh ref là tiêu đề bay từ dưới lên."), ...end("end_turn")]),
  sse([start, ...textBlock(0, "Vẫn nhớ cuộc trò chuyện trước."), ...end("end_turn")]),
  sse([start, ...textBlock(0, "Đã học và lưu công thức."), ...end("end_turn")]),
];

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 380, height: 640 }, deviceScaleFactor: shotDir ? 2 : 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

// Phục vụ thư mục panel/ ở một origin giả
await page.route("http://panel.local/**", (route) => {
  const f = path.join(root, "panel", new URL(route.request().url()).pathname);
  route.fulfill({ body: fs.readFileSync(f), contentType: f.endsWith(".css") ? "text/css" : f.endsWith(".js") ? "text/javascript" : "text/html" });
});
const requests = [];
await page.route("https://api.anthropic.com/**", (route) => {
  requests.push({ headers: route.request().headers(), body: JSON.parse(route.request().postData()) });
  route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "request-id": "req_test" }, body: responses[requests.length - 1] });
});

await page.addInitScript(() => {
  localStorage.setItem("ae-claude-settings", JSON.stringify({ backend: "api", apiKey: "sk-ant-test" }));
  // fs trong bộ nhớ: kiểm tra được file lịch sử chat panel ghi ra
  const mem = (window.__fs = {});
  const stubs = {
    fs: {
      mkdtempSync: (p) => p + "x", mkdirSync() {}, existsSync: (p) => p in mem,
      writeFileSync: (p, d) => { mem[p] = String(d); }, readFileSync: (p) => { if (!(p in mem)) throw new Error("ENOENT " + p); return mem[p]; },
      renameSync: (a, b) => { mem[b] = mem[a]; delete mem[a]; }, unlinkSync: (p) => { delete mem[p]; }, statSync: () => ({ size: 0 }),
    },
    os: { tmpdir: () => "/tmp", homedir: () => "/Users/me" },
    path: { join: (...a) => a.join("/"), delimiter: ":", dirname: (p) => p.split("/").slice(0, -1).join("/") },
    child_process: { execFile() {}, spawn() { throw new Error("no spawn"); }, execFileSync: () => "" },
    http: {}, https: {},
    crypto: { createHash: () => ({ s: "", update(x) { this.s = x; return this; }, digest() { let h = 0; for (const ch of this.s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h.toString(16).padStart(16, "0"); } }) },
  };
  window.require = (m) => stubs[m];
  window.process = { platform: "darwin", env: {} };
  window.__scripts = [];
  window.__project = "/Users/me/a.aep";
  const selection = {
    get project() { return window.__project; },
    comp: "Main", time: 1.5,
    layers: [{ index: 3, name: "Title", type: "ADBE Text Layer" }, { index: 5, name: "BG", type: "ADBE AV Layer" }],
    props: [
      { kind: "group", name: "Effects", matchName: "ADBE Effect Parade", path: ["ADBE Effect Parade"], layerIndex: 3, layerName: "Title" },
      { kind: "effect", name: "Glow", matchName: "ADBE Glo2", path: ["ADBE Effect Parade", "Glow"], layerIndex: 3, layerName: "Title" },
    ],
  };
  const layers = { comp: "Main", layers: [
    { index: 1, name: "Logo", type: "ADBE AV Layer", effects: [{ name: "Drop Shadow", matchName: "ADBE Drop Shadow" }] },
    { index: 2, name: "Subtitle", type: "ADBE Text Layer", effects: [] },
    { index: 3, name: "Title", type: "ADBE Text Layer", effects: [{ name: "Glow", matchName: "ADBE Glo2" }] },
    { index: 5, name: "BG", type: "ADBE AV Layer", effects: [] },
  ] };
  window.__adobe_cep__ = {
    evalScript(script, cb) {
      window.__calls = (window.__calls || 0) + 1;
      if (window.__hang) { (window.__held ||= []).push(cb); return; } // AE bận: không gọi lại
      let result = { done: true };
      if (script.includes("selectedProperties")) result = JSON.parse(JSON.stringify(selection));
      else if (script.includes("parade.numProperties")) result = layers;
      else window.__scripts.push(script);
      setTimeout(() => cb(JSON.stringify({ ok: true, result })), 5);
    },
  };
});

await page.clock.install(); // thời gian vẫn trôi thật, cuối bài tua nhanh để thử lúc AE bận
await page.goto("http://panel.local/index.html");
await page.waitForSelector("#selection .chip");
const chips = await page.$$eval("#selection .chip:not(.learn):not(.tool)", (els) => els.map((e) => e.textContent));
assert.deepEqual(chips, ["@Title/Glow", "@BG"]);
const tools = await page.$$eval("#selection .chip.tool", (els) => els.map((e) => e.textContent));
assert.deepEqual(tools, ["🎨 Tô màu lớp", "🧹 Dọn keyframe"]);

// Gõ @ → chọn từ danh sách gợi ý
await page.click("#input");
await page.keyboard.type("Làm @ti");
await page.waitForSelector("#mention-popup .item");
const items = await page.$$eval("#mention-popup .item", (els) => els.map((e) => e.textContent));
assert.deepEqual(items, ["effectTitle/Glow", "layerTitle", "layerSubtitle"]);
if (shotDir) await page.screenshot({ path: path.join(shotDir, "panel-mention.png") });
await page.keyboard.press("Enter");
await page.keyboard.type("sáng hơn, giữ nguyên ");
await page.click("#selection .chip:nth-of-type(2)"); // @BG
assert.equal(await page.inputValue("#input"), "Làm @Title/Glow sáng hơn, giữ nguyên @BG ");

// Gửi → Claude gọi tool → trả lời
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelectorAll(".msg.assistant .text").length === 2);
await page.waitForSelector(".tool.ok");
if (shotDir) await page.screenshot({ path: path.join(shotDir, "panel-chat.png") });

assert.equal(requests.length, 2);
const first = requests[0].body;
assert.equal(first.model, "claude-opus-5-5");
assert.deepEqual(first.thinking, { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } });
assert.equal(first.output_config.effort, "medium");
assert.equal(await page.textContent(".msg.assistant .cost"), "Opus 5.5");
assert.equal(first.fallbacks, "default");
assert.match(requests[0].headers["anthropic-beta"], /server-side-fallback-2026-07-01/);
const { CORE_TOOLS } = await import(path.join(root, "server/tools.js"));
assert.equal(first.tools.length, CORE_TOOLS.size + 2); // tool cốt lõi + ae_tool_help + ae_call
assert.ok(first.tools.every((t) => t.eager_input_streaming === true));
const userText = first.messages[0].content;
assert.match(userText, /<ae_mentions>\n@Title\/Glow = effect "Glow" \(ADBE Glo2\) của layer 3/);
assert.match(userText, /@BG = layer 5 "BG"/);
const second = requests[1].body.messages;
assert.equal(second.length, 3);
assert.equal(second[1].content[0].type, "thinking"); // thinking block được gửi lại nguyên vẹn
assert.equal(second[2].content[0].type, "tool_result");
assert.equal(second[2].content[0].tool_use_id, "toolu_1");

const scripts = await page.evaluate(() => window.__scripts);
assert.ok(scripts.some((s) => s.includes('"Glow Intensity"') && s.includes("beginUndoGroup")), "tool phải chạy JSX trong AE");
assert.equal(await page.$$eval(".msg.assistant .mention", (e) => e.length), 3);
assert.deepEqual(errors, []);

// Chọn nhanh model + effort dưới ô chat → áp dụng cho lượt sau và được lưu lại
assert.equal(await page.getAttribute("#q-model", "data-value"), "claude-opus-5-5");
await page.click("#q-model");
await page.click('#picker-menu [data-value="claude-haiku-5-5"]');
// menu mở lên trên và nằm trọn trong panel, kể cả khi panel thấp / hẹp
for (const size of [{ width: 380, height: 640 }, { width: 220, height: 260 }]) {
  await page.setViewportSize(size);
  await page.click("#q-effort");
  const box = await page.$eval("#picker-menu", (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, innerWidth - r.right, document.getElementById("q-effort").getBoundingClientRect().top - r.bottom]; });
  assert.ok(box.every((v) => v >= 0), JSON.stringify(box));
  if (shotDir) await page.screenshot({ path: path.join(shotDir, `panel-effort-${size.width}.png`) });
  await page.keyboard.press("Escape");
  assert.equal(await page.isHidden("#picker-menu"), true);
}
await page.setViewportSize({ width: 380, height: 640 });
await page.click("#q-effort");
await page.keyboard.press("ArrowDown"); // medium → high
await page.keyboard.press("Enter");
assert.equal(await page.textContent("#q-effort span"), "high");
assert.equal(await page.inputValue("#s-model"), "claude-haiku-5-5");
const savedSet = await page.evaluate(() => JSON.parse(localStorage.getItem("ae-claude-settings")));
assert.deepEqual([savedSet.model, savedSet.effort], ["claude-haiku-5-5", "high"]);

// Bật "Chỉ đọc" trong Cài đặt → lượt sau chỉ gửi tool đọc và prompt có dòng READ-ONLY
await page.click("#toggle-settings");
await page.check("#s-readOnly");
await page.click("#close-settings");
assert.match(await page.textContent("#backend-badge"), /chỉ đọc/);
await page.fill("#input", "xoá layer BG");
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelectorAll(".msg.assistant .text").length === 3);
const third = requests[2].body;
assert.equal(third.tools.length, [...READ_ONLY_TOOLS].filter((n) => CORE_TOOLS.has(n)).length + 2);
assert.deepEqual([third.model, third.output_config.effort, third.fallbacks], ["claude-haiku-5-5", "high", undefined]);
assert.match(third.system, /READ-ONLY MODE/);
assert.equal(third.messages.length, 5); // hội thoại vẫn tiếp tục
await page.click("#toggle-settings");
await page.uncheck("#s-readOnly");
await page.click("#close-settings");

// Dán ảnh vào ô chat → gửi kèm cho Claude dưới dạng block ảnh
await page.evaluate(async () => {
  const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const dt = new DataTransfer();
  dt.items.add(new File([png], "ref.png", { type: "image/png" }));
  document.getElementById("input").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
});
await page.waitForSelector("#attachments .att img");
await page.fill("#input", "phân tích ảnh ref này");
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelectorAll(".msg.assistant .text").length === 4);
const imgMsg = requests[3].body.messages.at(-1).content;
assert.deepEqual(imgMsg.map((b) => b.type), ["text", "image"]);
assert.equal(imgMsg[1].source.media_type, "image/png");
assert.equal(await page.$$eval(".msg.user .thumbs img", (e) => e.length), 1);
assert.equal(await page.isHidden("#attachments"), true);

// Lịch sử chat được lưu theo project; đổi project → khung chat trống; quay lại → khôi phục cả hội thoại
const saved = await page.evaluate(() => Object.entries(window.__fs).filter(([k]) => k.includes("/chats/")).map(([k, v]) => [k, JSON.parse(v)]));
assert.equal(saved.length, 1);
assert.equal(saved[0][1].project, "/Users/me/a.aep");
assert.equal(saved[0][1].state.api.messages.length, 8);
if (shotDir) await page.screenshot({ path: path.join(shotDir, "panel-image.png") });
await page.evaluate(() => { window.__project = "/Users/me/b.aep"; });
await page.waitForFunction(() => document.querySelector("#log .empty"));
await page.evaluate(() => { window.__project = "/Users/me/a.aep"; });
await page.waitForSelector(".status.restored");
assert.equal(await page.$$eval(".msg.assistant .text", (e) => e.length), 4);
await page.fill("#input", "nhớ gì không");
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelectorAll(".msg.assistant .text").length === 5);
assert.equal(requests[4].body.messages.length, 9);

// Nút "Học animation này" trên thanh Đang chọn → gửi yêu cầu học kèm mention các layer đang chọn
await page.click("#selection .chip.learn");
await page.waitForFunction(() => document.querySelectorAll(".msg.assistant .text").length === 6);
const learnMsg = requests[5].body.messages.at(-1).content;
assert.match(learnMsg, /<ae_mentions>\n@Title = layer 3 "Title"[\s\S]*@BG = layer 5 "BG"/);
assert.match(learnMsg, /Học cách mình animate @Title @BG: .*ae_learn_animation/);
assert.match(requests[5].body.system, /you CAN save/);

// AE bận trong lúc người dùng để yên: không cảnh báo, và ngừng hẳn việc hỏi AE sau 30s
const waitHidden = () => page.isHidden("#ae-wait");
await page.waitForFunction(() => !document.querySelector("#send.stop"));
await page.mouse.move(100, 200);
await page.evaluate(() => { window.__hang = true; });
await page.clock.runFor(20000);
assert.ok(await page.evaluate(() => window.__held.length) >= 1, "có lệnh đọc nền đang chờ");
assert.equal(await waitHidden(), true, "lệnh nền không được hiện cảnh báo");
await page.evaluate(() => { window.__hang = false; window.__held.splice(0).forEach((cb) => cb("{}")); });
await page.clock.runFor(40000);
const calls = await page.evaluate(() => window.__calls);
await page.clock.runFor(60000);
assert.equal(await page.evaluate(() => window.__calls), calls, "để yên thì không hỏi AE nữa");
await page.mouse.move(120, 220); // rê chuột vào panel → đọc lại ngay
await page.waitForFunction((n) => window.__calls > n, calls);
// Người dùng gửi tin lúc AE bận: có cảnh báo kèm số giây, bấm Dừng thoát được ngay
await page.clock.runFor(100);
await page.evaluate(() => { window.__hang = true; });
await page.fill("#input", "xin chào");
await page.keyboard.press("Enter");
await page.clock.runFor(22000);
assert.match(await page.textContent("#ae-wait"), /chưa phản hồi \(\d+s\).*Bấm Dừng/);
assert.equal(await waitHidden(), false);
await page.click("#send");
await page.waitForFunction(() => !document.querySelector("#send.stop"));
assert.equal(requests.length, 6, "chưa gửi gì cho Claude");
await page.evaluate(() => { window.__hang = false; window.__held.splice(0).forEach((cb) => cb("{}")); });
await page.waitForFunction(() => document.querySelector("#ae-wait").hidden);
assert.deepEqual(errors, []);

await browser.close();
console.log("ok - UI panel: mention, gửi tin, vòng gọi tool, ngữ cảnh gửi cho Claude");
