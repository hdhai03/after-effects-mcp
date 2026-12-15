// Dữ liệu của người dùng, dùng chung cho MCP server và panel: ~/Documents/AE Claude/
//   motion-notes.md   — ghi chú motion (style, quy tắc) Claude đọc trước khi làm
//   library/<tên>/    — công thức animation (recipe.json + notes.md + ảnh ref)
//   chats/            — lịch sử chat của panel theo từng project
//   references/       — bài phân tích video ref (ae_save_reference_study)
import fs from "fs";
import os from "os";
import path from "path";

export function dataDir() {
  return process.env.AE_MCP_DATA_DIR || path.join(os.homedir(), "Documents", "AE Claude");
}
export const notesPath = () => path.join(dataDir(), "motion-notes.md");
export const libraryDir = () => path.join(dataDir(), "library");
export const chatsDir = () => path.join(dataDir(), "chats");
export const referencesDir = () => path.join(dataDir(), "references");
export const knowledgeDir = () => path.join(dataDir(), "knowledge");

const NOTES_TEMPLATE = `# Ghi chú motion của tôi

Claude đọc file này trước khi làm animation (trong panel After Effects và trong Claude Desktop).
Viết style, quy tắc, sở thích của bạn bằng lời thường. Ví dụ:

- Logo luôn xuất hiện trong 0.5s, easeOutExpo, không overshoot.
- Font chính: Montserrat-Bold, màu nhấn #FF5A1F.
- Chữ hiện theo từng từ, lệch 2 frame, kiểu rise.

## Quy tắc của tôi

`;

/** Đọc ghi chú motion; tạo file mẫu nếu chưa có. */
export function readNotes() {
  const p = notesPath();
  if (!fs.existsSync(p)) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, NOTES_TEMPLATE, "utf8");
  }
  return fs.readFileSync(p, "utf8");
}

/** Phần ghi chú thật (bỏ phần hướng dẫn của file mẫu) để chèn vào prompt; rỗng nếu chưa viết gì. */
export function notesForPrompt(maxChars = 10000) {
  let t;
  try { t = readNotes(); } catch { return ""; }
  if (t.trim() === NOTES_TEMPLATE.trim() || t.trim() === NOTES_TEMPLATE.trim().replace("## Quy tắc của tôi", "## Quy tắc")) return "";
  return t.length > maxChars ? t.slice(0, maxChars) + "\n…(đã cắt bớt)" : t;
}

export function writeNotes(text) {
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(notesPath(), text, "utf8");
}

/** Tên công thức an toàn làm tên thư mục. */
export function recipeSlug(name) {
  const s = String(name).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!s) throw new Error("Tên công thức không hợp lệ.");
  return s;
}

export function recipeDir(name) {
  return path.join(libraryDir(), recipeSlug(name));
}

export function listRecipes(query = "") {
  const dir = libraryDir();
  if (!fs.existsSync(dir)) return [];
  const q = query.toLowerCase();
  const out = [];
  for (const slug of fs.readdirSync(dir)) {
    const f = path.join(dir, slug, "recipe.json");
    if (!fs.existsSync(f)) continue;
    try {
      const r = JSON.parse(fs.readFileSync(f, "utf8"));
      const hay = `${r.name} ${r.description || ""} ${(r.tags || []).join(" ")}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      out.push({ name: r.name, slug, description: r.description || "", tags: r.tags || [], layers: (r.layers || []).length, duration: r.duration, savedAt: r.savedAt });
    } catch {}
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function readRecipe(name) {
  let f = path.join(recipeDir(name), "recipe.json");
  if (!fs.existsSync(f)) {
    const hit = listRecipes().find((r) => r.name.toLowerCase() === String(name).toLowerCase());
    if (hit) f = path.join(libraryDir(), hit.slug, "recipe.json");
  }
  if (!fs.existsSync(f)) {
    const names = listRecipes().map((r) => r.name);
    throw new Error(`Không có công thức "${name}".${names.length ? " Có: " + names.join(", ") : " Thư viện còn trống."}`);
  }
  return JSON.parse(fs.readFileSync(f, "utf8"));
}
