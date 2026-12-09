# After Effects MCP

MCP server (stdio, Node ESM) cho phép Claude điều khiển Adobe After Effects trên **macOS**, đóng gói thành Claude Desktop extension (`.mcpb`); và panel CEP chat với Claude ngay trong AE (macOS + Windows).

## Kiến trúc
- `server/tools.js` — **danh sách tool dùng chung** (`createTools(ctx)`): mỗi tool có zod shape + handler sinh ExtendScript và gọi `ctx.runJsx`. MCP server và panel đều dùng file này.
- `server/tools-motion.js` — nhóm tool đọc/sửa animation (`addMotionTools`), `SELECTION_JSX` (dùng chung với panel) và `MOTION_GUIDE` (hướng dẫn motion gửi kèm trong MCP `instructions` và system prompt của panel).
- `ae_batch` / `ae_try_change` (cuối `createTools`): `compileSteps` tạo bộ tool thứ hai với `runJsx` ghi lại body thay vì chạy, rồi ghép body từng bước (mỗi bước trong một function + try/catch) thành một script = một bước Undo. Tool có xử lý phía Node hoặc tự quản lý undo nằm trong `NOT_BATCHABLE`. `ae_try_change` chỉ Undo khi chắc đã có thay đổi (lỗi ở bước 1 / toàn bước chỉ đọc → không Undo, vì undo group rỗng sẽ làm Undo hoàn tác nhầm thao tác của người dùng).
- `READ_ONLY_TOOLS`, `filterTools`, `toolOptionsFromEnv` (`AE_MCP_READONLY`, `AE_MCP_ALLOW_RUN_JSX`; manifest map từ `user_config.read_only`, `allow_run_jsx`). Thêm tool chỉ đọc mới → thêm tên vào `READ_ONLY_TOOLS`.
- `server/tools-pro.js` (v1.6, `addProTools`): `ae_self_test`, video ref (`ae_reference_frames`, `ae_compare_reference`), thư viện (`ae_library_*`), `ae_motion_notes`, `ae_text_animate` (Expression Selector + hàm easing cubic-bezier chạy trong expression), `ae_add_path`, `ae_shape_modifiers`, `ae_gradient` (Gradient Ramp; shape/text dùng solid + track matte), `ae_reframe_comp`, `ae_data_versions` (`parseCsv`), render nền (`startAerenderJob`, `ae_render_status`, `convertToGif` cần ffmpeg).
- `server/learn.js` — `analyzeRecipe`: phân tích công thức thành lời (thời lượng, quãng đường, cubic-bezier suy ngược từ KeyframeEase + tên gần nhất, nhận diện Easy Ease F9, độ lệch giữa layer). Dùng bởi `ae_learn_animation` (tools-pro: `saveRecipe` dùng chung với `ae_library_save`).
- Panel Claude Code chạy với `--tools ""` (không Bash/Write/Edit) — cố ý. Claude lưu kiến thức qua tool MCP (`ae_learn_animation`, `ae_motion_notes`, `ae_library_save`), không qua file tools; prompt (`MOTION_GUIDE`) nói rõ Claude CÓ lưu được.
- `server/easing.js` — bảng `EASINGS` (cubic-bezier của easings.net), `resolveCurve`, `bezierExpressionFn`. Runtime `__curveSegment`/`__curveKeys` đổi cubic-bezier sang KeyframeEase: influence = x1·100 / (1−x2)·100, speed = (y1/x1)·(Δv/Δt) / ((1−y2)/(1−x2))·(Δv/Δt); spatial = 1 ease theo quãng đường.
- `server/userdata.js` — `~/Documents/AE Claude/` (`AE_MCP_DATA_DIR` để đổi, test luôn đặt biến này): `motion-notes.md`, `library/<slug>/recipe.json`, `references/`, `chats/`. MCP `instructions` và system prompt panel kèm ghi chú motion.
- `server/jsx.js` — `buildScript` (runtime + undo group + bắt lỗi; ghi kết quả ra file hoặc `return` chuỗi JSON cho evalScript; `undoName: null` = không mở undo group), `unwrapResult`, `checkSyntax` (ES3 bằng acorn).
- `server/index.js` — MCP server (`@modelcontextprotocol/sdk` + `zod@3`). Ghi script ra file `.jsx` tạm rồi chạy:
  `osascript -e 'tell application "Adobe After Effects 20xx" to DoScriptFile "<path>"'`
- Script trong AE bọc code trong `app.beginUndoGroup` và ghi kết quả `{ok, result | error, line}` ra file JSON tạm; server đọc file đó.
- `server/runtime.jsx` — helper ExtendScript dùng chung: `__aeJson` (AE không có JSON), `findComp`, `findLayer`, `findProp` (có bí danh matchName cho group cấp layer, cho phép bỏ `Transform`), `rgb`, `toAeValue`, `propValue`, `dumpProp`, `layerInfo`, `propPathOf`, `__walkProps`, `__easeKey`/`__applyEase`, `__keyData`/`__restoreKey` (AE không có API dời key: đọc, xoá, tạo lại). Lỗi "không tìm thấy" luôn kèm danh sách tên hợp lệ để Claude tự sửa.
- osascript được bọc `with timeout` (AppleScript mặc định chỉ chờ 120s); `runJsx(body, { timeoutMs })` cho lệnh dài.
- Tên app AE: tự dò trong `/Applications`, hoặc env `AE_APP_NAME` (map từ `user_config.ae_app_name` trong `manifest.json`).
- `panel/` — extension CEP (`CSXS/manifest.xml`, AE 22+, `--enable-nodejs --mixed-context`). `panel/src` được esbuild bundle thành `panel/dist/panel.js` (IIFE, platform browser, module Node để external và lấy bằng `require` của CEP — **không dùng tiền tố `node:`** trong code panel/`server/tools.js`, Node của CEP cũ không hỗ trợ).
  - `ae.js` — `runJsx` qua `window.__adobe_cep__.evalScript` (xếp hàng tuần tự), `getSelection`, `listLayers`.
  - `mentions.js` — `@mention` → khối `<ae_context>` / `<ae_mentions>` (comp, index layer, `propertyPath`) gửi kèm tin nhắn. Không phụ thuộc DOM.
  - `backends/api.js` — `@anthropic-ai/sdk` (browser, `dangerouslyAllowBrowser`), vòng lặp tool tự viết, `eager_input_streaming` + tự validate input bằng zod, `fallbacks: "default"`.
  - `backends/claude-code.js` — mỗi lượt chạy `claude -p --output-format stream-json`, `--resume` để giữ hội thoại; PATH lấy từ login shell (app GUI trên macOS không có PATH của shell).
  - `updater.js` — **không đưa object `URL` vào `http.get`** (xem v1.6.2); tự cập nhật từ GitHub Release (`releases/latest`, asset `Claude-AE-Panel-v*.zip`), dùng `https` của Node (theo redirect, không cần đăng nhập vì repo public), giải nén bằng `unzip`/`tar`, chép đè lên thư mục extension (`getSystemPath("extension")`) rồi `location.reload()`. Không cập nhật thư mục lạ hoặc bản dev.
  - `chat-store.js` — lịch sử chat theo project (`SELECTION_JSX` trả về `project`), lưu HTML khung chat + `getState()` của backend; `attachments.js` — dán/kéo ảnh (thu nhỏ ≤ 1568px) gửi dạng block ảnh; Claude Code nhận qua `--input-format stream-json`. `ae.js` báo `onSlow` khi evalScript > 8s (hộp thoại trong AE).
  - `mcp-http.js` — MCP server HTTP tối giản (JSON-RPC, không SSE) trên 127.0.0.1 + Bearer token cho Claude Code.

## Quy tắc khi sửa
- Code chạy trong AE là **ExtendScript = ES3**: không `let/const`, arrow function, template literal, `JSON`, `Array.prototype.map/forEach/indexOf`… Template literal chỉ được dùng ở phía Node để ghép chuỗi.
- Luôn nhúng giá trị từ người dùng vào JSX bằng `L(v)` (= `JSON.stringify`), không nối chuỗi thô.
- Ưu tiên matchName (`"ADBE Transform Group"`, `"ADBE Position"`…) để chạy được trên AE khác ngôn ngữ.
- Sau khi `addProperty` trên shape layer, lấy lại reference từ layer (reference cũ có thể bị vô hiệu).
- Thêm tool mới: thêm vào `server/tools.js` hoặc `server/tools-motion.js` (tự có ở cả MCP server và panel), cập nhật mảng `tools` trong `manifest.json` (các test lấy số lượng tool từ đây), thêm lệnh gọi mẫu vào `test/dry-run.mjs` (test fail nếu thiếu). Tool có logic đáng kể: thêm test chạy trên `test/ae-sim.mjs` trong `test/motion.mjs` (mở rộng mô phỏng nếu cần API mới).
- Tool chỉ đọc gọi `runJsx(body, { undoName: null })` để không tạo bước Undo rỗng.
- Không ghi ký tự U+2028/U+2029 thật vào file JSX — dùng escape `\u2028`.
- Tăng `version` trong `manifest.json`, `package.json` và `panel/CSXS/manifest.xml` khi phát hành.

## Lệnh
- `npm install`
- `npm test` — dry run (`AE_DRY_RUN=1`): gọi mọi tool, parse JSX sinh ra bằng acorn `ecmaVersion: 3` (bắt let/const/arrow…), kiểm tra manifest khớp danh sách tool và version khớp package.json; `test/motion.mjs`, `test/pro.mjs` chạy JSX thật trên mô hình AE giả lập (`test/ae-sim.mjs`, Node `vm`; giá trị mảng phải tạo bằng `Array` của vm, xem `RealmArray`); test panel. Không cần AE. Mô phỏng chỉ gần đúng: vẫn phải thử trên AE thật.
- `npm run validate` — kiểm tra `manifest.json`.
- `npm run pack` — build `dist/After-Effects-MCP.mcpb` (bấm đúp để cài lại vào Claude Desktop). `npm run test:pack` kiểm tra server trong gói chạy được.
- `.mcpbignore`: thư mục gốc phải có `/` ở đầu (`/dist/`). Viết `dist/` trần sẽ loại luôn `node_modules/@modelcontextprotocol/sdk/dist` → server trong `.mcpb` không chạy (lỗi của v1.0–1.1).
- `npm run test:ui` — panel trong Chromium (Playwright có sẵn) với CEP giả + Claude API giả lập.
- **Phát hành (làm sau mỗi lần cập nhật):** tăng version 3 nơi → commit, push lên `main`. Workflow `.github/workflows/release.yml` tự chạy `npm test`, `npm run release:build` (tạo `dist/release/After-Effects-MCP-v<ver>.mcpb` và `Claude-AE-Panel-v<ver>.zip` kèm script cài Mac/Windows), `npm run test:release`, rồi tạo GitHub Release `v<ver>` (bỏ qua nếu tag đã có). Sau đó gửi link `https://github.com/hdhai03/after-effects-mcp/releases/tag/v<ver>` cho người dùng. Phiên Claude Code trên web không được tạo release trực tiếp (403), nên dùng workflow này. Tên asset phải giữ dạng `Claude-AE-Panel-v*.zip` vì panel tìm theo tên này.
- `npm run install-panel` — build + cài panel vào thư mục CEP, bật PlayerDebugMode (`AE_CEP_DIR` để đổi thư mục, `--no-debug-mode`).
- Chạy thật: mở AE, bật *Settings → Scripting & Expressions → Allow Scripts to Write Files and Access Network*, cho phép quyền Automation khi macOS hỏi.

## Trạng thái
- v1.0.0: 12 tool (project info, comp, text, shape, solid/null/adjustment/camera/light, keyframes + easing, expression, effect, modify layer, preview frame, render, run_jsx).
- v1.1.0: thêm `ae_set_property`, `ae_get_layer_properties`, `ae_layer_action`, `ae_import_file`, `ae_save_project`; render chỉ render comp được chọn + timeout dài; easing `hold`; màu `#RGB`; text `\n` → `\r`; lỗi có gợi ý tên hợp lệ; test kiểm tra ES3.
- v1.2.0: panel chat trong AE (backend Claude Code hoặc API key), @mention layer/effect/property; tách `server/tools.js` dùng chung; sửa `.mcpbignore` làm hỏng gói `.mcpb`.
- v1.3.0 (tham khảo các MCP motion khác: Dakkshin/a-y-ibrahim/TheLlamainator after-effects-mcp, kumoproductions/mcp-aftereffects, dha-aa/ae-motion, rive-mcp, blender-mcp): 30 tool — thêm `ae_describe_comp`, `ae_get_selection`, `ae_get_keyframes`, `ae_edit_keyframes`, `ae_animate`, `ae_copy_animation`, `ae_add_markers`, `ae_add_mask`, `ae_find_expression_errors`, `ae_apply_preset`, `ae_find_fonts`, `ae_audio_react`, `ae_undo`; preview nhiều frame; `sequence`; track matte; hướng dẫn motion trong MCP instructions.
- v1.4.0: `ae_camera_move`, `ae_batch`, `ae_try_change`; chế độ chỉ đọc + tắt `ae_run_jsx` (MCP server và panel); annotation `readOnlyHint`.
- v1.5.0: bản phát hành build sẵn trên GitHub Releases (`.mcpb` + zip panel có script cài), nút cập nhật trong panel.
- v1.5.1: repo chuyển sang public; bỏ ô GitHub token và mọi xử lý token trong bộ cập nhật của panel.
- v1.6.0: 47 tool — `ae_self_test`; học từ video ref + thư viện công thức + ghi chú motion; easing `curve` (cubic-bezier); `ae_text_animate`; `ae_add_path`, `ae_shape_modifiers`, `ae_gradient`; `ae_reframe_comp`; `ae_data_versions`; render định dạng/ nền/ GIF; panel: dán/kéo ảnh, lịch sử chat theo project, báo AE không phản hồi; MCP server đọc tên hộp thoại AE khi quá thời gian.
- v1.7.0: học cả thư mục video ref: `ae_list_media` (chỉ đọc), `ae_save_reference_study` (`references/<slug>.md` + điểm chính vào mục "## Học từ video ref" của ghi chú motion), `ae_reference_frames keepInProject=false` dọn comp/footage tạm; quy trình trong `MOTION_GUIDE`; ghi chú đưa vào prompt tối đa 10000 ký tự.
- v1.6.2: sửa nút kiểm tra cập nhật treo trên AE thật: CEP `--mixed-context` có `URL` của trình duyệt, Node cũ của CEP không nhận → `http.get(url, {headers}, cb)` hiểu `{headers}` là callback. Luôn gọi `http(s).get(options, cb)` qua `requestOptions` (test/release.mjs giả lập hành vi Node cũ).
- v1.6.1: `ae_learn_animation` (học animation người dùng tự làm → công thức + ghi chú motion), nút "✦ Học animation này" trong panel; prompt khẳng định Claude lưu được.
- Chưa kiểm chứng trên AE thật (chạy `ae_self_test` để biết): matchName text animator (`ADBE Text Expressible Selector`, `ADBE Text Expressible Amount`, `ADBE Text Range Type2`, `ADBE Text Position 3D`, `ADBE Text Scale 3D`, `ADBE Text Blur`, `ADBE Text Rotation`), Repeater/Trim/RC, index tham số Gradient Ramp, `outputModule.templates`, đường dẫn aerender, `comp.duplicate()` khi đổi khung hình, `File.path` khi kéo thả trong CEP; tự cập nhật panel (đường dẫn `getSystemPath("extension")`, quyền ghi thư mục extension); camera Point of Interest = `"ADBE Anchor Point"` của camera, `setRovingAtKey` cho orbit; matchName/index tham số của Gaussian Blur, Linear Wipe; tên menu "Convert Audio to Keyframes" (chỉ AE tiếng Anh); lệnh Undo id 16; đường dẫn thư mục Presets.
- Chưa được kiểm thử trên After Effects thật — khi có lỗi thực tế, sửa và ghi chú ở đây.
