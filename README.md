# After Effects MCP

Cho Claude điều khiển Adobe After Effects: tạo comp, layer, keyframe, expression, effect, xem trước frame và render.
Có hai cách dùng:
- **MCP server** cho Claude Desktop / Claude Code (macOS và Windows).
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

## MCP server cho Claude Desktop (macOS và Windows)
1. Tải `After-Effects-MCP-v….mcpb` ở trang Releases (hoặc tự build: `npm install && npm run pack`).
2. Bấm đúp file `.mcpb` → Install trong Claude Desktop.
3. Trong AE bật **Allow Scripts to Write Files and Access Network**: macOS *After Effects → Settings → Scripting & Expressions*, Windows *Edit → Preferences → Scripting & Expressions*.
4. macOS: lần đầu dùng, cho phép Claude điều khiển After Effects khi macOS hỏi (System Settings → Privacy & Security → Automation).
5. Windows: mở After Effects trước khi chat (Claude gửi lệnh vào AE đang chạy bằng `AfterFX.exe -r`, không tự mở AE). Không tìm thấy AE thì điền đường dẫn `AfterFX.exe` trong phần cài đặt của extension, vd `C:\Program Files\Adobe\Adobe After Effects 2026\Support Files\AfterFX.exe`.

## Dùng với Claude Code (không cần .mcpb)
```
claude mcp add after-effects -- node "$(pwd)/server/index.js"
```

## Tool (65)
| Nhóm | Tool |
|---|---|
| **Đọc** | `ae_get_project_info` · `ae_describe_comp` · `ae_get_selection` · `ae_get_layer_properties` · `ae_get_keyframes` |
| **Tạo** | `ae_figma_import` (dựng design từ link Figma) · `ae_create_comp` · `ae_add_text_layer` · `ae_add_shape_layer` · `ae_add_path` (path tự do, vẽ nét) · `ae_add_layer` · `ae_import_file` · `ae_add_mask` · `ae_add_markers` |
| **Animate** | `ae_animate` (motion dựng sẵn) · `ae_text_animate` (chữ theo ký tự/từ/dòng) · `ae_camera_move` · `ae_set_keyframes` · `ae_edit_keyframes` · `ae_copy_animation` · `ae_set_expression` · `ae_audio_react` · `ae_apply_preset` |
| **Easing** | tham số `curve` trên các tool keyframe: `easeOutExpo`, `easeInOutCubic`, `easeOutBack`… hoặc `cubic-bezier` [x1,y1,x2,y2] |
| **Sửa** | `ae_set_property` · `ae_modify_layer` · `ae_layer_action` · `ae_add_effect` · `ae_shape_modifiers` (Trim Paths, Repeater, bo góc) · `ae_gradient` · `ae_find_fonts` |
| **Học & dùng lại** | `ae_reference_motion` + `ae_apply_reference_motion` + `ae_compare_motion` (đo chính xác từng phần tử / camera của video ref → keyframe sạch → so bằng số, tự chỉnh) · `ae_learn_animation` · `ae_reference_scan` + `ae_reference_frames` + `ae_save_reference_study` + `ae_list_media` (học video ref) · `ae_style_profile` · `ae_snapshot_animation` + `ae_learn_from_edits` (học từ cách bạn sửa) · + `ae_compare_reference` (học từ video ref) · `ae_library_save` / `ae_library_list` / `ae_library_apply` (thư viện công thức) · `ae_motion_notes` (ghi chú style của bạn) |
| **SaaS & explainer** | `ae_motion_pattern` (số đếm, biểu đồ cột, zoom vào UI, con trỏ click, callout, toast, gõ chữ, checklist, khung trình duyệt, chuyển cảnh wipe / vòng tròn) · `ae_knowledge` (kiến thức design, SaaS, explainer, quy trình + kiến thức bạn dạy) |
| **Keyframe sạch** | `ae_keyframe_roles` (lớp chuyển động theo màu nhãn key: Vào xanh lá, Ra đỏ, Chính vàng, Camera xanh dương…; dời / giãn / chọn cả lớp) · `ae_clean_keyframes` (đúng frame, bỏ key thừa, rút gọn key bake) |
| **Hàng loạt** | `ae_reframe_comp` (9:16, 1:1, 4:5…) · `ae_data_versions` (nhiều phiên bản từ CSV) · `ae_batch` · `ae_try_change` |
| **Kiểm tra & xuất** | `ae_self_test` · `ae_preview_frame` · `ae_find_expression_errors` · `ae_undo` · `ae_render` (MP4/MOV/PNG/GIF, chạy nền) · `ae_render_status` · `ae_save_project` |
| **Tuỳ ý** | `ae_run_jsx` (tắt được) |

## Chọn model và effort trong panel
Hai ô dưới khung chat đổi model và mức suy nghĩ (effort), áp dụng từ tin nhắn sau. Mỗi kết nối nhớ lựa chọn riêng. Cuối mỗi câu trả lời có ghi model đã dùng. Model ngoài danh sách: nhập tên trong ⚙.

## Góp ý và gợi ý ý tưởng cho cả video
Mở comp tổng rồi nhắn *"xem cả video và gợi ý nên thêm gì"*. Claude xem một lần, lưu nhận xét từng cảnh và các ý đã gợi ý (`ae_review`). Nhắn *"không ưng, cho ý khác"* thì Claude nghĩ tiếp từ nhận xét đã lưu, không xem lại; bạn sửa cảnh nào thì chỉ cảnh đó được xem lại. Vẫn nhớ khi mở chat mới. Muốn xem lại từ đầu: *"xem lại toàn bộ video từ đầu"*.

## Xem ref từ link
Dán link vào chat, ví dụ *"lấy màu và bố cục theo ref này: https://pin.it/…"*. Claude xem được ảnh xem trước mà trang công bố (Pinterest, Vimeo, YouTube…) hoặc link thẳng tới file ảnh/video, và lưu vào `~/Documents/AE Claude/references/links/`. Pin video của Pinterest được tải về để Claude xem cả video và đo chuyển động. YouTube, Vimeo chỉ thấy ảnh bìa: lưu video về máy rồi kéo vào panel. Trang chặn (Behance, Dribbble, link cần đăng nhập): chụp màn hình rồi dán vào chat.

## Tiết kiệm token
Mỗi lượt chat chỉ gửi kèm ~24 tool hay dùng (mô tả tiếng Anh ngắn); các tool khác Claude gọi qua `ae_call` khi cần. Phần gửi kèm mỗi lượt giảm từ ~80.000 xuống ~25.000 ký tự. Muốn gửi đủ mọi tool: ⚙ → **Gửi đủ mọi tool** (panel) hoặc tuỳ chọn *Gửi đủ mọi tool cho Claude* (Claude Desktop). Ghi chú dài dần thì bấm ⚙ → **🗜 Tổng hợp ghi chú**: Claude gộp ý trùng, viết gọn, cho bạn duyệt rồi mới lưu (bản cũ được sao lưu trong `~/Documents/AE Claude/backups/`).

## Keyframe sạch & lớp chuyển động
Claude dựng chuyển động bằng keyframe (không phải expression) để bạn sửa trên timeline: ít key nhất, đúng frame, có easing, overshoot là một key riêng. Mỗi key được tô màu theo lớp chuyển động: **Vào** (xanh lá), **Ra** (đỏ), **Chính** (vàng), **Camera** (xanh dương), **Phụ** (tím nhạt), **Lặp** (xanh ngọc), **Chuyển cảnh** (cam). Nói "cho phần vào chậm lại 20%" hay "dời phần ra sớm 0.3s" là Claude chỉnh cả lớp. Trong panel, chọn layer rồi bấm **🎨 Tô màu lớp** hoặc **🧹 Dọn keyframe** (chạy ngay, không tốn lượt chat).

## Video SaaS & explainer
Claude có sẵn bộ kiến thức nghề (vùng an toàn, cỡ chữ, nhịp, cấu trúc kịch bản SaaS/explainer, thông số micro-interaction, các style Stripe/Linear/Apple/Notion…) và đọc nó trước khi lên kế hoạch. Với cả video, Claude đề xuất storyboard trước rồi dựng từng cảnh. Ví dụ: *"làm video SaaS 30s giới thiệu tính năng dashboard từ ảnh chụp màn hình này, style Linear"*.

## Dựng design từ Figma
1. Tạo token: Figma → **Settings → Security → Personal access tokens → Generate**, chọn quyền **File content: Read-only**.
2. Dán token vào ⚙ của panel (ô **Figma token**), hoặc phần cài đặt extension trong Claude Desktop.
3. Trong Figma, chuột phải frame → **Copy link to selection**, dán vào chat: *"dựng frame này rồi animate tiêu đề bay vào"*.

Claude tạo comp cùng kích thước: chữ thành text layer sửa được (font, cỡ, màu, căn lề, giãn chữ), hình chữ nhật/tròn màu phẳng thành shape layer, còn vector, ảnh, gradient, phần xoay, mask được render PNG từ Figma (lưu ở `~/Documents/AE Claude/figma/`). Tên layer giữ như Figma. Bóng đổ và chữ trộn nhiều kiểu trong một đoạn chưa dựng lại được (Claude sẽ báo). Font phải có trên máy.

## Dữ liệu của bạn: `~/Documents/AE Claude/`
- `motion-notes.md` — ghi chú motion: style, quy tắc, sở thích. Claude đọc trước khi làm; nói "nhớ là…" để Claude tự ghi thêm. Mở nhanh: ⚙ → **Ghi chú motion của tôi**.
- `library/` — công thức animation đã lưu (keyframe + easing thật, ghi chú phân tích). Dùng lại ở mọi project và cuộc trò chuyện.
- `references/` — bài phân tích các video ref Claude đã học: chuyển động (thời lượng, easing, lệch nhịp), camera, và design (style, bố cục, chữ, màu, nền, cách thể hiện UI, nhịp cảnh).
- `knowledge/` — kiến thức design bạn dạy thêm (quy chuẩn brand, khách hàng, nguyên tắc riêng), mỗi chủ đề một file `.md`, ưu tiên hơn kiến thức có sẵn. Nói "nhớ nguyên tắc này cho video SaaS…" để Claude tự ghi. Mở nhanh: ⚙ → **Kiến thức design**.
- `chats/` — lịch sử chat của panel theo từng project.

**Dạy Claude cách bạn animate:** tự animate trong AE, chọn các layer đó rồi bấm **✦ Học animation này** trên thanh "Đang chọn" (hoặc nhắn "học cách mình animate cái này"). Claude đo keyframe thật (thời lượng, easing dạng cubic-bezier, độ lệch giữa các layer), lưu thành công thức và ghi tóm tắt vào ghi chú motion — dùng lại được ở mọi project.

**Học cả thư mục video ref:** nhắn trong panel "học các video trong <đường dẫn thư mục>". Với mỗi video Claude:
1. quét bằng số liệu (`ae_reference_scan`): điểm cắt cảnh, từng đoạn chuyển động với thời lượng và nhóm easing đo được;
2. xem contact sheet (một ảnh lưới nhiều frame) quanh từng chuyển động;
3. lưu bài học có cấu trúc vào `references/`.

Sau mỗi video, **hồ sơ style** trong ghi chú motion được tính lại từ tất cả video (trung vị thời lượng, tỉ lệ easing, thấy ở bao nhiêu video), nên ghi chú luôn gọn. Học tiếp chỉ học video mới. Học xong một đợt, Claude đưa hồ sơ để bạn xác nhận/sửa, và đề nghị dựng lại vài chuyển động tiêu biểu thành công thức.

**Học từ cách bạn sửa:** panel tự ghi lại animation Claude làm; nếu sau đó bạn chỉnh (kéo dài, đổi easing, giảm quãng di chuyển…), lần nhắn tiếp theo Claude tự nhận ra và ghi vào mục "Bạn hay chỉnh".

Ghi chú motion gồm các mục: **Quy tắc của tôi** (bạn viết, ưu tiên cao nhất — Claude không tự sửa), **Hồ sơ style** (tự động), **Bạn hay chỉnh**, **Đã học từ animation của tôi**.

Học từ video ref: kéo video vào ô chat (hoặc gõ đường dẫn) → "phân tích và làm lại cái này" → Claude tách frame, dựng lại, so sánh với ref, rồi đề nghị lưu thành công thức.

**Gặp lỗi trên máy bạn:** nhắn "chạy self test" và gửi kết quả cho người phát triển.

## Chế độ chỉ đọc, tắt script tuỳ ý
- **Claude Desktop:** trong cài đặt extension có *Chế độ chỉ đọc* và *Cho phép chạy ExtendScript tuỳ ý*.
- **Panel:** ⚙ → *Chỉ đọc* / *Cho phép chạy ExtendScript tuỳ ý*; đổi là có hiệu lực ngay ở tin nhắn sau.
- Chỉ đọc chỉ để lại 8 tool xem: `ae_get_project_info`, `ae_describe_comp`, `ae_get_selection`, `ae_get_layer_properties`, `ae_get_keyframes`, `ae_find_expression_errors`, `ae_find_fonts`, `ae_preview_frame`. Các tool đều có annotation `readOnlyHint` của MCP.

## Biến môi trường
- `AE_APP_NAME` — tên app AE (vd `Adobe After Effects 2026`); bỏ trống để tự tìm.
- `AE_MCP_READONLY=true` — chế độ chỉ đọc. `AE_MCP_ALLOW_RUN_JSX=false` — bỏ `ae_run_jsx`.
- `AE_TIMEOUT_MS` — thời gian chờ mặc định cho mỗi lệnh (120000). `ae_render` có `timeoutMinutes` riêng.

## Phát triển
- `npm test` — dry run mọi tool (parse JSX theo chuẩn **ES3**), kiểm tra `manifest.json`; chạy JSX thật của các tool trên mô hình AE giả lập (`test/ae-sim.mjs`, `test/motion.mjs`, `test/pro.mjs`); test logic panel (mention, MCP endpoint HTTP với client MCP SDK thật, tham số Claude Code).
- `npm run test:ui` — build panel rồi chạy trong Chromium với CEP giả và Claude API giả lập: gõ `@`, gửi tin, vòng gọi tool.
- `npm run test:pack` — build `.mcpb`, giải nén và khởi động server bên trong.
- `npm run release:build` — build file đính kèm Release vào `dist/release/`; `npm run test:release` kiểm tra script cài và cơ chế tự cập nhật của panel.
- `npm run build:panel`, `npm run install-panel`, `npm run validate`, `npm run pack`.
