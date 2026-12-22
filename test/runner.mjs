// Gửi script sang AE: tìm AfterFX.exe trên Windows, chạy -r rồi đợi file kết quả; macOS qua osascript. Không cần AE (exec/fs giả).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findAfterFxWin, findAeAppMac, runScriptFile } from "../server/runner.js";

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };
const W = path.win32;
const PF = "C:\\Program Files";
function fakeFs(dirs, files) {
  return {
    existsSync: (p) => files.has(p) || dirs[p] !== undefined || fs.existsSync(p),
    readdirSync: (p) => { if (dirs[p]) return dirs[p]; return fs.readdirSync(p); },
    statSync: (p) => fs.statSync(p),
  };
}
const exe = (v) => W.join(PF, "Adobe", `Adobe After Effects ${v}`, "Support Files", "AfterFX.exe");
const winFs = fakeFs({ [W.join(PF, "Adobe")]: ["Adobe After Effects 2024", "Adobe After Effects 2025", "Adobe Photoshop 2025", "Adobe After Effects (Beta)"] }, new Set([exe("2024"), exe("2025")]));

await test("Windows: tự tìm AfterFX.exe bản mới nhất; theo tên thư mục hoặc đường dẫn đầy đủ; báo lỗi rõ khi không có", () => {
  assert.equal(findAfterFxWin({ ProgramFiles: PF }, winFs), exe("2025"));
  assert.equal(findAfterFxWin({ ProgramFiles: PF, AE_APP_NAME: "Adobe After Effects 2024" }, winFs), exe("2024"));
  assert.equal(findAfterFxWin({ ProgramFiles: PF, AE_APP_NAME: `"${exe("2024")}"` }, winFs), exe("2024"));
  assert.throws(() => findAfterFxWin({ ProgramFiles: PF, AE_APP_NAME: "Adobe After Effects 2019" }, winFs), /Không tìm thấy AfterFX\.exe theo cài đặt/);
  assert.throws(() => findAfterFxWin({ ProgramFiles: "D:\\X" }, fakeFs({}, new Set())), /Program Files\\Adobe/);
});

const work = fs.mkdtempSync(path.join(os.tmpdir(), "runner-"));
const paths = (n) => ({ jsxPath: path.join(work, `${n}.jsx`), outPath: path.join(work, `${n}.json`) });

await test("Windows: AfterFX.exe -r <file>, đợi AE ghi xong file kết quả", async () => {
  const { jsxPath, outPath } = paths("a");
  const calls = [];
  const exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "tasklist") return { stdout: "AfterFX.exe   1234 Console   1   900,000 K" };
    // AE chạy script sau một lúc rồi ghi kết quả
    setTimeout(() => fs.writeFileSync(outPath, '{"ok":true,"result":1}'), 120);
    return { stdout: "" };
  };
  await runScriptFile({ jsxPath, outPath, timeoutMs: 3000, platform: "win32", env: { ProgramFiles: PF }, exec, fsi: winFs, pollMs: 20 });
  assert.deepEqual(calls[1], [exe("2025"), "-r", jsxPath]);
  assert.equal(fs.readFileSync(outPath, "utf8"), '{"ok":true,"result":1}');
});

await test("Windows: AE chưa mở → báo mở AE (không tự khởi động AE); AE không trả lời → báo hộp thoại / quyền ghi file", async () => {
  const { jsxPath, outPath } = paths("b");
  const notRunning = async (cmd) => ({ stdout: cmd === "tasklist" ? "INFO: No tasks are running which match the specified criteria." : "" });
  await assert.rejects(runScriptFile({ jsxPath, outPath, timeoutMs: 500, platform: "win32", env: { ProgramFiles: PF }, exec: notRunning, fsi: winFs }), /After Effects chưa mở/);
  const silent = async (cmd) => ({ stdout: cmd === "tasklist" ? "AfterFX.exe 1" : "" });
  await assert.rejects(runScriptFile({ jsxPath, outPath, timeoutMs: 200, platform: "win32", env: { ProgramFiles: PF }, exec: silent, fsi: winFs, pollMs: 20 }), /không trả kết quả sau .*Allow Scripts to Write Files/);
});

await test("macOS: osascript DoScriptFile có with timeout; tên app tự tìm trong /Applications", async () => {
  const macFs = fakeFs({ "/Applications": ["Adobe After Effects 2025", "Adobe After Effects 2026", "Safari.app"], "/Applications/Adobe After Effects 2026": ["Adobe After Effects 2026.app"], "/Applications/Adobe After Effects 2025": ["Adobe After Effects 2025.app"] }, new Set());
  assert.equal(findAeAppMac({}, macFs), "Adobe After Effects 2026");
  const { jsxPath, outPath } = paths("c");
  let osa = "";
  const exec = async (cmd, args) => { osa = args[1]; fs.writeFileSync(outPath, "{}"); return { stdout: "" }; };
  await runScriptFile({ jsxPath, outPath, timeoutMs: 600000, platform: "darwin", env: {}, exec, fsi: macFs });
  assert.match(osa, /^with timeout of 605 seconds\ntell application "Adobe After Effects 2026" to DoScriptFile ".*c\.jsx"\nend timeout$/);
});

fs.rmSync(work, { recursive: true, force: true });
console.log(`\n${passed} test gửi script sang AE (macOS/Windows) ok`);
