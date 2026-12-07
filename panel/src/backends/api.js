// Backend "API key": gọi Claude API bằng @anthropic-ai/sdk, vòng lặp tool tự quản lý, tool chạy trong AE qua evalScript.
import Anthropic from "@anthropic-ai/sdk";
import { toolJsonSchema, parseArgs, formatZodError } from "../schema.js";

/** Kết quả tool dạng MCP ({content:[text|image], isError}) → nội dung tool_result của Claude API. */
function toToolResultContent(result) {
  const blocks = [];
  for (const c of (result && result.content) || []) {
    if (c.type === "text") blocks.push({ type: "text", text: c.text });
    else if (c.type === "image") blocks.push({ type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } });
  }
  return blocks.length ? blocks : [{ type: "text", text: "(không có kết quả)" }];
}

export function describeApiError(err) {
  if (err instanceof Anthropic.AuthenticationError) return "API key không hợp lệ. Kiểm tra lại trong Cài đặt.";
  if (err instanceof Anthropic.PermissionDeniedError) return "API key không có quyền dùng model này.";
  if (err instanceof Anthropic.NotFoundError) return "Không tìm thấy model. Kiểm tra tên model trong Cài đặt.";
  if (err instanceof Anthropic.RateLimitError) return "Bị giới hạn tốc độ (rate limit). Thử lại sau ít phút.";
  if (err instanceof Anthropic.BadRequestError) return `Yêu cầu không hợp lệ: ${err.message}`;
  if (err instanceof Anthropic.APIConnectionError) return "Không kết nối được tới api.anthropic.com. Kiểm tra mạng.";
  if (err instanceof Anthropic.APIError) return `Lỗi API ${err.status}: ${err.message}`;
  return String((err && err.message) || err);
}

/**
 * @param {{ getTools: () => any[], getSystemPrompt: () => string, getSettings: () => { apiKey: string, model: string, effort: string } }} opts
 */
export function createApiBackend({ getTools, getSystemPrompt, getSettings }) {
  /** @type {Anthropic.Beta.BetaMessageParam[]} */
  let messages = [];
  // Danh sách tool đổi theo cài đặt (chỉ đọc / ae_run_jsx); giữ nguyên thứ tự để prompt cache vẫn trúng.
  let byName = new Map();
  /** @type {Anthropic.Beta.BetaTool[]} */
  let apiTools = [];
  let toolsKey = "";
  function syncTools() {
    const tools = getTools();
    const key = tools.map((t) => t.name).join(",");
    if (key === toolsKey) return;
    toolsKey = key;
    byName = new Map(tools.map((t) => [t.name, t]));
    apiTools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: toolJsonSchema(t.shape), eager_input_streaming: true }));
  }

  async function runTool(block, onEvent, signal) {
    const tool = byName.get(block.name);
    onEvent({ type: "tool_start", id: block.id, name: block.name, input: block.input });
    const finish = (content, isError) => {
      onEvent({ type: "tool_end", id: block.id, isError, content });
      return { type: "tool_result", tool_use_id: block.id, content, ...(isError ? { is_error: true } : {}) };
    };
    if (signal.aborted) return finish([{ type: "text", text: "Người dùng đã dừng trước khi tool chạy." }], true);
    if (!tool) return finish([{ type: "text", text: `Tool ${block.name} không có hoặc đang bị tắt trong Cài đặt của panel.` }], true);
    // Với eager_input_streaming, server không kiểm tra input: tự kiểm tra trước khi chạy.
    const parsed = parseArgs(tool.shape, block.input);
    if (!parsed.success) {
      return finish([{ type: "text", text: JSON.stringify({ INVALID_INPUT: formatZodError(parsed.error), input: block.input }) }], true);
    }
    try {
      const result = await tool.handler(parsed.data);
      return finish(toToolResultContent(result), !!result.isError);
    } catch (e) {
      return finish([{ type: "text", text: String((e && e.message) || e) }], true);
    }
  }

  return {
    id: "api",
    reset() { messages = []; },
    getState() { return { messages }; },
    setState(st) { messages = (st && Array.isArray(st.messages)) ? st.messages : []; },

    /**
     * @param {{ content: string | any[], onEvent: (e: any) => void, signal: AbortSignal }} turn — chữ hoặc mảng block (chữ + ảnh)
     */
    async send({ content, onEvent, signal }) {
      const s = getSettings();
      if (!s.apiKey) throw new Error("Chưa có API key. Mở Cài đặt (⚙) để nhập, hoặc chuyển sang backend Claude Code.");
      // Panel là trang cục bộ trong AE trên máy người dùng: key nằm trong localStorage của panel.
      const client = new Anthropic({ apiKey: s.apiKey, dangerouslyAllowBrowser: true });
      syncTools();
      messages.push({ role: "user", content });

      let retries = 0;
      for (;;) {
        const stream = client.beta.messages.stream(
          {
            model: s.model || "claude-opus-5-5",
            max_tokens: 64000,
            system: getSystemPrompt(),
            tools: apiTools,
            messages,
            thinking: { type: "adaptive", display: "summarized" },
            output_config: { effort: s.effort || "medium" },
            cache_control: { type: "ephemeral" },
            // Nếu model từ chối vì bộ lọc an toàn, API tự chạy lại trên model dự phòng.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          },
          { signal }
        );
        stream.on("text", (delta) => onEvent({ type: "text", delta }));
        stream.on("thinking", (delta) => onEvent({ type: "thinking", delta }));

        let message;
        try {
          message = await stream.finalMessage();
          retries = 0;
        } catch (err) {
          // Lỗi API và lệnh dừng thì báo ra ngoài; JSON tool input hỏng hoặc rớt mạng giữa chừng thì gửi lại lượt này.
          if (signal.aborted || err instanceof Anthropic.APIError || retries++ >= 2) throw err;
          onEvent({ type: "status", text: "Kết nối gián đoạn, đang gửi lại…" });
          continue;
        }

        const toolUses = message.content.filter((b) => b.type === "tool_use");

        if (message.stop_reason === "max_tokens" && toolUses.length) {
          throw new Error("Phản hồi bị cắt giữa chừng khi đang gọi tool (max_tokens). Hãy chia yêu cầu nhỏ hơn.");
        }
        messages.push({ role: "assistant", content: message.content });

        if (message.stop_reason === "refusal") {
          onEvent({ type: "status", text: "Claude từ chối yêu cầu này." });
          break;
        }
        if (message.stop_reason === "pause_turn") continue;
        if (!toolUses.length) break;

        // AE chạy từng script một nên chạy tool tuần tự; trả mọi kết quả trong một message.
        const results = [];
        for (const block of toolUses) results.push(await runTool(block, onEvent, signal));
        messages.push({ role: "user", content: results });
        if (signal.aborted) break;
      }
      onEvent({ type: "done" });
    },
  };
}
