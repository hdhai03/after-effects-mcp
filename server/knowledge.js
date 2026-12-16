// Kiến thức design & motion có sẵn (đọc khi cần bằng ae_knowledge, không nạp vào mọi lượt).
// Người dùng thêm kiến thức riêng: file .md trong ~/Documents/AE Claude/knowledge/ (ưu tiên hơn phần có sẵn).

export const KNOWLEDGE = {
  design: {
    title: "Nguyên tắc design cho motion graphics",
    summary: "Bố cục, lưới, khoảng an toàn, typography, màu, phân cấp thị giác, nhịp — áp dụng cho mọi video.",
    body: `# Nguyên tắc design cho motion graphics

## Khung hình & khoảng an toàn
- 16:9 (1920×1080) cho web/YouTube; 9:16 (1080×1920) cho Reels/TikTok/Shorts; 1:1 hoặc 4:5 (1080×1350) cho feed.
- Lề an toàn: tối thiểu 5% mỗi cạnh (96px ngang / 54px dọc ở 1080p). Chữ quan trọng trong vùng 10%.
- 9:16: chừa ~250px trên và ~400px dưới cho giao diện của nền tảng (tên, caption, nút).
- Lưới 12 cột (1080p: cột ~120px, gutter 24px) hoặc lưới 8px: mọi khoảng cách là bội số của 8.

## Phân cấp thị giác
- Một khung hình = một ý chính. Mắt phải biết nhìn đâu trước trong < 0.5s.
- Tạo phân cấp bằng: kích thước (tiêu đề ≥ 2× chữ phụ), độ đậm, màu nhấn (chỉ 1 thứ mang màu nhấn mỗi lúc), chuyển động (thứ chuyển động sẽ được nhìn).
- Không để hai thứ cùng tranh chú ý chuyển động một lúc — lệch nhịp chúng.

## Typography
- Tối đa 2 họ font (1 cho tiêu đề, 1 cho nội dung); sans-serif hình học/neo-grotesk cho tech: Inter, SF Pro, Manrope, Satoshi, General Sans, Poppins, Montserrat.
- Cỡ tối thiểu ở 1080p: chữ đọc được 36px; tiêu đề 80–160px; số liệu lớn 140–240px.
- Tiêu đề: tracking âm nhẹ (-1% đến -3%), leading 1.0–1.15. Chữ thường: leading 1.3–1.5.
- Mỗi dòng ≤ 6–8 từ trên màn hình; người xem cần ~0.3s mỗi từ + 1s để định hướng → giữ chữ trên màn hình tối thiểu (số từ × 0.3 + 1)s.

## Màu
- Bảng 60/30/10: nền 60%, màu phụ 30%, màu nhấn 10%.
- Nền tối (#0B0D12–#16181F) cho tech/SaaS cao cấp; nền sáng (#F7F8FA) cho thân thiện/explainer.
- Độ tương phản chữ/nền ≥ 4.5:1. Tránh trắng tinh #FFFFFF trên đen tinh #000000 lâu: dùng #F5F5F7 trên #0B0D12.
- Gradient: 2 màu gần nhau trên vòng màu (vd #6366F1 → #8B5CF6), góc 135°.

## Bố cục chuyển động
- Vào/ra theo hướng đọc (trái→phải, trên→dưới) trừ khi muốn tạo bất ngờ.
- Phần tử thuộc một nhóm đi cùng hướng, lệch nhịp 2–4 frame.
- Giữ "điểm neo" của mắt qua chuyển cảnh: phần tử chính cảnh sau xuất hiện gần nơi mắt đang nhìn ở cảnh trước (match cut).

## Nhịp
- Mỗi cảnh: vào (0.4–0.8s) → giữ để đọc → ra (0.3–0.5s). Phần giữ quan trọng nhất, đừng cắt quá ngắn.
- Khoảng lặng (hold) sau thông điệp chính 0.5–1s để "ngấm".
- Đổi nhịp mỗi 5–8s (cắt, đổi bố cục, đổi kích thước) để giữ chú ý.`,
  },

  saas: {
    title: "Video SaaS / product (giới thiệu phần mềm, demo tính năng)",
    summary: "Cấu trúc video SaaS, cách diễn hoạ UI (mockup, zoom, con trỏ, callout), thông số chuyển động UI, style tham chiếu (Stripe, Linear, Apple…).",
    body: `# Video SaaS / product

## Cấu trúc kịch bản (30–60s)
1. Hook (0–3s): nỗi đau hoặc kết quả ấn tượng, chữ lớn hoặc 1 khoảnh khắc UI đẹp.
2. Vấn đề (3–8s): 1 câu, có thể kèm UI "cũ" rối rắm.
3. Giải pháp / giới thiệu sản phẩm (8–12s): logo + tagline, UI chính xuất hiện.
4. 3 tính năng (mỗi cái 6–10s): tên tính năng (chữ) → UI demo đúng chỗ đó (zoom + con trỏ + callout) → kết quả (số liệu/checkmark).
5. Bằng chứng (5s): số liệu, logo khách hàng, đánh giá.
6. CTA (3–5s): logo, URL, nút "Start free".
Bản 15s: hook → 1 tính năng → CTA.

## Diễn hoạ UI — nguyên tắc
- Không chiếu nguyên màn hình chụp nhỏ xíu: luôn zoom vào vùng đang nói (vùng UI chiếm ≥ 60% khung).
- Làm sạch UI: bỏ dữ liệu thật, dùng dữ liệu mẫu đẹp, số tròn, tên ngắn.
- Mockup: cửa sổ trình duyệt bo góc 12–16px, thanh trên 36–44px với 3 chấm; hoặc khung thiết bị. Đổ bóng mềm (blur 40–80px, độ mờ 20–35%, lệch y 20–40px).
- Chiều sâu: tách UI thành lớp (sidebar, card, modal) và cho chúng nổi lệch nhau (parallax 2.5D, z 50–200px, hoặc scale 1.02–1.05 khi "nhấc" một card lên).
- Con trỏ: di chuyển cong nhẹ (không đường thẳng tuyệt đối), 0.6–1.0s mỗi lần, easeInOutCubic; dừng 0.15–0.3s trước khi click; click = co còn 85–90% trong 0.08s rồi bật lại + gợn sóng tròn 0.3–0.4s.
- Callout: viền bo góc quanh vùng (stroke 3–4px màu nhấn) vẽ ra 0.4–0.6s, nhãn ngắn ≤ 5 từ, đường nối mảnh.
- Gõ chữ: 15–25 ký tự/giây, con trỏ nhấp nháy 2 lần/giây; nhanh hơn thật để không chán.

## Thông số chuyển động UI (micro-interactions)
- Nút/hover: 150–200ms. Toggle, checkbox: 200–250ms.
- Toast/notification: vào 400–500ms (easeOutBack nhẹ hoặc easeOutQuint) từ cạnh gần nhất, giữ 2–3s, ra 250–350ms easeInCubic.
- Modal/card mở: scale 0.95→1 + opacity 0→1 trong 300–400ms easeOutQuint; nền mờ 0→60%.
- Danh sách/bảng: từng dòng lệch 30–60ms, rise 12–24px.
- Số đếm (counter): 1–1.5s, easeOutExpo, kết thúc đúng số tròn, giữ ≥ 1s.
- Biểu đồ: cột mọc từ đáy lệch 60–100ms mỗi cột, 0.6–0.8s easeOutQuart; đường vẽ ra bằng trim path 1–1.5s.
- Zoom vào vùng UI: 0.6–1.0s easeInOutCubic (hoặc easeInOutQuart cho cảm giác "lens"), giữ, zoom ra cùng thời lượng hoặc cắt thẳng sang cảnh khác.

## Chuyển cảnh trong video SaaS
- Ưu tiên chuyển cảnh "logic" theo UI: zoom vào một card rồi card đó thành cảnh mới; trượt ngang theo tab; mask mở ra từ nút được click.
- Cắt thẳng theo nhịp nhạc cho phần tính năng nhanh.
- Tránh hiệu ứng chuyển cảnh "trình chiếu" (xoay 3D, lật trang) — trông rẻ.

## Style tham chiếu
- Stripe / Linear: nền tối, gradient tím-xanh mềm, UI sắc nét nổi lớp, chuyển động mượt chậm (0.8–1.2s), easeInOutQuart, nhiều không gian trống, chữ lớn tracking âm.
- Apple: nhịp chậm, ánh sáng/độ sâu, một thông điệp mỗi cảnh, chữ cực lớn, chuyển động "đắt" (easeOutExpo dài 1–1.5s).
- Notion / Figma / Slack: nền sáng, màu tươi, minh hoạ phẳng, nhịp nhanh vui (0.3–0.5s, easeOutBack nhẹ), con trỏ nhiều.
- Vercel / Raycast: đen trắng tương phản cao, một màu nhấn, chữ monospace phụ, kinetic type nhanh.

## Lỗi hay gặp
- Quá nhiều thứ chuyển động cùng lúc; mọi thứ cùng một easing và cùng thời lượng (trông máy móc) — đổi thời lượng theo kích thước phần tử.
- Chữ trên màn hình quá ngắn để đọc; UI quá nhỏ; con trỏ đi đường thẳng tuyệt đối tốc độ đều.`,
  },

  explainer: {
    title: "Video explainer (giải thích ý tưởng / quy trình)",
    summary: "Cấu trúc explainer, storyboard, kiểu minh hoạ (flat, isometric, line), kinetic type, chuyển cảnh liền mạch, đồng bộ lời thoại.",
    body: `# Video explainer

## Cấu trúc (60–90s, ~150 từ/phút lời đọc)
1. Hook (0–5s): câu hỏi/tình huống quen thuộc.
2. Vấn đề (5–20s): nhân vật/biểu tượng gặp khó khăn — cho thấy, đừng chỉ nói.
3. Giải pháp (20–30s): sản phẩm/ý tưởng xuất hiện.
4. Cách hoạt động (30–70s): 3 bước, mỗi bước một cảnh, đánh số rõ.
5. Lợi ích + CTA (70–90s).
Viết kịch bản trước, đọc thử bấm giờ, rồi mới storyboard: mỗi câu thoại ≈ một cảnh hoặc một "nhịp" hình.

## Storyboard & style frames
- Chia theo câu thoại; mỗi khung ghi: hình gì, chuyển động gì, chuyển sang cảnh sau thế nào.
- Làm 3–5 style frames (khung tĩnh hoàn chỉnh) để chốt màu, font, kiểu minh hoạ trước khi animate.

## Kiểu minh hoạ
- Flat: hình khối phẳng, 4–6 màu, không viền hoặc viền đều 3–6px; bo góc đồng nhất.
- Line / outline: nét đều (4–6px ở 1080p), đầu nét tròn, vẽ ra bằng trim path; nhấn bằng 1 màu fill.
- Isometric: góc 30°, dùng cho sơ đồ hệ thống, luồng dữ liệu.
- Giữ một hệ biểu tượng thống nhất (cùng độ dày nét, cùng bo góc, cùng bảng màu).

## Ngôn ngữ chuyển động
- "Liền mạch" (seamless): cảnh sau sinh ra từ cảnh trước — hình tròn phóng to thành nền mới, đường kẻ biến thành biểu đồ, icon bay vào vị trí của cảnh sau. Tránh cắt cứng giữa các ý liên quan.
- Pop (scale 0 → 110% → 100%, 0.35–0.5s, easeOutBack) cho icon/biểu tượng vui; rise + fade cho chữ.
- Vẽ nét (trim path) cho đường nối, mũi tên, sơ đồ: 0.5–1s easeInOutCubic.
- Chuyển động "thở" nhẹ khi giữ cảnh (wiggle 1–2px, hoặc scale 100–102% lặp) để cảnh không chết.
- Overshoot và squash/stretch cho cảm giác thân thiện; tránh trong video nghiêm túc/tài chính.

## Kinetic typography
- Nhấn mạnh từ khoá của lời thoại đúng lúc nói (lệch sớm 2–4 frame so với âm thanh).
- Từng từ / cụm từ, lệch 2–3 frame; từ khoá đổi màu nhấn hoặc to hơn 1.5–2×.
- Thay đổi bố cục chữ mỗi 1–2 câu (trái → giữa → xếp dọc) để có nhịp.

## Đồng bộ âm thanh
- Đặt marker theo lời thoại (từ khoá) và theo nhịp nhạc (beat), animate khớp marker.
- Hiệu ứng âm thanh (whoosh, pop, click) đặt đúng khung chuyển động lớn nhất.
- Cắt cảnh đúng beat; chuyển động lớn bắt đầu 1–2 frame trước beat.

## Thông số tham khảo
- Icon pop: 0.35–0.45s. Chữ vào: 0.5–0.7s. Chuyển cảnh liền mạch: 0.6–1.0s. Mũi tên/đường vẽ: 0.6–1s.
- Giữ mỗi ý trên màn hình 2–4s; tổng ≈ độ dài lời thoại câu đó + 0.5s.

## Lỗi hay gặp
- Minh hoạ lặp lại lời thoại một cách thừa (nói "tiền" thì hiện đúng hình tờ tiền) — nên minh hoạ *ý*, không minh hoạ *từ*.
- Quá nhiều chữ trên màn hình cùng lúc với lời đọc.
- Mỗi cảnh một style; chuyển cảnh không liên quan.`,
  },

  workflow: {
    title: "Quy trình làm một video từ brief tới xuất file",
    summary: "Các bước brief → kịch bản → storyboard → style frame → animate → review → xuất; cách tổ chức comp/precomp trong AE.",
    body: `# Quy trình: brief → xuất file

1. Brief: mục tiêu, người xem, nền tảng (khung hình, độ dài), giọng điệu, thương hiệu (màu, font, logo), tài liệu (Figma, ảnh UI).
2. Kịch bản: lời thoại hoặc chữ trên màn hình, bấm giờ. Hỏi người dùng nếu thiếu.
3. Storyboard: danh sách cảnh (thời lượng, nội dung, chuyển động, chuyển cảnh). Trình bày cho người dùng duyệt trước khi dựng nhiều.
4. Style frame: dựng 1–2 cảnh tĩnh hoàn chỉnh (ae_figma_import nếu có Figma), xem bằng ae_preview_frame, chốt với người dùng.
5. Animate: từng cảnh trong một comp riêng (precomp), comp chính ghép các cảnh theo thời gian. Đặt tên layer rõ ràng.
6. Review: ae_preview_frame dạng dải frame mỗi cảnh; kiểm tra nhịp, chữ đủ lâu để đọc, không có hai thứ tranh chú ý.
7. Xuất: ae_render (mp4 cho web, mov_alpha cho lớp phủ), ae_reframe_comp cho 9:16 / 1:1 nếu cần.

## Tổ chức project
- Comp chính "MAIN_1920x1080"; mỗi cảnh "SC01_Hook", "SC02_Problem"…; asset trong thư mục riêng.
- Màu thương hiệu: dùng một layer điều khiển (null + Color Control) hoặc ghi rõ mã màu trong ghi chú.
- Marker cho lời thoại / beat ở comp chính.`,
  },
  reference: {
    title: "Học và dựng lại từ video ref (quy trình cho Claude)",
    summary: "các bước học một thư mục video ref, dựng lại một video, khớp một chuyển động bằng số",
    body: `# Reference videos — workflows

## Study a folder (or one video), per video
1. ae_list_media {folder, onlyNew: true} — continue without re-studying. Before a big batch tell the user how many videos and that each costs usage; skip files AE can't open and report them.
2. ae_reference_scan — measured cuts and motion segments (duration, easing family).
3. For the 2–4 most important segments: ae_reference_motion {path, start, end} — exact per-element / camera keys; use these numbers with measured=true.
4. ae_reference_frames as a contact sheet: one overview, then one per important segment (count 6–8), keepInProject=false.
5. ae_save_reference_study with STRUCTURED segments (category, property, duration, easing, stagger, distance, overshoot, measured), transitions, fonts, palette, cutsPer10s and design {style, layout, typography, color, background, camera, ui, rhythm} as short phrases with numbers. Camera moves: both a design.camera phrase and a segment with category camera. The style profile is rebuilt automatically.
After a batch: ae_style_profile show → short list for the user to confirm or correct → ae_style_profile confirm. Offer (only with consent, it is expensive) to rebuild the 3–5 most representative moves and save them with ae_library_save + reference {video, start, end}.

## Match one move exactly (numbers, not eyeballing)
ae_reference_scan → ae_reference_motion {path, start, end} → build the layer at REST (final state for elements that end on screen, start state for exits; camera moves on a scene precomp or null) → ae_apply_reference_motion {motionFile, element, layer} → ae_compare_motion {motionFile, autoFix: 2} until scores ≥ 90 → offer ae_library_save. Say what was measured vs approximated (rotation is not measured; morphing/overlapping elements have high matchError).

## Recreate a whole reference video
ae_reference_scan → ae_reference_frames (keepInProject=true) for layout → ae_reference_motion per segment → build layers at rest → ae_apply_reference_motion → ae_compare_motion autoFix → ae_compare_reference for a final visual check → offer ae_library_save.`,
  },
};

export const KNOWLEDGE_TOPICS = Object.keys(KNOWLEDGE);
