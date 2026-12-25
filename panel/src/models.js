// Danh sách model / effort cho hai ô chọn nhanh dưới khung chat, và khác biệt API giữa các model.
const EFFORT_LABEL = { low: "low — nhanh, rẻ", medium: "medium", high: "high — kỹ hơn", xhigh: "xhigh", max: "max — kỹ nhất, tốn nhất" };
const EFFORTS = Object.entries(EFFORT_LABEL);

export const PICKERS = {
  api: {
    modelField: "model", effortField: "effort", fallbackModel: "claude-opus-5-5",
    models: [
      ["claude-opus-5-6", "Opus 5.6"], ["claude-sonnet-5-6", "Sonnet 5.6 — nhanh, rẻ hơn"], ["claude-haiku-5-5", "Haiku 5.5 — rẻ nhất"],
      ["claude-fable-5-2", "Fable 5.2 — mạnh nhất, đắt nhất"], ["claude-opus-5-5", "Opus 5.5"],
    ],
    efforts: EFFORTS,
  },
  // Claude Code: tên ngắn (opus, sonnet…) luôn trỏ tới bản mới nhất mà bản Claude Code trên máy biết
  "claude-code": {
    modelField: "ccModel", effortField: "ccEffort",
    models: [
      ["", "Model mặc định"], ["opus", "Opus (mới nhất)"], ["sonnet", "Sonnet (mới nhất)"], ["haiku", "Haiku (mới nhất)"], ["fable", "Fable (mới nhất)"],
      ["claude-opus-5-6", "Opus 5.6"], ["claude-opus-5-5", "Opus 5.5"],
    ],
    efforts: [["", "Effort mặc định"], ...EFFORTS],
  },
};

/** "claude-opus-5-6" → "Opus 5.6"; tên lạ giữ nguyên. */
export function prettyModel(id) {
  const m = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?=$|-|\[)/.exec(id || "");
  return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? "." + m[3] : ""}` : id || "";
}

// Các model này kiểm tra khối suy nghĩ có còn khớp với system prompt + tool + lịch sử hay không. Panel có đổi hai thứ đầu
// giữa cuộc chat (ghi chú motion, chế độ chỉ đọc) → bảo API bỏ khối không khớp thay vì trả lỗi 400.
const BINDS_THINKING = /^claude-(opus-5-[56]|sonnet-5-[56]|haiku-5-5|fable-5-[12])$/;

/** Phần request phụ thuộc model: betas, thinking, fallbacks. */
export function modelParams(model) {
  const betas = [], thinking = { type: "adaptive", display: "summarized" }, out = { thinking, betas };
  if (BINDS_THINKING.test(model)) {
    betas.push("thinking-binding-controls-2026-08-01");
    thinking.block_binding = { prefix_mismatch_behavior: "drop_block" };
  }
  // Nếu model từ chối vì bộ lọc an toàn, API tự chạy lại trên model dự phòng (Haiku không có dự phòng phía server).
  if (!/haiku/.test(model)) { betas.push("server-side-fallback-2026-07-01"); out.fallbacks = "default"; }
  return out;
}
