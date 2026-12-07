// Panel chat Claude trong After Effects (CEP). Nạp bởi panel/index.html sau khi build bằng esbuild.
import fs from "fs";
import os from "os";
import path from "path";
import { createTools, filterTools } from "../../server/tools.js";
import { runJsx, getSelection, listLayers, revealLayer } from "./ae.js";
import { MentionRegistry, buildUserMessage, selectionRefs, suggestionRefs, baseLabel } from "./mentions.js";
import { SYSTEM_PROMPT } from "./prompt.js";
import { startMcpHttpServer } from "./mcp-http.js";
import { createApiBackend, describeApiError } from "./backends/api.js";
import { createClaudeCodeBackend } from "./backends/claude-code.js";
import pkg from "../../package.json";
import { getLatestRelease, installPanelUpdate, compareVersions, normalizeExtensionPath, openUrl } from "./updater.js";

const VERSION = pkg.version;
const $ = (id) => document.getElementById(id);

// ---------- Cài đặt (localStorage của panel) ----------
const DEFAULTS = { backend: "claude-code", apiKey: "", model: "claude-opus-5-5", effort: "medium", claudePath: "", ccModel: "", readOnly: false, allowRunJsx: true, githubToken: "" };
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem("ae-claude-settings") || "{}") };
const saveSettings = () => localStorage.setItem("ae-claude-settings", JSON.stringify(settings));

// ---------- Tool + backend ----------
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-claude-panel-"));
const allTools = createTools({ runJsx, workDir });
const activeTools = () => filterTools(allTools, { readOnly: settings.readOnly, allowRunJsx: settings.allowRunJsx });
const systemPrompt = () =>
  SYSTEM_PROMPT + (settings.readOnly ? "\n\nREAD-ONLY MODE: the user turned off editing. Only inspect the project; if asked to change something, explain that read-only mode is on in the panel settings." : "");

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

function addUserMessage(text) {
  log.querySelector(".empty")?.remove();
  const el = document.createElement("div");
  el.className = "msg user";
  el.innerHTML = highlightMentions(esc(text));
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
    done(costUsd) {
      endThinking();
      if (typeof costUsd === "number" && costUsd > 0) {
        const c = document.createElement("div");
        c.className = "cost";
        c.textContent = `≈ $${costUsd.toFixed(4)}`;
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

function setBusy(b) {
  busy = b;
  sendBtn.textContent = b ? "Dừng" : "Gửi";
  sendBtn.classList.toggle("stop", b);
}

async function send() {
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = "";
  hidePopup();
  addUserMessage(text);
  setBusy(true);
  const view = createAssistantView();
  controller = new AbortController();
  try {
    let selection = lastSelection;
    try { selection = await getSelection(); } catch {}
    const content = buildUserMessage(text, selection, registry);
    await backend().send({
      content,
      signal: controller.signal,
      onEvent: (ev) => {
        if (ev.type === "text") view.text(ev.delta);
        else if (ev.type === "thinking") view.thinking(ev.delta);
        else if (ev.type === "tool_start") view.toolStart(ev);
        else if (ev.type === "tool_end") view.toolEnd(ev);
        else if (ev.type === "status") view.status(ev.text);
        else if (ev.type === "done") view.done(ev.costUsd);
      },
    });
  } catch (err) {
    if (controller.signal.aborted) view.status("Đã dừng.");
    else view.error(settings.backend === "api" ? describeApiError(err) : String((err && err.message) || err));
  } finally {
    setBusy(false);
    controller = null;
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
}

async function refreshSelection() {
  if (busy || document.hidden) return;
  try {
    lastSelection = await getSelection();
    renderSelection(lastSelection);
  } catch (e) {
    if (!lastSelKey.startsWith("ERR")) { lastSelKey = "ERR"; selBar.innerHTML = `<span class="label">${esc(e.message || e)}</span>`; }
  }
}
setInterval(refreshSelection, 1000);
refreshSelection();

// ---------- Cài đặt + chat mới ----------
const settingsEl = $("settings");
const FIELDS = ["backend", "apiKey", "model", "effort", "claudePath", "ccModel", "readOnly", "allowRunJsx", "githubToken"];
const isCheck = (el) => el.type === "checkbox";

function syncSettingsForm() {
  for (const f of FIELDS) { const el = $("s-" + f); if (isCheck(el)) el.checked = !!settings[f]; else el.value = settings[f]; }
  for (const el of settingsEl.querySelectorAll("[data-for]")) el.hidden = el.dataset.for !== settings.backend;
  $("backend-badge").textContent = (settings.backend === "api" ? "API" : "Claude Code") + (settings.readOnly ? " · chỉ đọc" : "");
}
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

function newChat() {
  if (busy && controller) controller.abort();
  for (const b of Object.values(backends)) b.reset();
  registry.clear();
  log.innerHTML = `<div class="empty"><p><b>Cuộc trò chuyện mới.</b></p><p>Gõ <kbd>@</kbd> để nhắc tới layer hoặc effect.</p></div>`;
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
  if (manual) updateStatus.textContent = "Đang kiểm tra…";
  try {
    latest = await getLatestRelease({ token: settings.githubToken });
    const newer = compareVersions(latest.version, VERSION) > 0;
    updateStatus.textContent = newer ? `Có bản mới v${latest.version}.` : `Đang dùng bản mới nhất (v${VERSION}).`;
    showBanner();
  } catch (e) {
    updateStatus.textContent = String(e.message || e);
  }
}

async function doUpdate() {
  if (busy) return;
  const btn = $("do-update");
  const say = (t) => { if (btn) btn.textContent = t; };
  try {
    btn && (btn.disabled = true);
    await installPanelUpdate({ asset: latest.assets.panel, extensionDir: extensionDir(), token: settings.githubToken, onProgress: say });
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

