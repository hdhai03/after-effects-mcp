// Backend "Claude Code": chạy `claude -p` (gói Pro/Max của người dùng) cho mỗi lượt chat,
// nối vào MCP endpoint HTTP do panel mở (mcp-http.js), nên tool vẫn chạy trong AE qua evalScript.
import { spawn, execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const IS_WIN = process.platform === "win32";
const MCP_NAME = "after-effects";
const TOOL_PREFIX = `mcp__${MCP_NAME}__`;

// App GUI trên macOS không kế thừa PATH của shell: lấy PATH từ login shell để tìm `claude` và `node`.
let cachedPath;
export function loginShellPath() {
  if (cachedPath) return cachedPath;
  const extra = IS_WIN
    ? []
    : ["/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local/bin"), path.join(os.homedir(), ".claude/local")];
  let p = process.env.PATH || "";
  if (!IS_WIN) {
    try {
      const shell = process.env.SHELL || "/bin/zsh";
      const out = execFileSync(shell, ["-ilc", 'printf "__AEPATH__%s__AEPATH__" "$PATH"'], { encoding: "utf8", timeout: 8000 });
      const m = out.match(/__AEPATH__(.*)__AEPATH__/);
      if (m) p = m[1];
    } catch {}
  }
  cachedPath = [...new Set([...p.split(path.delimiter), ...extra].filter(Boolean))].join(path.delimiter);
  return cachedPath;
}

export function resolveClaudeBinary(configured) {
  if (configured && configured.trim()) {
    const c = configured.trim().replace(/^~(?=$|[\\/])/, os.homedir());
    if (fs.existsSync(c)) return c;
    throw new Error(`Không thấy Claude Code tại ${c}. Sửa đường dẫn trong Cài đặt.`);
  }
  const home = os.homedir();
  const candidates = IS_WIN
    ? [path.join(home, ".local", "bin", "claude.exe"), path.join(process.env.APPDATA || "", "npm", "claude.cmd")]
    : [path.join(home, ".local/bin/claude"), path.join(home, ".claude/local/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  for (const dir of loginShellPath().split(path.delimiter)) {
    for (const name of IS_WIN ? ["claude.exe", "claude.cmd"] : ["claude"]) {
      const f = path.join(dir, name);
      if (fs.existsSync(f)) return f;
    }
  }
  throw new Error(
    "Không tìm thấy Claude Code. Cài theo hướng dẫn tại https://claude.com/claude-code, chạy `claude` một lần để đăng nhập, " +
      "hoặc nhập đường dẫn tới lệnh `claude` trong Cài đặt."
  );
}

/** Tham số dòng lệnh cho một lượt chat. Các file cấu hình được ghi ra workDir để tránh lỗi trích dẫn trên Windows. */
export function buildClaudeArgs({ mcpConfigFile, systemPromptFile, sessionId, model, effort, restrictTools = true }) {
  const args = [
    "-p",
    "--input-format", "stream-json", // tin nhắn gửi qua stdin dạng JSON để kèm được ảnh
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--mcp-config", mcpConfigFile,
    "--strict-mcp-config",
    "--allowedTools", `mcp__${MCP_NAME}`,
    "--append-system-prompt-file", systemPromptFile,
  ];
  // Chỉ cho Claude dùng tool AE, không dùng Bash/Edit… của Claude Code.
  if (restrictTools) args.push("--tools", "");
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  if (sessionId) args.push("--resume", sessionId);
  return args;
}

function quoteForCmd(a) {
  return /[\s"&|<>^]/.test(a) || a === "" ? `"${a.replace(/"/g, '""')}"` : a;
}

/** Nội dung tool_result của Claude Code → khối hiển thị. */
function resultContent(c) {
  if (typeof c === "string") return [{ type: "text", text: c }];
  if (!Array.isArray(c)) return [];
  return c.map((b) =>
    b.type === "image" && b.source ? { type: "image", source: b.source } : { type: "text", text: b.text != null ? b.text : JSON.stringify(b) }
  );
}

/**
 * @param {{ getSystemPrompt: () => string, getSettings: () => any, getMcp: () => Promise<{url: string, token: string}>, workDir: string }} opts
 */
export function createClaudeCodeBackend({ getSystemPrompt, getSettings, getMcp, workDir }) {
  let sessionId = null;
  let restrictTools = true;

  function runOnce({ content, onEvent, signal, bin, args }) {
    return new Promise((resolve, reject) => {
      const env = { ...process.env, PATH: loginShellPath(), MCP_TOOL_TIMEOUT: "3600000" };
      delete env.FIGMA_TOKEN; // token Figma chỉ dùng trong tool của panel, không đưa cho tiến trình claude
      const useShell = IS_WIN && /\.cmd$/i.test(bin);
      const child = useShell
        ? spawn(quoteForCmd(bin), args.map(quoteForCmd), { env, cwd: os.homedir(), shell: true, windowsHide: true })
        : spawn(bin, args, { env, cwd: os.homedir(), windowsHide: true });

      let buf = "";
      let stderr = "";
      let streamedText = false;
      let finished = false;
      const onAbort = () => { try { child.kill(IS_WIN ? undefined : "SIGINT"); } catch {} };
      signal.addEventListener("abort", onAbort, { once: true });

      const handleLine = (line) => {
        let ev;
        try { ev = JSON.parse(line); } catch { return; }
        if (ev.session_id) sessionId = ev.session_id;
        if (ev.type === "system" && ev.subtype === "init") {
          if (ev.model) onEvent({ type: "model", model: ev.model });
          const s = (ev.mcp_servers || []).find((m) => m.name === MCP_NAME);
          if (s && s.status !== "connected") onEvent({ type: "status", text: `Claude Code chưa kết nối được tới AE (${s.status}).` });
        } else if (ev.type === "stream_event" && ev.event) {
          const e = ev.event;
          if (e.type === "message_start") streamedText = false;
          if (e.type === "content_block_delta" && e.delta) {
            if (e.delta.type === "text_delta") { streamedText = true; onEvent({ type: "text", delta: e.delta.text }); }
            else if (e.delta.type === "thinking_delta") onEvent({ type: "thinking", delta: e.delta.thinking });
          }
        } else if (ev.type === "assistant" && ev.message) {
          for (const b of ev.message.content || []) {
            if (b.type === "text" && !streamedText && b.text) onEvent({ type: "text", delta: b.text });
            if (b.type === "tool_use") {
              onEvent({ type: "tool_start", id: b.id, name: String(b.name).replace(TOOL_PREFIX, ""), input: b.input });
            }
          }
        } else if (ev.type === "user" && ev.message && Array.isArray(ev.message.content)) {
          for (const b of ev.message.content) {
            if (b.type === "tool_result") onEvent({ type: "tool_end", id: b.tool_use_id, isError: !!b.is_error, content: resultContent(b.content) });
          }
        } else if (ev.type === "result") {
          finished = true;
          if (ev.is_error && ev.subtype !== "success") {
            onEvent({ type: "status", text: `Claude Code báo lỗi: ${ev.result || ev.subtype}` });
          } else if (ev.is_error && ev.result) {
            onEvent({ type: "status", text: String(ev.result) });
          }
          onEvent({ type: "done", costUsd: ev.total_cost_usd });
        }
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) handleLine(line);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (c) => (stderr += c));
      child.on("error", (e) => reject(new Error(`Không chạy được Claude Code (${bin}): ${e.message}`)));
      child.on("close", (code) => {
        signal.removeEventListener("abort", onAbort);
        if (buf.trim()) handleLine(buf.trim());
        if (signal.aborted) return resolve({ ok: true });
        if (finished) return resolve({ ok: true });
        resolve({ ok: false, code, stderr });
      });
      child.stdin.end(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
    });
  }

  return {
    id: "claude-code",
    reset() { sessionId = null; },
    getState() { return { sessionId }; },
    setState(st) { sessionId = (st && st.sessionId) || null; },

    async send({ content, onEvent, signal }) {
      const s = getSettings();
      const bin = resolveClaudeBinary(s.claudePath);
      const mcp = await getMcp();
      const mcpConfigFile = path.join(workDir, "mcp-config.json");
      const systemPromptFile = path.join(workDir, "system-prompt.txt");
      fs.writeFileSync(
        mcpConfigFile,
        JSON.stringify({ mcpServers: { [MCP_NAME]: { type: "http", url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } })
      );
      fs.writeFileSync(systemPromptFile, getSystemPrompt());

      let effort = s.ccEffort;
      for (let attempt = 0; attempt < 4; attempt++) {
        const args = buildClaudeArgs({ mcpConfigFile, systemPromptFile, sessionId, model: s.ccModel, effort, restrictTools });
        const r = await runOnce({ content, onEvent, signal, bin, args });
        if (r.ok) return;
        // Bản Claude Code cũ chưa có --tools: chạy lại không có cờ này.
        if (restrictTools && /unknown option.*--tools/i.test(r.stderr)) { restrictTools = false; continue; }
        if (effort && /unknown option.*--effort/i.test(r.stderr)) {
          effort = "";
          onEvent({ type: "status", text: "Bản Claude Code này chưa hỗ trợ chọn effort, đang dùng mức mặc định. Chạy `claude update` để cập nhật." });
          continue;
        }
        if (/not logged in|login|authenticat/i.test(r.stderr)) {
          throw new Error("Claude Code chưa đăng nhập. Mở Terminal, chạy `claude` và đăng nhập, rồi thử lại.");
        }
        if (sessionId && /session|resume/i.test(r.stderr)) { sessionId = null; continue; }
        throw new Error(`Claude Code thoát với mã ${r.code}: ${(r.stderr || "").trim().slice(-800) || "(không có thông báo)"}`);
      }
      throw new Error("Không chạy được Claude Code sau nhiều lần thử. Cập nhật bằng lệnh `claude update` rồi thử lại.");
    },
  };
}
