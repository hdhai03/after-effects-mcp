#!/usr/bin/env node
// AE MCP — MCP server điều khiển Adobe After Effects: macOS qua AppleScript (DoScriptFile), Windows qua AfterFX.exe -r.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildScript, unwrapResult, checkSyntax } from "./jsx.js";
import { createTools, filterTools, toolOptionsFromEnv , exposeTools, allToolsFromEnv } from "./tools.js";
import { MOTION_GUIDE } from "./tools-motion.js";
import { notesForPrompt } from "./userdata.js";
import { runScriptFile } from "./runner.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME = fs.readFileSync(path.join(HERE, "runtime.jsx"), "utf8");
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), "ae-mcp-"));
const PKG = JSON.parse(fs.readFileSync(path.join(HERE, "..", "package.json"), "utf8"));
const DRY_RUN = !!process.env.AE_DRY_RUN;

// ---------- Chạy ExtendScript trong AE (macOS: osascript, Windows: AfterFX.exe -r) — xem runner.js ----------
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
  fs.writeFileSync(jsxPath, script, "utf8");
  const ms = timeoutMs || Number(process.env.AE_TIMEOUT_MS || 120000);
  let done = false;
  try {
    await runScriptFile({ jsxPath, outPath, timeoutMs: ms });
    done = true;
    return unwrapResult(JSON.parse(fs.readFileSync(outPath, "utf8")));
  } finally {
    try { fs.unlinkSync(outPath); } catch {}
    // Windows: AE đọc file .jsx khi tới lượt (có thể sau khi hộp thoại đóng) → chỉ xoá khi đã có kết quả
    if (done || process.platform !== "win32") try { fs.unlinkSync(jsxPath); } catch {}
  }
}

const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e.message || e) }] });
const TOOL_OPTIONS_TEXT = toolOptionsFromEnv().readOnly ? " READ-ONLY MODE: only inspection tools are available; do not try to change the project." : "";
const INSTRUCTIONS = `Controls the Adobe After Effects project that is open on this computer. Read before you change: ae_describe_comp for an existing comp, ae_get_selection when the user says "this layer". Every tool call is one undo step (ae_undo reverts). Use ae_batch to run several steps as one call and one undo step, and ae_try_change to compare variations before committing.${TOOL_OPTIONS_TEXT} ExtendScript for ae_run_jsx is ES3.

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
