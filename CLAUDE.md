# After Effects MCP

MCP server (stdio, Node ESM) cho phép Claude điều khiển Adobe After Effects trên **macOS**. Đóng gói thành Claude Desktop extension (`.mcpb`).

## Kiến trúc
- `server/index.js` — MCP server (`@modelcontextprotocol/sdk` + `zod@3`). Mỗi tool sinh một đoạn ExtendScript, nối sau `server/runtime.jsx`, ghi ra file `.jsx` tạm, rồi chạy:
  `osascript -e 'tell application "Adobe After Effects 20xx" to DoScriptFile "<path>"'`
- Script trong AE bọc code trong `app.beginUndoGroup` và ghi kết quả `{ok, result | error, line}` ra file JSON tạm; server đọc file đó.
- `server/runtime.jsx` — helper ExtendScript dùng chung: `__aeJson` (AE không có JSON), `findComp`, `findLayer`, `findProp` (có bí danh matchName cho group cấp layer, cho phép bỏ `Transform`), `rgb`, `toAeValue`, `propValue`, `dumpProp`, `layerInfo`. Lỗi "không tìm thấy" luôn kèm danh sách tên hợp lệ để Claude tự sửa.
- osascript được bọc `with timeout` (AppleScript mặc định chỉ chờ 120s); `runJsx(body, { timeoutMs })` cho lệnh dài.
- Tên app AE: tự dò trong `/Applications`, hoặc env `AE_APP_NAME` (map từ `user_config.ae_app_name` trong `manifest.json`).

## Quy tắc khi sửa
- Code chạy trong AE là **ExtendScript = ES3**: không `let/const`, arrow function, template literal, `JSON`, `Array.prototype.map/forEach/indexOf`… Template literal chỉ được dùng ở phía Node để ghép chuỗi.
- Luôn nhúng giá trị từ người dùng vào JSX bằng `L(v)` (= `JSON.stringify`), không nối chuỗi thô.
- Ưu tiên matchName (`"ADBE Transform Group"`, `"ADBE Position"`…) để chạy được trên AE khác ngôn ngữ.
- Sau khi `addProperty` trên shape layer, lấy lại reference từ layer (reference cũ có thể bị vô hiệu).
- Thêm tool mới: cập nhật cả mảng `tools` trong `manifest.json`, và thêm một lệnh gọi mẫu vào `test/dry-run.mjs` (test sẽ fail nếu thiếu).
- Không ghi ký tự U+2028/U+2029 thật vào file JSX — dùng escape `\u2028`.
- Tăng `version` trong cả `manifest.json` và `package.json` khi phát hành.

## Lệnh
- `npm install`
- `npm test` — dry run (`AE_DRY_RUN=1`): gọi mọi tool, parse JSX sinh ra bằng acorn `ecmaVersion: 3` (bắt let/const/arrow…), kiểm tra manifest khớp danh sách tool và version khớp package.json. Không cần AE.
- `npm run validate` — kiểm tra `manifest.json`.
- `npm run pack` — build `dist/After-Effects-MCP.mcpb` (bấm đúp để cài lại vào Claude Desktop).
- Chạy thật: mở AE, bật *Settings → Scripting & Expressions → Allow Scripts to Write Files and Access Network*, cho phép quyền Automation khi macOS hỏi.

## Trạng thái
- v1.0.0: 12 tool (project info, comp, text, shape, solid/null/adjustment/camera/light, keyframes + easing, expression, effect, modify layer, preview frame, render, run_jsx).
- v1.1.0: thêm `ae_set_property`, `ae_get_layer_properties`, `ae_layer_action`, `ae_import_file`, `ae_save_project`; render chỉ render comp được chọn + timeout dài; easing `hold`; màu `#RGB`; text `\n` → `\r`; lỗi có gợi ý tên hợp lệ; test kiểm tra ES3.
- Chưa được kiểm thử trên After Effects thật — khi có lỗi thực tế, sửa và ghi chú ở đây.
