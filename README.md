# After Effects MCP

Cho Claude điều khiển Adobe After Effects trên macOS: tạo comp, layer, keyframe, expression, effect, xem trước frame và render.

## Cài
1. `npm install && npm run pack`
2. Bấm đúp `dist/After-Effects-MCP.mcpb` → Install trong Claude Desktop.
3. Trong AE: *Settings → Scripting & Expressions →* bật **Allow Scripts to Write Files and Access Network**.
4. Lần đầu dùng, cho phép Claude điều khiển After Effects khi macOS hỏi (System Settings → Privacy & Security → Automation).

## Dùng với Claude Code (không cần .mcpb)
```
claude mcp add after-effects -- node "$(pwd)/server/index.js"
```

## Tool
| Tool | Việc |
|---|---|
| `ae_get_project_info` | Xem project, comp, layer, footage, comp/layer đang chọn |
| `ae_create_comp` | Tạo composition |
| `ae_add_text_layer` | Thêm text (font, màu, stroke, tracking, leading) |
| `ae_add_shape_layer` | Thêm hình chữ nhật / ellipse |
| `ae_add_layer` | Solid, null, adjustment, camera, light |
| `ae_set_keyframes` | Keyframe với easing linear / easy / easeIn / easeOut / hold |
| `ae_set_property` | Đặt giá trị tĩnh (scale, opacity, màu, source text…) |
| `ae_get_layer_properties` | Đọc cây property, giá trị, keyframe, expression |
| `ae_set_expression` | Gán expression, trả lỗi expression nếu có |
| `ae_add_effect` | Thêm effect và chỉnh tham số |
| `ae_modify_layer` | Tên, thời gian, parent, 3D, blend mode, text, solo/lock/motion blur |
| `ae_layer_action` | Xoá, nhân bản, sắp xếp, precompose |
| `ae_import_file` | Import ảnh/video/audio/PSD, thêm vào comp |
| `ae_preview_frame` | Render một frame để Claude tự xem |
| `ae_render` | Render comp ra file (không đụng các item khác trong queue) |
| `ae_save_project` | Lưu / Save As project |
| `ae_run_jsx` | Chạy ExtendScript tuỳ ý |

`propertyPath` nhận tên hiển thị hoặc matchName; có thể bỏ `Transform` (vd `["Opacity"]`), và các group cấp layer (`Transform`, `Effects`, `Masks`, `Text`, `Contents`) chạy được cả trên AE không phải tiếng Anh.

## Biến môi trường
- `AE_APP_NAME` — tên app AE (vd `Adobe After Effects 2026`); bỏ trống để tự tìm.
- `AE_TIMEOUT_MS` — thời gian chờ mặc định cho mỗi lệnh (120000). `ae_render` có `timeoutMinutes` riêng.

## Phát triển
- `npm test` — dry run: gọi mọi tool, parse JSX sinh ra theo chuẩn **ES3** (acorn), và kiểm tra `manifest.json` khớp danh sách tool.
- `npm run validate`, `npm run pack`.
