// MCP server tối giản qua HTTP (Streamable HTTP, trả JSON, không SSE), chạy trong Node của panel CEP.
// Claude Code (backend "Claude Code") kết nối tới đây; tool chạy trong AE qua evalScript của panel.
import http from "http";
import crypto from "crypto";
import { toolJsonSchema, parseArgs, formatZodError } from "./schema.js";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/**
 * @param {{ tools: { name: string, description: string, shape: any, handler: (a: any) => Promise<any> }[], name: string, version: string, onCall?: (name: string, args: any) => void }} opts
 * @returns {Promise<{ url: string, token: string, close: () => Promise<void> }>}
 */
export function startMcpHttpServer({ tools, name, version, port = 0 }) {
  const token = crypto.randomBytes(24).toString("hex");
  const byName = new Map(tools.map((t) => [t.name, t]));
  const listed = tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: toolJsonSchema(t.shape),
    annotations: { readOnlyHint: !!t.readOnly, destructiveHint: !t.readOnly, openWorldHint: false },
  }));

  async function handle(msg) {
    const { id, method, params } = msg || {};
    const isNotification = id === undefined || id === null;
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    const err = (code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== "2.0" || typeof method !== "string") return err(-32600, "Invalid Request");
    if (isNotification) return null;
    switch (method) {
      case "initialize": {
        const want = params && params.protocolVersion;
        return ok({
          protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[1],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name, version },
          instructions: "Điều khiển Adobe After Effects đang mở. Gọi ae_get_project_info trước khi sửa.",
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: listed });
      case "tools/call": {
        const tool = byName.get(params && params.name);
        if (!tool) return err(-32602, `Không có tool: ${params && params.name}`);
        const parsed = parseArgs(tool.shape, params.arguments);
        if (!parsed.success) return ok({ isError: true, content: [{ type: "text", text: `Tham số không hợp lệ: ${formatZodError(parsed.error)}` }] });
        try {
          return ok(await tool.handler(parsed.data));
        } catch (e) {
          return ok({ isError: true, content: [{ type: "text", text: String((e && e.message) || e) }] });
        }
      }
      default:
        return err(-32601, `Method not found: ${method}`);
    }
  }

  const server = http.createServer((req, res) => {
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (!req.url || !req.url.startsWith("/mcp")) return send(404, { error: "not found" });
    if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: "unauthorized" });
    if (req.method === "GET" || req.method === "DELETE") return send(405, undefined, { Allow: "POST" });
    if (req.method !== "POST") return send(405, undefined, { Allow: "POST" });
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      let msg;
      try { msg = JSON.parse(body); } catch { return send(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
      const batch = Array.isArray(msg);
      const results = (await Promise.all((batch ? msg : [msg]).map(handle))).filter(Boolean);
      if (!results.length) { res.writeHead(202); return res.end(); }
      send(200, batch ? results : results[0]);
    });
  });
  // Lệnh render có thể chạy rất lâu
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = 5000;

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const { port: p } = server.address();
      resolve({ url: `http://127.0.0.1:${p}/mcp`, token, close: () => new Promise((r) => server.close(() => r())) });
    });
  });
}
