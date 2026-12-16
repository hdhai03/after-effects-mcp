// Test phần logic của panel chạy được bằng Node (không cần AE / CEP).
import assert from "node:assert/strict";
import fs from "node:fs";
const TOOL_COUNT = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8")).tools.length;
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createTools } from "../server/tools.js";
import { buildScript, checkSyntax } from "../server/jsx.js";
import { MentionRegistry, buildUserMessage, selectionRefs, suggestionRefs, leafProps } from "../panel/src/mentions.js";
import { startMcpHttpServer } from "../panel/src/mcp-http.js";
import { buildClaudeArgs } from "../panel/src/backends/claude-code.js";
import { toolJsonSchema } from "../panel/src/schema.js";
import { READ_ONLY_TOOLS } from "../server/tools.js";

const RUNTIME = fs.readFileSync(new URL("../server/runtime.jsx", import.meta.url), "utf8");
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

// --- Mention ---
const selection = {
  comp: "Main", time: 1.5,
  layers: [{ index: 3, name: "Title", type: "ADBE Text Layer" }, { index: 5, name: "BG", type: "ADBE AV Layer" }],
  props: [
    { kind: "group", name: "Effects", matchName: "ADBE Effect Parade", path: ["ADBE Effect Parade"], layerIndex: 3, layerName: "Title" },
    { kind: "effect", name: "Glow", matchName: "ADBE Glo2", path: ["ADBE Effect Parade", "Glow"], layerIndex: 3, layerName: "Title" },
  ],
};

await test("leafProps bỏ group cha khi đã chọn mục con", () => {
  assert.deepEqual(leafProps(selection.props).map((p) => p.name), ["Glow"]);
});

await test("selectionRefs: effect đang chọn + layer chưa có property nào được chọn", () => {
  const refs = selectionRefs(selection);
  assert.deepEqual(refs.map((r) => [r.kind, r.name]), [["effect", "Glow"], ["layer", "BG"]]);
});

await test("buildUserMessage gắn ngữ cảnh và chỉ các mention còn trong text", () => {
  const reg = new MentionRegistry();
  const [glow, bg] = selectionRefs(selection);
  assert.equal(reg.add(glow), "Title/Glow");
  assert.equal(reg.add(bg), "BG");
  const msg = buildUserMessage("Tăng @Title/Glow lên 2 lần", selection, reg);
  assert.match(msg, /<ae_context>\nComp đang mở: "Main" \(playhead 1.50s\)/);
  assert.match(msg, /propertyPath: \["ADBE Effect Parade","Glow"\]/);
  assert.doesNotMatch(msg, /@BG =/);
  assert.ok(msg.endsWith("Tăng @Title/Glow lên 2 lần"));
});

await test("nhãn trùng tên nhưng khác layer thì thêm #index", () => {
  const reg = new MentionRegistry();
  assert.equal(reg.add({ kind: "layer", comp: "Main", index: 1, name: "Text" }), "Text");
  assert.equal(reg.add({ kind: "layer", comp: "Main", index: 2, name: "Text" }), "Text#2");
  assert.equal(reg.add({ kind: "layer", comp: "Main", index: 1, name: "Text" }), "Text");
  const used = reg.used("so sánh @Text#2 với @Text").map(([l]) => l);
  assert.deepEqual(used.sort(), ["Text", "Text#2"]);
});

await test("suggestionRefs lọc theo chuỗi gõ, gồm cả effect", () => {
  const list = { comp: "Main", layers: [{ index: 1, name: "Logo", type: "x", effects: [{ name: "Drop Shadow", matchName: "ADBE Drop Shadow" }] }, { index: 2, name: "BG", type: "x", effects: [] }] };
  assert.deepEqual(suggestionRefs(list, "sha").map((r) => r.name), ["Drop Shadow"]);
  assert.equal(suggestionRefs(list, "").length, 3);
});

// --- Tool schema ---
await test("mọi tool chuyển được sang JSON Schema dạng object", () => {
  const tools = createTools({ runJsx: async () => ({}), workDir: os.tmpdir() });
  assert.equal(tools.length, TOOL_COUNT - 2); // manifest có thêm ae_tool_help + ae_call
  for (const t of tools) {
    const js = toolJsonSchema(t.shape);
    assert.equal(js.type, "object", t.name);
    assert.ok(!JSON.stringify(js).includes('"$ref"'), t.name);
  }
});

// --- MCP endpoint HTTP cho Claude Code ---
await test("MCP HTTP: client MCP SDK thật list + call tool, sai token bị từ chối", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-panel-test-"));
  const scripts = [];
  const runJsx = async (body, { undoName = "Claude" } = {}) => {
    const s = buildScript(RUNTIME, body, { undoName });
    await checkSyntax(s);
    scripts.push(s);
    return { fake: true };
  };
  const tools = createTools({ runJsx, workDir, dryRun: true });
  const mcp = await startMcpHttpServer({ tools, name: "after-effects", version: "test" });
  try {
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(mcp.url), { requestInit: { headers: { Authorization: `Bearer ${mcp.token}` } } }));
    const { tools: listed } = await client.listTools();
    assert.equal(listed.length, TOOL_COUNT - 2);
    const r = await client.callTool({ name: "ae_create_comp", arguments: { name: "Tết" } });
    assert.ok(!r.isError, JSON.stringify(r));
    assert.match(scripts.at(-1), /addComp\("Tết", 1920, 1080/); // giá trị mặc định của zod được điền
    const bad = await client.callTool({ name: "ae_create_comp", arguments: { width: 5 } });
    assert.ok(bad.isError);
    assert.match(bad.content[0].text, /name/);
    await client.close();

    const res = await fetch(mcp.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer sai" }, body: "{}" });
    assert.equal(res.status, 401);
  } finally {
    await mcp.close();
  }
});

// --- MCP server (stdio): chế độ chỉ đọc, tắt ae_run_jsx, annotation ---
await test("MCP server: AE_MCP_READONLY / AE_MCP_ALLOW_RUN_JSX lọc tool, annotation readOnlyHint", async () => {
  const connect = async (env) => {
    const c = new Client({ name: "t", version: "1" });
    await c.connect(new StdioClientTransport({ command: "node", args: [new URL("../server/index.js", import.meta.url).pathname], env: { ...process.env, AE_DRY_RUN: "1", ...env } }));
    const { tools } = await c.listTools();
    return { c, tools };
  };
  let { c, tools } = await connect({ AE_MCP_READONLY: "true" });
  assert.equal(tools.length, READ_ONLY_TOOLS.size + 2); // + ae_tool_help, ae_call (chỉ gọi được tool đọc)
  assert.ok(tools.every((t) => t.annotations.readOnlyHint === true));
  assert.match(c.getInstructions(), /READ-ONLY MODE/);
  await c.close();
  ({ c, tools } = await connect({ AE_MCP_ALLOW_RUN_JSX: "false" }));
  assert.equal(tools.length, TOOL_COUNT - 1);
  assert.ok(!tools.some((t) => t.name === "ae_run_jsx"));
  assert.equal(tools.find((t) => t.name === "ae_animate").annotations.readOnlyHint, false);
  await c.close();
});

await test("tiết kiệm token: mặc định chỉ gửi tool cốt lõi + ae_tool_help/ae_call; ae_call gọi được tool còn lại, báo lỗi tham số rõ", async () => {
  const { CORE_TOOLS } = await import("../server/tools.js");
  const c = new Client({ name: "t", version: "1" });
  await c.connect(new StdioClientTransport({ command: "node", args: [new URL("../server/index.js", import.meta.url).pathname], env: { ...process.env, AE_DRY_RUN: "1", AE_MCP_ALL_TOOLS: "0" } }));
  const { tools } = await c.listTools();
  assert.equal(tools.length, CORE_TOOLS.size + 2);
  assert.ok(tools.some((t) => t.name === "ae_set_keyframes") && !tools.some((t) => t.name === "ae_render"));
  const size = JSON.stringify(tools).length;
  assert.ok(size < 30000, `danh sách tool gửi kèm ${size} ký tự`);
  const call = tools.find((t) => t.name === "ae_call");
  assert.match(call.description, /ae_render — render/);
  const help = JSON.parse((await c.callTool({ name: "ae_tool_help", arguments: { tools: ["ae_render"] } })).content[0].text);
  assert.equal(help[0].parameters.type, "object");
  assert.ok(help[0].description.length > 40);
  const ok = await c.callTool({ name: "ae_call", arguments: { tool: "ae_render_status", args: {} } });
  assert.ok(!ok.isError, ok.content[0].text);
  const bad = await c.callTool({ name: "ae_call", arguments: { tool: "ae_reframe_comp", args: { formats: "9:16" } } });
  assert.ok(bad.isError && /Invalid args for ae_reframe_comp: formats/.test(bad.content[0].text), bad.content[0].text);
  await c.close();
});

// --- Claude Code ---
await test("buildClaudeArgs", () => {
  const a = buildClaudeArgs({ mcpConfigFile: "/t/m.json", systemPromptFile: "/t/s.txt", sessionId: "abc", model: "opus" });
  const s = a.join(" ");
  for (const f of ["-p", "--output-format stream-json", "--verbose", "--include-partial-messages", "--mcp-config /t/m.json", "--strict-mcp-config", "--allowedTools mcp__after-effects", "--append-system-prompt-file /t/s.txt", "--model opus", "--resume abc"]) {
    assert.ok(s.includes(f), f);
  }
  assert.equal(a[a.indexOf("--tools") + 1], "");
  assert.ok(!buildClaudeArgs({ mcpConfigFile: "m", systemPromptFile: "s", restrictTools: false }).includes("--tools"));
});

console.log(`\n${passed} test panel ok`);
