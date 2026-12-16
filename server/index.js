#!/usr/bin/env node
// AE MCP — MCP server điều khiển Adobe After Effects trên macOS qua AppleScript (DoScriptFile).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildScript, unwrapResult, checkSyntax } from "./jsx.js";
import { createTools, filterTools, toolOptionsFromEnv , exposeTools, allToolsFromEnv } from "./tools.js";
import { MOTION_GUIDE } from "./tools-motion.js";
import { notesForPrompt } from "./userdata.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME = fs.readFileSync(path.join(HERE, "runtime.jsx"), "utf8");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "ae-mcp-"));
const PKG = JSON.parse(fs.readFileSync(path.join(HERE, "..", "package.json"), "utf8"));
const DRY_RUN = !!process.env.AE_DRY_RUN;

// ---------- Tìm After Effects ----------
function findAeApp() {
  if (process.env.AE_APP_NAME && process.env.AE_APP_NAME.trim()) return process.env.AE_APP_NAME.trim();
  const dirs = fs.readdirSync("/Applications").filter((d) => /^Adobe After Effects/.test(d)).sort();
  for (const d of dirs.reverse()) {
    const full = path.join("/Applications", d);
    if (d.endsWith(".app")) return d.replace(/\.app$/, "");
    try {
      const app = fs.readdirSync(full).find((f) => /^Adobe After Effects.*\.app$/.test(f));
      if (app) return app.replace(/\.app$/, "");
    } catch {}
  }
  throw new Error("Không tìm thấy Adobe After Effects trong /Applications. Hãy điền tên app trong phần cài đặt của extension.");
}

// Hộp thoại đang mở trong AE chặn mọi script. Thử đọc tên cửa sổ qua System Events (cần quyền Accessibility;
// không có quyền thì trả về null, không báo lỗi).
async function openDialogs(appName) {
  try {
    const { stdout } = await run("osascript", ["-e",
      `tell application "System Events" to tell (first process whose name contains "After Effects") to get name of every window whose subrole is "AXDialog" or subrole is "AXSystemDialog"`], { timeout: 5000 });
    const t = stdout.trim();
    return t && t !== "missing value" ? t : null;
  } catch { return null; }
}

// ---------- Chạy ExtendScript trong AE ----------
let counter = 0;
async function runJsx(body, { undoName = "Claude MCP", timeoutMs } = {}) {
  const id = `${Date.now()}-${counter++}`;
  const jsxPath = path.join(WORK, `cmd-${id}.jsx`);
  const outPath = path.join(WORK, `out-${id}.json`);
  const script = buildScript(RUNTIME, body, { undoName, outPath });
  if (DRY_RUN) {
    try { await checkSyntax(script); } catch (e) { throw new Error(`JSX sinh ra không hợp lệ: ${e.message}`); }
    return { dryRun: true };
  }
  const cleanup = () => { for (const f of [jsxPath, outPath]) try { fs.unlinkSync(f); } catch {} };
  fs.writeFileSync(jsxPath, script, "utf8");
  const appName = findAeApp();
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const ms = timeoutMs || Number(process.env.AE_TIMEOUT_MS || 120000);
  // AppleScript mặc định chỉ chờ Apple Event 120 giây → bọc "with timeout" để lệnh dài (render) không bị cắt.
  const osa =
    `with timeout of ${Math.ceil(ms / 1000) + 5} seconds\n` +
    `tell application "${esc(appName)}" to DoScriptFile "${esc(jsxPath)}"\n` +
    `end timeout`;
  try {
    try {
      await run("osascript", ["-e", osa], { timeout: ms + 10000 });
    } catch (e) {
      const dialogs = await openDialogs(appName);
      throw new Error(
        (dialogs ? `After Effects đang mở hộp thoại: ${dialogs}. Đóng hộp thoại rồi thử lại (lệnh vừa rồi có thể sẽ chạy sau khi hộp thoại đóng).\n` : "") +
        `Không gửi được lệnh sang ${appName}: ${e.killed ? `quá thời gian ${Math.round(ms / 1000)}s` : e.stderr || e.message}\n` +
          `Kiểm tra: After Effects đang mở; macOS đã cho phép Claude điều khiển After Effects ` +
          `(System Settings → Privacy & Security → Automation); không có hộp thoại nào đang chặn trong AE.`
      );
    }
    if (!fs.existsSync(outPath)) {
      throw new Error(
        "After Effects chạy script nhưng không ghi được kết quả. Bật: Settings → Scripting & Expressions → " +
          "“Allow Scripts to Write Files and Access Network”, và đóng mọi hộp thoại đang mở trong AE."
      );
    }
    return unwrapResult(JSON.parse(fs.readFileSync(outPath, "utf8")));
  } finally {
    cleanup();
  }
}

const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e.message || e) }] });
const TOOL_OPTIONS_TEXT = toolOptionsFromEnv().readOnly ? " READ-ONLY MODE: only inspection tools are available; do not try to change the project." : "";
const INSTRUCTIONS = `Controls the Adobe After Effects project that is open on this Mac. Read before you change: ae_describe_comp for an existing comp, ae_get_selection when the user says "this layer". Every tool call is one undo step (ae_undo reverts). Use ae_batch to run several steps as one call and one undo step, and ae_try_change to compare variations before committing.${TOOL_OPTIONS_TEXT} ExtendScript for ae_run_jsx is ES3.

${MOTION_GUIDE}${(() => { const n = DRY_RUN ? "" : notesForPrompt(); return n ? `\n\nThe user's motion notes (ae_motion_notes; may have changed since this session started):\n${n}` : ""; })()}`;
const server = new McpServer({ name: "after-effects", version: PKG.version }, { instructions: INSTRUCTIONS });
const TOOL_OPTIONS = toolOptionsFromEnv();
// Mặc định chỉ đưa tool cốt lõi + ae_tool_help/ae_call (tiết kiệm token); AE_MCP_ALL_TOOLS=1 đưa đủ
// (dry run: đủ mọi tool + ae_tool_help/ae_call để test gọi được tất cả)
const ALL_TOOLS = allToolsFromEnv() || (DRY_RUN && process.env.AE_MCP_ALL_TOOLS !== "0");
for (const t of exposeTools(filterTools(createTools({ runJsx, workDir: WORK, dryRun: DRY_RUN }), TOOL_OPTIONS), { all: ALL_TOOLS, proxy: DRY_RUN })) {
  const annotations = { readOnlyHint: t.readOnly, destructiveHint: !t.readOnly, openWorldHint: false };
  server.tool(t.name, t.description, t.shape, annotations, async (args) => {
    try { return await t.handler(args); } catch (e) { return fail(e); }
  });
}

await server.connect(new StdioServerTransport());
