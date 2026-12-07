// Lưu lịch sử chat của panel theo từng project AE: ~/Documents/AE Claude/chats/<mã project>.json
// Gồm: HTML khung chat (ảnh lớn được thay bằng chữ để file nhỏ), trạng thái backend (hội thoại API / phiên Claude Code), mention.
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { chatsDir } from "../../server/userdata.js";

export function projectKey(projectPath) {
  return crypto.createHash("sha1").update(projectPath || "(chưa lưu)").digest("hex").slice(0, 16);
}

export function chatFile(projectPath) {
  return path.join(chatsDir(), projectKey(projectPath) + ".json");
}

/** Ảnh data: trong HTML khung chat chiếm nhiều chỗ: chỉ giữ ảnh nhỏ (< maxBytes), còn lại thay bằng nhãn. */
export function shrinkHtml(html, maxBytes = 60000) {
  return html.replace(/<img\b[^>]*\bsrc="data:[^"]*"[^>]*>/g, (tag) =>
    tag.length <= maxBytes ? tag : '<div class="status">[ảnh đã lược bớt khỏi lịch sử]</div>'
  );
}

export function saveChat(projectPath, data) {
  const f = chatFile(projectPath);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const payload = { project: projectPath || null, savedAt: new Date().toISOString(), ...data, html: shrinkHtml(data.html || "") };
  fs.writeFileSync(f + ".tmp", JSON.stringify(payload));
  fs.renameSync(f + ".tmp", f);
}

export function loadChat(projectPath) {
  const f = chatFile(projectPath);
  if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; }
}

export function deleteChat(projectPath) {
  try { fs.unlinkSync(chatFile(projectPath)); } catch {}
}
