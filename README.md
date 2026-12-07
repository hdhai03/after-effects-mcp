# After Effects MCP

Cho Claude điều khiển Adobe After Effects: tạo comp, layer, keyframe, expression, effect, xem trước frame và render.
Có hai cách dùng:
- **MCP server** cho Claude Desktop / Claude Code (macOS).
- **Panel chat trong After Effects** (macOS và Windows): chat với Claude ngay trong AE, gõ `@` hoặc chọn layer/effect trong timeline để nhắc tới chúng.

## Cài nhanh (không cần build)
Tải hai file ở trang [**Releases**](https://github.com/hdhai03/after-effects-mcp/releases/latest):
- `After-Effects-MCP-v….mcpb` — bấm đúp để cài vào Claude Desktop.
- `Claude-AE-Panel-v….zip` — giải nén, bấm đúp **Cai dat tren Mac.command** (nếu macOS chặn: chuột phải → Open) hoặc **Cai dat tren Windows.bat**. Thoát hẳn After Effects, mở lại → **Window → Extensions → Claude**.

Bản mới: bấm **Cập nhật panel** ngay trong panel (panel tự kiểm tra khi mở và mỗi 6 giờ). File `.mcpb` mới tải ở trang Releases.

## Panel chat trong After Effects
<img src="docs/panel-mention.png" width="280" alt="Gõ @ để chọn layer/effect"> <img src="docs/panel-chat.png" width="280" alt="Claude gọi tool và trả lời">

Cần After Effects 2022 trở lên.

1. Cài từ Releases (xem trên), hoặc từ mã nguồn: `npm install && npm run install-panel` — build panel, chép vào thư mục extension CEP của Adobe và bật `PlayerDebugMode` (cho phép extension chưa ký).
2. Khởi động lại AE → **Window → Extensions → Claude**.
3. Bấm ⚙ chọn cách kết nối:
   - **Claude Code (gói Pro/Max)**: cần [Claude Code](https://claude.com/claude-code) đã cài và đăng nhập (chạy `claude` một lần trong Terminal). Panel tự tìm lệnh `claude`; nếu không thấy, nhập đường dẫn trong Cài đặt. Không tốn thêm tiền API.
   - **API key**: nhập key từ [Claude Console](https://platform.claude.com); tính tiền theo token, tách khỏi gói claude.ai. Key được lưu trong panel trên máy bạn. Mặc định dùng `claude-opus-5-5`, có chọn mức effort; đã bật dự phòng phía server (`fallbacks: "default"`) để khi bộ lọc an toàn từ chối, API tự chạy lại trên model khác.

**Nhắc tới layer/effect:**
- Gõ `@` → danh sách layer và effect của comp đang mở → ↑↓ + Enter để chèn.
- Hoặc chọn layer / effect / property trong timeline: chúng hiện ở thanh **Đang chọn** phía trên ô chat, bấm để chèn.
- Mỗi tin nhắn gửi kèm comp đang mở, playhead, selection hiện tại và vị trí chính xác (comp, index layer, `propertyPath`) của từng mention, nên Claude không phải đoán theo tên.
- Bấm vào mention trong khung chat để chọn lại layer đó trong AE.

Mọi thay đổi Claude làm đều là một bước Undo (Cmd/Ctrl+Z).

**Cách hoạt động:** panel chạy lệnh trong AE bằng `evalScript` của CEP, không qua osascript. Với Claude Code, panel mở một MCP endpoint HTTP trên `127.0.0.1`, có token bảo vệ, rồi chạy `claude -p` trỏ vào đó; Claude Code chỉ được dùng các tool AE (`--tools ""`), không có Bash hay Edit. Cả hai cách dùng chung bộ tool với MCP server.

## MCP server cho Claude Desktop (macOS)
1. `npm install && npm run pack`
2. Bấm đúp `dist/After-Effects-MCP.mcpb` → Install trong Claude Desktop.
3. Trong AE: *Settings → Scripting & Expressions →* bật **Allow Scripts to Write Files and Access Network**.
4. Lần đầu dùng, cho phép Claude điều khiển After Effects khi macOS hỏi (System Settings → Privacy & Security → Automation).

## Dùng với Claude Code (không cần .mcpb)
```
claude mcp add after-effects -- node "$(pwd)/server/index.js"
```

## Tool (33)
| Nhóm | Tool |
|---|---|
| **Đọc** | `ae_get_project_info` · `ae_describe_comp` (toàn cảnh comp: layer, effect, animation, marker) · `ae_get_selection` (đang chọn gì trong timeline) · `ae_get_layer_properties` · `ae_get_keyframes` |
| **Tạo** | `ae_create_comp` · `ae_add_text_layer` · `ae_add_shape_layer` · `ae_add_layer` (solid/null/adjustment/camera/light) · `ae_import_file` · `ae_add_mask` · `ae_add_markers` |
| **Animate** | `ae_camera_move` (dolly, truck, crane, orbit, shake; tự tạo camera) · `ae_animate` (motion dựng sẵn: fade, slide, rise, pop, scale, rotate, blur, wipe, typewriter — vào/ra, có stagger, easing đã tinh chỉnh) · `ae_set_keyframes` · `ae_edit_keyframes` (xoá, dời, co giãn, đổi easing, đổi giá trị) · `ae_copy_animation` · `ae_set_expression` · `ae_audio_react` · `ae_apply_preset` (.ffx) |
| **Sửa** | `ae_set_property` · `ae_modify_layer` (kể cả track matte) · `ae_layer_action` (xoá, nhân bản, sắp xếp, nối tiếp, precompose) · `ae_add_effect` · `ae_find_fonts` |
| **Kiểm tra & xuất** | `ae_preview_frame` (một frame hoặc dải frame để xem chuyển động) · `ae_find_expression_errors` · `ae_undo` · `ae_render` · `ae_save_project` |
| **Gộp & thử** | `ae_batch` (nhiều lệnh, một bước Undo) · `ae_try_change` (chụp frame trước/sau rồi tự hoàn tác, để so sánh phương án) |
| **Tuỳ ý** | `ae_run_jsx` (tắt được) |

MCP server gửi kèm hướng dẫn motion design (thời lượng, easing, stagger) cho Claude; panel dùng cùng hướng dẫn đó.

`propertyPath` nhận tên hiển thị hoặc matchName; có thể bỏ `Transform` (vd `["Opacity"]`), và các group cấp layer (`Transform`, `Effects`, `Masks`, `Text`, `Contents`) chạy được cả trên AE không phải tiếng Anh.

## Chế độ chỉ đọc, tắt script tuỳ ý
- **Claude Desktop:** trong cài đặt extension có *Chế độ chỉ đọc* và *Cho phép chạy ExtendScript tuỳ ý*.
- **Panel:** ⚙ → *Chỉ đọc* / *Cho phép chạy ExtendScript tuỳ ý*; đổi là có hiệu lực ngay ở tin nhắn sau.
- Chỉ đọc chỉ để lại 8 tool xem: `ae_get_project_info`, `ae_describe_comp`, `ae_get_selection`, `ae_get_layer_properties`, `ae_get_keyframes`, `ae_find_expression_errors`, `ae_find_fonts`, `ae_preview_frame`. Các tool đều có annotation `readOnlyHint` của MCP.

## Biến môi trường
- `AE_APP_NAME` — tên app AE (vd `Adobe After Effects 2026`); bỏ trống để tự tìm.
- `AE_MCP_READONLY=true` — chế độ chỉ đọc. `AE_MCP_ALLOW_RUN_JSX=false` — bỏ `ae_run_jsx`.
- `AE_TIMEOUT_MS` — thời gian chờ mặc định cho mỗi lệnh (120000). `ae_render` có `timeoutMinutes` riêng.

## Phát triển
- `npm test` — dry run mọi tool (parse JSX theo chuẩn **ES3**), kiểm tra `manifest.json`; chạy JSX thật của các tool animation trên mô hình AE giả lập (`test/ae-sim.mjs`); test logic panel (mention, MCP endpoint HTTP với client MCP SDK thật, tham số Claude Code).
- `npm run test:ui` — build panel rồi chạy trong Chromium với CEP giả và Claude API giả lập: gõ `@`, gửi tin, vòng gọi tool.
- `npm run test:pack` — build `.mcpb`, giải nén và khởi động server bên trong.
- `npm run release:build` — build file đính kèm Release vào `dist/release/`; `npm run test:release` kiểm tra script cài và cơ chế tự cập nhật của panel.
- `npm run build:panel`, `npm run install-panel`, `npm run validate`, `npm run pack`.
