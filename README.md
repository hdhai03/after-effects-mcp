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
`ae_get_project_info`, `ae_create_comp`, `ae_add_text_layer`, `ae_add_shape_layer`, `ae_add_layer`, `ae_set_keyframes`, `ae_set_expression`, `ae_add_effect`, `ae_modify_layer`, `ae_preview_frame`, `ae_render`, `ae_run_jsx`.
