// Build các file đính kèm GitHub Release vào dist/release/:
//   After-Effects-MCP-v<ver>.mcpb       — extension cho Claude Desktop (bấm đúp để cài)
//   Claude-AE-Panel-v<ver>.zip          — panel cho After Effects, đã build sẵn, kèm script cài cho macOS/Windows
// Dùng: npm run release:build  (cần lệnh `zip`)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const v = pkg.version;
const out = path.join(root, "dist/release");
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit" });

// Version phải khớp ở cả 3 nơi
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const csxs = fs.readFileSync(path.join(root, "panel/CSXS/manifest.xml"), "utf8");
if (manifest.version !== v || !csxs.includes(`ExtensionBundleVersion="${v}"`)) {
  throw new Error(`Version lệch: package.json ${v}, manifest.json ${manifest.version}, CSXS/manifest.xml phải có ExtensionBundleVersion="${v}"`);
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// 1. .mcpb
run("npm", ["run", "pack"]);
fs.copyFileSync(path.join(root, "dist/After-Effects-MCP.mcpb"), path.join(out, `After-Effects-MCP-v${v}.mcpb`));

// 2. Panel
run("node", ["scripts/build-panel.mjs"]);
const stage = path.join(out, "panel-stage");
const ext = path.join(stage, "com.hdhai.ae.claude");
fs.mkdirSync(ext, { recursive: true });
for (const item of ["CSXS", "dist", "index.html", "style.css"]) {
  fs.cpSync(path.join(root, "panel", item), path.join(ext, item), { recursive: true });
}

const mac = `#!/bin/bash
# Cài panel Claude cho After Effects (macOS). Bấm đúp file này; nếu macOS chặn: chuột phải → Open.
set -e
cd "$(dirname "$0")"
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions"
mkdir -p "$DEST"
rm -rf "$DEST/com.hdhai.ae.claude"
cp -R "com.hdhai.ae.claude" "$DEST/"
xattr -dr com.apple.quarantine "$DEST/com.hdhai.ae.claude" 2>/dev/null || true
for v in 11 12 13; do defaults write com.adobe.CSXS.$v PlayerDebugMode 1; done
echo ""
echo "Đã cài panel Claude v${v} vào: $DEST/com.hdhai.ae.claude"
echo "Thoát hẳn After Effects (Cmd+Q), mở lại, rồi vào Window → Extensions → Claude."
echo ""
read -n 1 -s -r -p "Nhấn phím bất kỳ để đóng…"
`;
const win = `@echo off
chcp 65001 >nul
rem Cài panel Claude cho After Effects (Windows). Bấm đúp file này.
set "DEST=%APPDATA%\\Adobe\\CEP\\extensions"
if not exist "%DEST%" mkdir "%DEST%"
if exist "%DEST%\\com.hdhai.ae.claude" rmdir /s /q "%DEST%\\com.hdhai.ae.claude"
xcopy /e /i /q /y "%~dp0com.hdhai.ae.claude" "%DEST%\\com.hdhai.ae.claude" >nul
for %%v in (11 12 13) do reg add "HKCU\\Software\\Adobe\\CSXS.%%v" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul
echo.
echo Da cai panel Claude v${v} vao: %DEST%\\com.hdhai.ae.claude
echo Thoat han After Effects, mo lai, roi vao Window - Extensions - Claude.
echo.
pause
`;
fs.writeFileSync(path.join(stage, "Cai dat tren Mac.command"), mac, { mode: 0o755 });
fs.writeFileSync(path.join(stage, "Cai dat tren Windows.bat"), win.replace(/\n/g, "\r\n"));
fs.writeFileSync(
  path.join(stage, "HUONG DAN.txt"),
  `Panel Claude cho After Effects v${v}

macOS:   bấm đúp "Cai dat tren Mac.command" (nếu bị chặn: chuột phải → Open → Open).
Windows: bấm đúp "Cai dat tren Windows.bat".

Sau đó: thoát hẳn After Effects, mở lại, vào Window → Extensions → Claude.
Trong After Effects bật Settings → Scripting & Expressions → "Allow Scripts to Write Files and Access Network".

Lần sau có bản mới: bấm "Cập nhật" ngay trong panel, không cần tải lại file này.
`.replace(/\n/g, "\r\n")
);

const zipName = `Claude-AE-Panel-v${v}.zip`;
run("zip", ["-qry", path.join(out, zipName), "."], stage); // -y giữ symlink, quyền chạy của .command được giữ
fs.rmSync(stage, { recursive: true, force: true });

console.log(`\nĐã build dist/release/:\n  After-Effects-MCP-v${v}.mcpb\n  ${zipName}`);
