// Giải nén dist/After-Effects-MCP.mcpb và khởi động server bên trong: bắt lỗi thiếu file do .mcpbignore.
// Chạy: npm run test:pack
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const TOOL_COUNT = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8")).tools.length;
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const bundle = new URL("../dist/After-Effects-MCP.mcpb", import.meta.url).pathname;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcpb-"));
execFileSync("unzip", ["-q", bundle, "-d", dir]);
for (const p of ["node_modules/esbuild", "node_modules/@anthropic-ai", "panel", "test"]) {
  if (fs.existsSync(path.join(dir, p))) throw new Error(`.mcpb không nên chứa ${p}`);
}
const c = new Client({ name: "t", version: "1" });
await c.connect(new StdioClientTransport({ command: "node", args: [path.join(dir, "server/index.js")], env: { ...process.env, AE_DRY_RUN: "1" } }));
const { tools } = await c.listTools();
const r = await c.callTool({ name: "ae_create_comp", arguments: { name: "x" } });
if (tools.length !== TOOL_COUNT || r.isError) throw new Error("server trong .mcpb không chạy đúng");
console.log(`ok - server trong .mcpb chạy được (${tools.length} tool)`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
