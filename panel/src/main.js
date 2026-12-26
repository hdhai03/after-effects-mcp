// Panel chat Claude trong After Effects (CEP). Nạp bởi panel/index.html sau khi build bằng esbuild.
import fs from "fs";
import os from "os";
import path from "path";
import { PICKERS, prettyModel } from "./models.js";
import { createTools, filterTools, exposeTools } from "../../server/tools.js";
import { runJsx, getSelection, listLayers, revealLayer, onSlow, isBusy } from "./ae.js";
import { MentionRegistry, buildUserMessage, selectionRefs, suggestionRefs, baseLabel } from "./mentions.js";
import { SYSTEM_PROMPT } from "./prompt.js";
import { startMcpHttpServer } from "./mcp-http.js";
import { createApiBackend, describeApiError } from "./backends/api.js";
import { createClaudeCodeBackend } from "./backends/claude-code.js";
import pkg from "../../package.json";
import { getLatestRelease, installPanelUpdate, compareVersions, normalizeExtensionPath, openUrl } from "./updater.js";
import { notesForPrompt, notesPath, readNotes, libraryDir, knowledgeDir } from "../../server/userdata.js";
import { saveChat, loadChat, deleteChat } from "./chat-store.js";
import { readImage, messageContent, filePath, MAX_IMAGES } from "./attachments.js";
import { execFile } from "child_process";

const VERSION = pkg.version;
const $ = (id) => document.getElementById(id);

// ---------- Cài đặt (localStorage của panel) ----------
const DEFAULTS = { backend: "claude-code", apiKey: "", model: "claude-opus-5-5", effort: "medium", claudePath: "", ccModel: "", ccEffort: "", readOnly: false, allowRunJsx: true, figmaToken: "", allTools: false };
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem("ae-claude-settings") || "{}") };
const saveSettings = () => { localStorage.setItem("ae-claude-settings", JSON.stringify(settings)); applyEnv(); };
// Tool Figma đọc token từ biến môi trường của tiến trình Node (panel và MCP server dùng chung code)
function applyEnv() { if (settings.figmaToken) process.env.FIGMA_TOKEN = settings.figmaToken; else delete process.env.FIGMA_TOKEN; }
applyEnv();

// ---------- Tool + backend ----------
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-claude-panel-"));
const allTools = createTools({ runJsx, workDir });
// mặc định chỉ gửi tool hay dùng + ae_tool_help/ae_call (tiết kiệm token); ⚙ "Gửi đủ mọi tool" để gửi tất cả
const activeTools = () => exposeTools(filterTools(allTools, { readOnly: settings.readOnly, allowRunJsx: settings.allowRunJsx }), { all: settings.allTools });
// Ghi chú motion của người dùng được đọc lại mỗi lượt, nên sửa file là có hiệu lực ngay
const systemPrompt = () => {
  const notes = notesForPrompt();
  return (
    SYSTEM_PROMPT +
    (notes ? `\n\nThe user's motion notes (from ${notesPath()}; follow them over the defaults):\n${notes}` : "") +
    (settings.readOnly ? "\n\nREAD-ONLY MODE: the user turned off editing. Only inspect the project; if asked to change something, explain that read-only mode is on in the panel settings." : "")
  );
};

// MCP endpoint cho Claude Code: mở lại khi danh sách tool đổi theo cài đặt
let mcpPromise = null, mcpKey = "";
async function getMcp() {
  const tools = activeTools();
  const key = tools.map((t) => t.name).join(",");
  if (mcpPromise && key !== mcpKey) { const old = await mcpPromise; await old.close(); mcpPromise = null; }
  mcpKey = key;
  return (mcpPromise ||= startMcpHttpServer({ tools, name: "after-effects", version: VERSION }));
}

const backends = {
  api: createApiBackend({ getTools: activeTools, getSystemPrompt: systemPrompt, getSettings: () => settings }),
  "claude-code": createClaudeCodeBackend({ getSystemPrompt: systemPrompt, getSettings: () => settings, getMcp, workDir }),
};
const backend = () => backends[settings.backend] || backends["claude-code"];

// ---------- Hiển thị ----------
const log = $("log");
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const registry = new MentionRegistry();

function highlightMentions(html) {
  const labels = [...registry.map.keys()].sort((a, b) => b.length - a.length);
  for (const label of labels) {
    const token = esc("@" + label);
    html = html.split(token).join(`<span class="mention" data-label="${esc(label)}">${token}</span>`);
  }
  return html;
}

// Markdown tối giản: khối code, `code`, **đậm**, đoạn văn.
function renderMarkdown(src) {
  const blocks = String(src).split(/```/);
  return blocks
    .map((part, i) => {
      if (i % 2 === 1) return `<pre><code>${esc(part.replace(/^[\w-]*\n/, ""))}</code></pre>`;
      return part
        .split(/\n{2,}/)
        .filter((p) => p.trim())
        .map((p) => {
          let h = esc(p.trim());
          h = h.replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>");
          return `<p>${highlightMentions(h)}</p>`;
        })
        .join("");
    })
    .join("");
}

const scrollDown = () => { log.scrollTop = log.scrollHeight; };

function addUserMessage(text, images = []) {
  log.querySelector(".empty")?.remove();
  const el = document.createElement("div");
  el.className = "msg user";
  el.innerHTML = highlightMentions(esc(text)) +
    (images.length ? `<div class="thumbs">${images.map((im) => `<img src="data:${im.mediaType};base64,${im.data}" alt="">`).join("")}</div>` : "");
  log.appendChild(el);
  scrollDown();
}

/** Một lượt trả lời của Claude: chữ, suy nghĩ và các lần gọi tool xen kẽ theo thứ tự. */
function createAssistantView() {
  const el = document.createElement("div");
  el.className = "msg assistant";
  log.appendChild(el);
  let textEl = null, textBuf = "", thinkEl = null, thinkBuf = "";
  const toolEls = new Map();
  const endThinking = () => {
    if (thinkEl) thinkEl.querySelector("summary").textContent = "Đã suy nghĩ";
    thinkEl = null;
  };

  return {
    text(delta) {
      endThinking();
      if (!textEl) { textEl = document.createElement("div"); textEl.className = "text"; el.appendChild(textEl); textBuf = ""; }
      textBuf += delta;
      textEl.innerHTML = renderMarkdown(textBuf);
      scrollDown();
    },
    thinking(delta) {
      if (!thinkEl) {
        thinkEl = document.createElement("details");
        thinkEl.className = "thinking";
        thinkEl.innerHTML = "<summary>Đang suy nghĩ…</summary><div></div>";
        el.appendChild(thinkEl);
        thinkBuf = "";
      }
      thinkBuf += delta;
      thinkEl.querySelector("div").textContent = thinkBuf;
    },
    toolStart({ id, name, input }) {
      textEl = null; endThinking();
      const d = document.createElement("details");
      d.className = "tool running";
      d.innerHTML = `<summary><span class="state"></span><span class="name">${esc(name)}</span></summary><div class="detail"></div>`;
      d.querySelector(".detail").textContent = JSON.stringify(input, null, 2);
      el.appendChild(d);
      toolEls.set(id, d);
      scrollDown();
    },
    toolEnd({ id, isError, content }) {
      const d = toolEls.get(id);
      if (!d) return;
      d.className = `tool ${isError ? "err" : "ok"}`;
      const detail = d.querySelector(".detail");
      for (const c of content || []) {
        if (c.type === "image" && c.source && c.source.data) {
          const img = document.createElement("img");
          img.src = `data:${c.source.media_type};base64,${c.source.data}`;
          // ảnh xem trước frame: hiện luôn ngoài khung tool
          const shown = img.cloneNode();
          shown.className = "preview";
          d.after(shown);
          detail.appendChild(img);
        } else if (c.type === "text") {
          const pre = document.createElement("div");
          pre.textContent = "→ " + c.text;
          detail.appendChild(pre);
        }
      }
      if (isError) d.open = true;
      scrollDown();
    },
    status(text) {
      const s = document.createElement("div");
      s.className = "status";
      s.textContent = text;
      el.appendChild(s);
      scrollDown();
    },
    error(text) {
      const s = document.createElement("div");
      s.className = "error";
      s.textContent = text;
      el.appendChild(s);
      scrollDown();
    },
    done(costUsd, model) {
      endThinking();
      const info = [prettyModel(model), typeof costUsd === "number" && costUsd > 0 ? `≈ $${costUsd.toFixed(4)}` : ""].filter(Boolean).join(" · ");
      if (info) {
        const c = document.createElement("div");
        c.className = "cost";
        c.textContent = info;
        el.appendChild(c);
      }
    },
  };
}

// Bấm vào mention trong chat → chọn layer đó trong AE
log.addEventListener("click", (e) => {
  const m = e.target.closest && e.target.closest(".mention");
  if (!m) return;
  const ref = registry.map.get(m.dataset.label);
  if (ref) revealLayer(ref.comp, ref.kind === "layer" ? ref.index : ref.layerIndex).catch(() => {});
});

// ---------- Gửi tin ----------
const input = $("input");
const sendBtn = $("send");
let busy = false;
let controller = null;
let lastSelection = null;
let runningTool = ""; // tool Claude đang chạy, để cảnh báo "AE đang bận" nói rõ đang chờ gì
/** Chờ promise nhưng bấm Dừng là thoát ngay (evalScript không huỷ được). */
const orAbort = (promise, signal) => new Promise((res, rej) => {
  if (signal.aborted) return rej(new Error("aborted"));
  signal.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
  promise.then(res, rej);
});

function setBusy(b) {
  busy = b;
  sendBtn.textContent = b ? "Dừng" : "Gửi";
  sendBtn.classList.toggle("stop", b);
}

async function send() {
  const text = input.value.trim();
  if ((!text && !attachments.length) || busy) return;
  const images = attachments.splice(0);
  renderAttachments();
  input.value = "";
  hidePopup();
  addUserMessage(text, images);
  setBusy(true);
  const view = createAssistantView();
  let usedModel = "";
  controller = new AbortController();
  try {
    let selection = lastSelection;
    try { selection = await orAbort(getSelection(), controller.signal); } catch (e) { if (controller.signal.aborted) throw e; }
    // Học từ những lần người dùng tự chỉnh animation Claude làm lần trước (tự động, không tốn lượt của Claude)
    let learnedNote = "";
    if (!settings.readOnly) {
      try {
        const r = await orAbort(toolByName("ae_learn_from_edits").handler({ quiet: true }), controller.signal);
        const changes = JSON.parse(r.content[0].text).changes || [];
        if (changes.length) {
          view.status("Đã học từ chỉnh sửa của bạn: " + changes.join("; "));
          learnedNote = `<ae_learned_edits>\nNgười dùng đã tự chỉnh animation bạn làm lần trước (đã ghi vào mục "Bạn hay chỉnh"): ${changes.join("; ")}\n</ae_learned_edits>\n\n`;
        }
      } catch (e) { if (controller.signal.aborted) throw e; }
    }
    const content = messageContent(learnedNote + buildUserMessage(text || "(xem ảnh đính kèm)", selection, registry), images);
    await backend().send({
      content,
      signal: controller.signal,
      onEvent: (ev) => {
        if (ev.type === "text") view.text(ev.delta);
        else if (ev.type === "thinking") view.thinking(ev.delta);
        else if (ev.type === "tool_start") { view.toolStart(ev); noteAnimated(ev); runningTool = ev.name === "ae_call" && ev.input ? ev.input.tool : ev.name; }
        else if (ev.type === "tool_end") { view.toolEnd(ev); runningTool = ""; }
        else if (ev.type === "status") view.status(ev.text);
        else if (ev.type === "done") view.done(ev.costUsd, usedModel);
        else if (ev.type === "model") usedModel = ev.model;
      },
    });
  } catch (err) {
    if (controller.signal.aborted) view.status("Đã dừng.");
    else view.error(settings.backend === "api" ? describeApiError(err) : String((err && err.message) || err));
  } finally {
    runningTool = "";
    if (!isBusy()) await snapshotAnimated(); // AE còn kẹt (vừa bấm Dừng) thì để lượt sau
    setBusy(false);
    controller = null;
    persistChat();
    refreshSelection();
  }
}

sendBtn.addEventListener("click", () => (busy ? controller && controller.abort() : send()));

// ---------- Mention: gõ @ ----------
const popup = $("mention-popup");
let popupItems = [];
let popupIndex = 0;
let popupQueryStart = -1;
let layerCache = null;

function hidePopup() { popup.hidden = true; popupQueryStart = -1; }

function insertMention(ref, replaceFrom = -1) {
  const label = registry.add(ref);
  const token = `@${label} `;
  const pos = input.selectionStart;
  const start = replaceFrom >= 0 ? replaceFrom : pos;
  const before = input.value.slice(0, start);
  const pad = before && !/\s$/.test(before) ? " " : "";
  input.value = before + pad + token + input.value.slice(pos);
  const caret = (before + pad + token).length;
  input.focus();
  input.setSelectionRange(caret, caret);
  hidePopup();
}

const KIND = { layer: "layer", effect: "effect", property: "prop", group: "group", mask: "mask" };

function renderPopup() {
  if (!popupItems.length) {
    popup.innerHTML = `<div class="none">Không có layer/effect khớp${layerCache && !layerCache.comp ? " (chưa mở comp nào)" : ""}.</div>`;
  } else {
    popup.innerHTML =
      `<div class="head">${esc(layerCache && layerCache.comp ? layerCache.comp : "")} · ↑↓ chọn · Enter chèn · Esc đóng</div>` +
      popupItems
        .map((r, i) => `<div class="item${i === popupIndex ? " active" : ""}" data-i="${i}"><span class="k">${KIND[r.kind] || r.kind}</span>${esc(baseLabel(r))}</div>`)
        .join("");
  }
  popup.hidden = false;
  popup.querySelector(".item.active")?.scrollIntoView({ block: "nearest" });
}

async function updatePopup() {
  const before = input.value.slice(0, input.selectionStart);
  const m = before.match(/(^|\s)@([^\s@]*)$/);
  if (!m) return hidePopup();
  const start = before.length - m[2].length - 1;
  if (popupQueryStart !== start || !layerCache) {
    try { layerCache = await listLayers(); } catch { layerCache = null; }
  }
  popupQueryStart = start;
  popupItems = suggestionRefs(layerCache, m[2], selectionRefs(lastSelection));
  popupIndex = Math.min(popupIndex, Math.max(0, popupItems.length - 1));
  renderPopup();
}

input.addEventListener("input", () => { popupIndex = 0; updatePopup(); });
input.addEventListener("click", updatePopup);
input.addEventListener("keydown", (e) => {
  if (!popup.hidden && popupItems.length) {
    if (e.key === "ArrowDown") { popupIndex = (popupIndex + 1) % popupItems.length; renderPopup(); return e.preventDefault(); }
    if (e.key === "ArrowUp") { popupIndex = (popupIndex - 1 + popupItems.length) % popupItems.length; renderPopup(); return e.preventDefault(); }
    if (e.key === "Enter" || e.key === "Tab") { insertMention(popupItems[popupIndex], popupQueryStart); return e.preventDefault(); }
  }
  if (e.key === "Escape" && !popup.hidden) { hidePopup(); return e.preventDefault(); }
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
popup.addEventListener("mousedown", (e) => {
  const it = e.target.closest(".item");
  if (!it) return;
  e.preventDefault();
  insertMention(popupItems[Number(it.dataset.i)], popupQueryStart);
});
input.addEventListener("blur", () => setTimeout(hidePopup, 150));

// ---------- Thanh "Đang chọn" (đọc selection của AE định kỳ) ----------
const selBar = $("selection");
let lastSelKey = "";

function renderSelection(sel) {
  const refs = selectionRefs(sel);
  const key = JSON.stringify(refs);
  if (key === lastSelKey) return;
  lastSelKey = key;
  selBar.innerHTML = "";
  if (!refs.length) {
    selBar.innerHTML = `<span class="label">${sel && sel.comp ? "Chọn layer/effect trong AE để nhắc tới nó" : "Chưa mở comp nào"}</span>`;
    return;
  }
  const lab = document.createElement("span");
  lab.className = "label";
  lab.textContent = "Đang chọn:";
  selBar.appendChild(lab);
  for (const r of refs.slice(0, 12)) {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.title = "Chèn vào tin nhắn";
    chip.innerHTML = `<span class="k">@</span>${esc(baseLabel(r))}`;
    chip.addEventListener("click", () => insertMention(r));
    selBar.appendChild(chip);
  }
  // Học animation người dùng vừa tự làm trên các layer đang chọn
  if (sel.layers.length) {
    const learn = document.createElement("button");
    learn.className = "chip learn";
    learn.title = "Claude đọc keyframe thật của các layer đang chọn, lưu thành công thức và ghi vào ghi chú motion";
    learn.textContent = "✦ Học animation này";
    learn.addEventListener("click", () => learnSelection(sel));
    selBar.appendChild(learn);
    // Keyframe sạch + lớp chuyển động: chạy thẳng trong AE, không tốn lượt chat
    const roles = document.createElement("button");
    roles.className = "chip tool";
    roles.title = "Tô màu keyframe theo lớp chuyển động: Vào (xanh lá), Ra (đỏ), Chính (vàng), Camera (xanh dương)… — chỉ key chưa có màu";
    roles.textContent = "🎨 Tô màu lớp";
    roles.addEventListener("click", () => quickTool(roles, "ae_keyframe_roles", { action: "auto", layers: sel.layers.map((l) => l.index) }, (r) => {
      const n = {};
      for (const l of r.layers || []) for (const [k, v] of Object.entries(l.labeled || {})) n[k] = (n[k] || 0) + v;
      return Object.keys(n).length ? "Đã tô: " + Object.entries(n).map(([k, v]) => `${ROLE_VI[k] || k} ${v}`).join(", ") : "Không có key nào chưa tô màu";
    }));
    selBar.appendChild(roles);
    const clean = document.createElement("button");
    clean.className = "chip tool";
    clean.title = "Dọn keyframe: về đúng frame, bỏ key thừa, rút gọn key dày (bake), tô màu lớp";
    clean.textContent = "🧹 Dọn keyframe";
    clean.addEventListener("click", () => quickTool(clean, "ae_clean_keyframes", { layers: sel.layers.map((l) => l.index), simplify: true }, (r) => {
      const ls = r.layers || [];
      const sum = (k) => ls.reduce((s, l) => s + (l[k] || 0), 0);
      const simp = (r.simplified || []).map((x) => `${x.property} ${x.keysBefore}→${x.keysAfter} key`);
      const warn = ls.flatMap((l) => l.warnings || []);
      return [`Về đúng frame ${sum("snapped")}, bỏ ${sum("removed")} key thừa`, simp.length ? "rút gọn: " + simp.join(", ") : "", warn.length ? "⚠ " + warn.slice(0, 3).join("; ") : ""].filter(Boolean).join(" · ");
    }));
    selBar.appendChild(clean);
  }
}

const ROLE_VI = { in: "Vào", out: "Ra", action: "Chính", camera: "Camera", secondary: "Phụ", loop: "Lặp", transition: "Chuyển cảnh" };
async function quickTool(btn, name, args, summarize) {
  if (busy || btn.disabled) return;
  if (settings.readOnly) { addNote("Đang ở chế độ chỉ đọc."); return; }
  btn.disabled = true;
  try {
    const t = toolByName(name);
    const res = await t.handler(args);
    const r = JSON.parse(res.content[0].text);
    addNote(summarize(r));
  } catch (e) {
    addNote("Lỗi: " + (e.message || e));
  } finally { btn.disabled = false; }
}
function addNote(textMsg) {
  log.querySelector(".empty")?.remove();
  const el = document.createElement("div");
  el.className = "msg note";
  el.textContent = textMsg;
  log.appendChild(el);
  scrollDown();
}

function learnSelection(sel) {
  if (busy) return;
  const labels = sel.layers.map((l) => "@" + registry.add({ kind: "layer", comp: sel.comp, index: l.index, name: l.name, type: l.type }));
  input.value = `Học cách mình animate ${labels.join(" ")}: phân tích, lưu thành công thức và ghi vào ghi chú motion (ae_learn_animation).`;
  send();
}

async function refreshSelection() {
  if (busy || document.hidden || isBusy()) return;
  try {
    lastSelection = await getSelection({ background: true });
    switchProject(lastSelection.project);
    renderSelection(lastSelection);
  } catch (e) {
    if (isBusy()) return; // AE đang bận: giữ nguyên thanh "Đang chọn", đọc lại sau
    if (!lastSelKey.startsWith("ERR")) { lastSelKey = "ERR"; selBar.innerHTML = `<span class="label">${esc(e.message || e)}</span>`; }
  }
}
// Chỉ đọc định kỳ khi người dùng vừa dùng panel; để yên thì ngừng hẳn cho AE rảnh (AE hay render cache lúc nghỉ),
// rê chuột hoặc bấm vào panel là đọc lại ngay.
const IDLE_MS = 30000;
let lastActive = Date.now();
function wake() {
  const wasIdle = Date.now() - lastActive > 1000;
  lastActive = Date.now();
  if (wasIdle) refreshSelection();
}
for (const ev of ["mousemove", "mousedown", "keydown", "wheel", "dragover"]) document.addEventListener(ev, wake, { passive: true });
window.addEventListener("focus", wake);
setInterval(() => { if (Date.now() - lastActive < IDLE_MS) refreshSelection(); }, 1000);
refreshSelection();

// ---------- Cài đặt + chat mới ----------
const settingsEl = $("settings");
const FIELDS = ["backend", "apiKey", "model", "claudePath", "ccModel", "figmaToken", "readOnly", "allowRunJsx", "allTools"];
const isCheck = (el) => el.type === "checkbox";

function syncSettingsForm() {
  for (const f of FIELDS) { const el = $("s-" + f); if (isCheck(el)) el.checked = !!settings[f]; else el.value = settings[f]; }
  for (const el of settingsEl.querySelectorAll("[data-for]")) el.hidden = el.dataset.for !== settings.backend;
  $("backend-badge").textContent = (settings.backend === "api" ? "API" : "Claude Code") + (settings.readOnly ? " · chỉ đọc" : "");
  syncPickers();
}
// Hai ô chọn nhanh dưới khung chat: model + effort của kết nối đang dùng (áp dụng từ tin nhắn sau).
// Menu tự vẽ, mở LÊN TRÊN: menu của <select> trong CEP bị cắt ở mép dưới panel.
const pickerMenu = $("picker-menu");
let openPicker = null;
const picker = () => PICKERS[settings.backend] || PICKERS["claude-code"];
function pickerInfo(id) {
  const p = picker(), isModel = id === "q-model";
  const field = isModel ? p.modelField : p.effortField, base = isModel ? p.models : p.efforts;
  const value = settings[field] || (isModel && p.fallbackModel) || base[0][0];
  const options = base.some(([v]) => v === value) ? base : [...base, [value, value]]; // model tự nhập trong ⚙
  return { field, value, options };
}
function syncPickers() {
  closePicker();
  for (const id of ["q-model", "q-effort"]) {
    const { value, options } = pickerInfo(id);
    $(id).dataset.value = value;
    $(id).querySelector("span").textContent = options.find(([v]) => v === value)[1].split(" — ")[0];
  }
}
function closePicker(focus = false) {
  if (!openPicker) return;
  const btn = $(openPicker);
  btn.setAttribute("aria-expanded", "false");
  pickerMenu.hidden = true;
  openPicker = null;
  if (focus) btn.focus();
}
function togglePicker(id) {
  if (openPicker === id) return closePicker();
  closePicker();
  const { field, value, options } = pickerInfo(id), btn = $(id);
  pickerMenu.innerHTML = "";
  for (const [v, label] of options) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.value = v;
    b.setAttribute("role", "menuitemradio");
    b.setAttribute("aria-checked", String(v === value));
    b.textContent = label;
    b.addEventListener("click", () => { settings[field] = v; saveSettings(); closePicker(true); syncSettingsForm(); });
    pickerMenu.appendChild(b);
  }
  // không cao quá phần panel phía trên hai ô (panel thấp thì cuộn trong menu)
  pickerMenu.style.maxHeight = Math.max(60, btn.getBoundingClientRect().top - 12) + "px";
  pickerMenu.style.left = btn.offsetLeft + "px";
  pickerMenu.hidden = false;
  // không tràn mép phải khi panel hẹp
  const over = pickerMenu.getBoundingClientRect().right - (window.innerWidth - 8);
  if (over > 0) pickerMenu.style.left = Math.max(0, btn.offsetLeft - over) + "px";
  btn.setAttribute("aria-expanded", "true");
  openPicker = id;
  (pickerMenu.querySelector("[aria-checked=true]") || pickerMenu.firstChild).focus();
}
for (const id of ["q-model", "q-effort"]) $(id).addEventListener("click", () => togglePicker(id));
pickerMenu.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.preventDefault(); closePicker(true); }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const items = [...pickerMenu.children], i = items.indexOf(document.activeElement);
  items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
});
document.addEventListener("mousedown", (e) => { if (openPicker && !$("pickers").contains(e.target)) closePicker(); });
window.addEventListener("blur", () => closePicker());
window.addEventListener("resize", () => closePicker());

for (const f of FIELDS) {
  $("s-" + f).addEventListener("change", (e) => {
    const changedBackend = f === "backend" && settings.backend !== e.target.value;
    settings[f] = isCheck(e.target) ? e.target.checked : e.target.value.trim();
    saveSettings();
    syncSettingsForm();
    if (changedBackend) newChat();
  });
}
$("toggle-settings").addEventListener("click", () => { settingsEl.hidden = !settingsEl.hidden; });
$("close-settings").addEventListener("click", () => { settingsEl.hidden = true; });

const EMPTY_HTML = `<div class="empty"><p><b>Cuộc trò chuyện mới.</b></p><p>Gõ <kbd>@</kbd> để nhắc tới layer hoặc effect. Dán (Cmd+V) hoặc kéo ảnh / video ref vào ô chat.</p></div>`;
function newChat() {
  if (busy && controller) controller.abort();
  for (const b of Object.values(backends)) b.reset();
  registry.clear();
  log.innerHTML = EMPTY_HTML;
  if (projectLoaded) deleteChat(currentProject);
}
$("new-chat").addEventListener("click", newChat);

syncSettingsForm();
if (settings.backend === "api" && !settings.apiKey) settingsEl.hidden = false;
input.focus();

// ---------- Cập nhật từ GitHub Release ----------
const banner = $("update-banner");
const updateStatus = $("update-status");
$("version-badge").textContent = "v" + VERSION;
let latest = null;

function extensionDir() {
  const cep = window.__adobe_cep__;
  return cep && cep.getSystemPath ? normalizeExtensionPath(cep.getSystemPath("extension")) : "";
}

function showBanner() {
  if (!latest || compareVersions(latest.version, VERSION) <= 0) { banner.hidden = true; return; }
  banner.hidden = false;
  banner.innerHTML =
    `<span>Có bản mới <b>v${esc(latest.version)}</b></span>` +
    (latest.assets.panel ? `<button id="do-update" class="primary">Cập nhật panel</button>` : "") +
    `<button id="open-release">Xem</button>`;
  $("open-release").addEventListener("click", () => openUrl(latest.url));
  const btn = $("do-update");
  if (btn) btn.addEventListener("click", doUpdate);
}

async function checkForUpdate(manual = false) {
  const btn = $("check-update");
  if (manual) { updateStatus.textContent = "Đang kiểm tra…"; btn.disabled = true; btn.textContent = "Đang kiểm tra…"; }
  try {
    latest = await getLatestRelease();
    const newer = compareVersions(latest.version, VERSION) > 0;
    updateStatus.textContent = newer ? `Có bản mới v${latest.version}.` : `Đang dùng bản mới nhất (v${VERSION}).`;
    showBanner();
  } catch (e) {
    updateStatus.textContent = "Không kiểm tra được: " + String(e.message || e);
  } finally {
    btn.disabled = false;
    btn.textContent = "Kiểm tra cập nhật";
  }
}

async function doUpdate() {
  if (busy) return;
  const btn = $("do-update");
  const say = (t) => { if (btn) btn.textContent = t; };
  try {
    btn && (btn.disabled = true);
    await installPanelUpdate({ asset: latest.assets.panel, extensionDir: extensionDir(), onProgress: say });
    say("Xong, đang tải lại…");
    setTimeout(() => location.reload(), 600);
  } catch (e) {
    btn && (btn.disabled = false);
    say("Cập nhật panel");
    banner.insertAdjacentHTML("beforeend", `<div class="err">${esc(e.message || e)}</div>`);
  }
}

$("check-update").addEventListener("click", () => checkForUpdate(true));
$("version-badge").addEventListener("click", () => { settingsEl.hidden = false; checkForUpdate(true); });
setTimeout(() => checkForUpdate(false), 3000);
setInterval(() => checkForUpdate(false), 6 * 3600 * 1000);

// ---------- Tự chụp lại animation Claude vừa làm (để học khi người dùng chỉnh lại) ----------
const toolByName = (n) => allTools.find((t) => t.name === n);
const ANIM_TOOLS = new Set(["ae_set_keyframes", "ae_animate", "ae_edit_keyframes", "ae_library_apply", "ae_copy_animation", "ae_apply_reference_motion"]);
let animated = new Map(); // comp → Set(layer)

function noteAnimated(ev) {
  let name = String(ev.name || "").replace(/^mcp__after-effects__/, ""), input = ev.input;
  if (name === "ae_call" && input) { name = input.tool; input = input.args || {}; } // tool gọi qua ae_call
  if (!ANIM_TOOLS.has(name) || !input) return;
  const i = input, key = i.comp || "";
  const layers = [].concat(i.layer ?? [], i.layers ?? [], i.to ?? []);
  if (!layers.length) return;
  if (!animated.has(key)) animated.set(key, new Set());
  layers.forEach((l) => animated.get(key).add(l));
}

async function snapshotAnimated() {
  const todo = animated;
  animated = new Map();
  if (settings.readOnly) return;
  for (const [comp, layers] of todo) {
    try { await toolByName("ae_snapshot_animation").handler({ comp: comp || undefined, layers: [...layers] }); } catch {}
  }
}

// ---------- Lịch sử chat theo project ----------
let currentProject = null, projectLoaded = false;

function persistChat() {
  if (!projectLoaded) return;
  try {
    saveChat(currentProject, {
      backend: settings.backend,
      html: log.innerHTML,
      mentions: [...registry.map.entries()],
      state: Object.fromEntries(Object.entries(backends).map(([k, b]) => [k, b.getState()])),
    });
  } catch (e) { console.error("Không lưu được lịch sử chat:", e); }
}

function restoreChat(project) {
  for (const b of Object.values(backends)) b.reset();
  registry.clear();
  const saved = loadChat(project);
  if (!saved) { log.innerHTML = EMPTY_HTML; return; }
  for (const [k, st] of Object.entries(saved.state || {})) backends[k] && backends[k].setState(st);
  for (const [label, ref] of saved.mentions || []) registry.map.set(label, ref);
  log.innerHTML = saved.html || EMPTY_HTML;
  log.insertAdjacentHTML("beforeend", `<div class="status restored">— Lịch sử của project này (${esc(new Date(saved.savedAt).toLocaleString())}). Bấm ＋ để bắt đầu mới. —</div>`);
  scrollDown();
}

function switchProject(project) {
  project = project || null;
  if (projectLoaded && project === currentProject) return;
  if (busy) return; // đổi khi lượt hiện tại xong
  if (projectLoaded) persistChat();
  currentProject = project;
  projectLoaded = true;
  restoreChat(project);
}

// ---------- Ảnh / file đính kèm (dán hoặc kéo thả) ----------
const attachments = [];
const attBar = $("attachments");

function renderAttachments() {
  attBar.hidden = !attachments.length;
  attBar.innerHTML = attachments
    .map((im, i) => `<span class="att"><img src="data:${im.mediaType};base64,${im.data}" alt=""><button data-i="${i}" title="Bỏ">×</button></span>`)
    .join("");
}
attBar.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-i]");
  if (b) { attachments.splice(Number(b.dataset.i), 1); renderAttachments(); }
});

async function addFiles(files) {
  for (const f of files) {
    if (f.type && f.type.startsWith("image/")) {
      if (attachments.length >= MAX_IMAGES) break;
      try { attachments.push(await readImage(f)); } catch (e) { console.error(e); }
    } else {
      const p = filePath(f);
      const note = p ? `[Tệp: ${p}]` : `[Tệp ${f.name}: panel không đọc được đường dẫn — hãy gõ đường dẫn đầy đủ]`;
      input.value = (input.value ? input.value.replace(/\s*$/, " ") : "") + note + " ";
    }
  }
  renderAttachments();
  input.focus();
}

input.addEventListener("paste", (e) => {
  const files = [...(e.clipboardData && e.clipboardData.files ? e.clipboardData.files : [])];
  if (files.length) { e.preventDefault(); addFiles(files); }
});
for (const el of [$("composer"), log]) {
  el.addEventListener("dragover", (e) => { e.preventDefault(); $("composer").classList.add("drop"); });
  el.addEventListener("dragleave", () => $("composer").classList.remove("drop"));
  el.addEventListener("drop", (e) => {
    e.preventDefault();
    $("composer").classList.remove("drop");
    if (e.dataTransfer && e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]);
  });
}

// ---------- Báo khi AE không phản hồi (thường do hộp thoại đang mở) ----------
const aeWait = $("ae-wait");
let waitTimer = null;
onSlow((startedAt) => {
  clearInterval(waitTimer);
  aeWait.hidden = !startedAt;
  if (!startedAt) return;
  const show = () => {
    const s = Math.round((Date.now() - startedAt) / 1000);
    aeWait.textContent = runningTool
      ? `AE đang chạy ${runningTool} (${s}s), tạm đứng là bình thường. Nếu có hộp thoại mở trong AE, hãy đóng nó.`
      : `After Effects chưa phản hồi (${s}s): có thể đang render hoặc có hộp thoại mở. Bấm Dừng nếu không muốn chờ.`;
  };
  show();
  waitTimer = setInterval(show, 1000);
});

// ---------- Mở ghi chú motion / thư viện ----------
function openPath(p) {
  if (process.platform === "win32") execFile("explorer", [p]);
  else execFile("open", [p]);
}
$("open-notes").addEventListener("click", () => { readNotes(); openPath(notesPath()); });
$("open-library").addEventListener("click", () => { fs.mkdirSync(libraryDir(), { recursive: true }); openPath(libraryDir()); });
// Xem lại và viết gọn mọi ghi chú (ghi chú motion + kiến thức người dùng thêm) → tốn ít token hơn mỗi lượt
$("compact-notes").addEventListener("click", () => {
  if (busy) return;
  settingsEl.hidden = true;
  input.value = "Xem lại TẤT CẢ ghi chú của tôi (ae_notes_compact collect: ghi chú motion + kiến thức tôi đã thêm) và viết lại cho ngắn gọn: gộp ý trùng, bỏ chữ thừa, giữ mọi quy tắc và mọi con số, gạch đầu dòng ngắn. Ý nào mâu thuẫn thì hỏi tôi trước. Cho tôi xem bản gọn (và số ký tự trước → sau) để duyệt, tôi đồng ý thì mới ghi (ae_notes_compact apply, có sao lưu bản cũ).";
  send();
});
$("open-knowledge").addEventListener("click", () => { fs.mkdirSync(knowledgeDir(), { recursive: true }); openPath(knowledgeDir()); });

