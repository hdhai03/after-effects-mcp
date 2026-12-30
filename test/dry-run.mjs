// Dry run: gọi mọi tool với AE_DRY_RUN=1. Server không chạy AE mà chỉ parse JSX sinh ra theo chuẩn ES3 (acorn).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ae-dry-data-")); // ae_motion_notes không ghi vào ~/Documents

// số đo mẫu cho ae_apply_reference_motion / ae_compare_motion
const fit2 = (a, b) => ({ static: false, keys: [{ t: 1, value: a }, { t: 1.5, value: b }], spans: [{ bezier: [0.16, 1, 0.3, 1], easing: "easeOutExpo" }], overshoot: 0 });
const motionFile = path.join(dataDir, "m.json");
fs.writeFileSync(motionFile, JSON.stringify({
  source: "/x.mp4", refSize: [1920, 1080], fps: 30, window: [0.85, 1.65], dt: 1 / 30, notes: [], applied: { e1: { layer: "Title", offset: 0, timeScale: 1, amplitude: 1, properties: ["position", "opacity"], role: "auto" } },
  camera: { scale: fit2(100, 110), position: { static: true }, rotation: { static: true } },
  elements: [{ id: "e1", rest: "end", rect: [100, 100, 300, 80], center: [250, 140], revealFrom: "trái", position: fit2([-80, 0], [0, 0]), scale: { static: true }, opacity: fit2(0, 100), reveal: fit2(0, 100) }],
}));
const t = new StdioClientTransport({ command: "node", args: [new URL("../server/index.js", import.meta.url).pathname], env: { ...process.env, AE_DRY_RUN: "1", AE_MCP_DATA_DIR: dataDir } });
const c = new Client({ name: "t", version: "1" }); await c.connect(t);
const { tools } = await c.listTools();
const names = tools.map((x) => x.name);
console.log(names.join(", "));

const calls = [
 ["ae_get_project_info", {}],
 ["ae_create_comp", { name: "Tết \"2027\"" }],
 ["ae_add_text_layer", { text: "Chúc mừng\nnăm mới", font: "Montserrat-Bold", strokeColor: "#000", tracking: 50, leading: 120 }],
 ["ae_add_shape_layer", { shape: "ellipse", stroke: "#ff0000", fill: "none" }],
 ["ae_add_shape_layer", { fill: "#00ff00", roundness: 20 }],
 ["ae_add_layer", { kind: "adjustment" }],
 ["ae_add_layer", { kind: "light", lightType: "spot" }],
 ["ae_set_keyframes", { layer: 1, propertyPath: ["Transform","Position"], keyframes: [{time:0,value:[0,0]},{time:1,value:[960,540]}], easing: "easeOut", influence: 80 }],
 ["ae_set_keyframes", { layer: 1, propertyPath: ["Effects","Fill","Color"], keyframes: [{time:0,value:"#ff0000"}], easing: "hold" }],
 ["ae_set_property", { layer: 1, properties: [{ propertyPath: ["Scale"], value: [50,50] }, { propertyPath: ["Opacity"], value: 80 }] }],
 ["ae_get_layer_properties", { layer: 1 }],
 ["ae_get_layer_properties", { layer: "Text", propertyPath: ["Effects"], depth: 3 }],
 ["ae_set_expression", { layer: "Text", propertyPath: ["Transform","Rotation"], expression: "wiggle(2,10)" }],
 ["ae_add_effect", { layer: 1, effect: "Gaussian Blur", name: "Blur", params: { Blurriness: 20, "Repeat Edge Pixels": true } }],
 ["ae_modify_layer", { layer: 1, parent: null, text: "hi\nthere", blendMode: "add", locked: true, motionBlur: true }],
 ["ae_layer_action", { layers: [1, "Text"], action: "precompose", newCompName: "Pre" }],
 ["ae_layer_action", { layers: [2], action: "moveAfter", target: 3 }],
 ["ae_layer_action", { layers: ["Solid"], action: "delete" }],
 ["ae_import_file", { path: "~/Desktop/logo.png", fitToComp: true }],
 ["ae_preview_frame", { time: 1 }],
 ["ae_render", { outputPath: "~/Movies/a.mp4", outputModuleTemplate: "High Quality", workAreaOnly: true }],
 ["ae_save_project", {}],
 ["ae_save_project", { path: "~/Desktop/x.aep" }],
 ["ae_preview_frame", { count: 5 }],
 ["ae_preview_frame", { times: [0, 0.5, 1] }],
 ["ae_layer_action", { layers: ["A", "B", "C"], action: "sequence", overlap: 0.2 }],
 ["ae_modify_layer", { layer: "Photo", trackMatte: "Mask" }],
 ["ae_modify_layer", { layer: "Photo", trackMatte: null }],
 ["ae_get_selection", {}],
 ["ae_describe_comp", {}],
 ["ae_get_keyframes", { layer: 1, propertyPath: ["Opacity"] }],
 ["ae_edit_keyframes", { layer: 1, propertyPath: ["Position"], action: "shift", offset: 0.5, timeRange: [0, 2] }],
 ["ae_edit_keyframes", { layer: 1, propertyPath: ["Position"], action: "scale", factor: 0.5 }],
 ["ae_edit_keyframes", { layer: 1, propertyPath: ["Position"], action: "ease", easing: "easeIn", influence: 85, keyIndices: [2] }],
 ["ae_edit_keyframes", { layer: 1, propertyPath: ["Opacity"], action: "setValue", value: 50 }],
 ["ae_edit_keyframes", { layer: 1, propertyPath: ["Opacity"], action: "delete" }],
 ...["fade", "slide", "rise", "pop", "scale", "rotate", "blur", "wipe", "typewriter"].flatMap((preset) => [
   ["ae_animate", { layers: [1, "Title"], preset, stagger: 0.1 }],
   ["ae_animate", { layers: [1], preset, mode: "out", direction: "left", style: "snappy" }],
 ]),
 ["ae_copy_animation", { from: 1, to: [2, 3], stagger: 0.1, effects: true }],
 ["ae_add_markers", { markers: [{ time: 1, comment: "Beat" }, { time: 2, comment: "Drop", duration: 0.5, label: 3 }] }],
 ["ae_add_markers", { layer: 1, markers: [{ time: 0.5 }], clear: true }],
 ["ae_add_mask", { layer: 1, shape: "ellipse", feather: 20 }],
 ["ae_add_mask", { layer: 1, roundness: 24, center: [100, 100], size: [200, 120], mode: "subtract", inverted: true, name: "Hole" }],
 ["ae_find_expression_errors", { wholeProject: true }],
 ["ae_apply_preset", { preset: "Typewriter", layers: ["Title"] }],
 ["ae_apply_preset", { preset: "fade", listOnly: true }],
 ["ae_find_fonts", { query: "montserrat" }],
 ["ae_audio_react", { audioLayer: "Music", layer: "Logo", propertyPath: ["Scale"], outputRange: [100, 130] }],
 ["ae_audio_react", { audioLayer: "Music", layer: "Logo", propertyPath: ["Position"], outputRange: [0, -40], axis: 1, add: true, channel: "left" }],
 ["ae_undo", { steps: 2 }],
 ...["dolly_in", "dolly_out", "truck_left", "truck_right", "crane_up", "crane_down", "orbit_left", "orbit_right", "shake"].map((move) => ["ae_camera_move", { move, make3D: [1, 2] }]),
 ["ae_camera_move", { move: "shake", camera: "Cam", duration: 1, amount: 4 }],
 ["ae_batch", { steps: [
   { tool: "ae_create_comp", args: { name: "Intro" } },
   { tool: "ae_add_text_layer", args: { comp: "Intro", text: "Hello", name: "Title" } },
   { tool: "ae_animate", args: { comp: "Intro", layers: ["Title"], preset: "rise" } },
   { tool: "ae_run_jsx", args: { code: "return 1;" } },
 ] }],
 ["ae_batch", { steps: [{ tool: "ae_animate", args: { layers: [1], preset: "fade" } }], stopOnError: false }],
 ["ae_try_change", { steps: [{ tool: "ae_animate", args: { layers: [1], preset: "pop" } }], times: [0.3, 0.6] }],
 ["ae_self_test", {}],
 ["ae_reference_frames", { path: "~/Desktop/ref.mp4" }],
 ["ae_reference_frames", { path: "~/Desktop/ref.mp4", start: 1, end: 2, count: 8 }],
 ["ae_compare_reference", { count: 3, refOffset: 0.5 }],
 ["ae_reference_frames", { path: "~/Desktop/ref.mp4", keepInProject: false }],
 ["ae_list_media", { folder: os.tmpdir() }],
 ["ae_save_reference_study", { video: "~/a.mp4", title: "Ref A", summary: "x", segments: [{ category: "title", duration: 0.4, easing: "easeOutExpo", measured: true }], transitions: ["cắt thẳng"], design: { layout: ["bento grid"], camera: ["push-in 105%"] } }],
 ["ae_reference_frames", { path: "~/Desktop/ref.mp4", layout: "frames", count: 4 }],
 ["ae_reference_frames", { path: "~/Desktop/ref.mp4", start: 1, end: 1.6, count: 6, keepInProject: false }],
 ["ae_reference_scan", { path: "~/Desktop/ref.mp4" }],
 ["ae_style_profile", {}],
 ["ae_style_profile", { category: "title" }],
 ["ae_snapshot_animation", { layers: [1, "Title"] }],
 ["ae_learn_from_edits", { quiet: true }],
 ["ae_library_save", { name: "Logo Bounce", layers: [1, "Title"], description: "x", tags: ["logo"] }],
 ["ae_library_list", {}],
 ["ae_learn_animation", {}],
 ["ae_learn_animation", { layers: ["Title", 2], name: "FXT Text In", notes: "nhẹ, êm" }],
 ["ae_library_apply", { name: "Logo Bounce", layers: [1, 2], stagger: 0.1, timeScale: 1.2 }],
 ["ae_motion_notes", {}],
 ...["fade", "rise", "drop", "slide", "scale", "pop", "blur", "rotate"].map((preset) => ["ae_text_animate", { layers: ["Title"], preset }]),
 ["ae_text_animate", { layers: ["Title"], preset: "rise", by: "words", order: "center", mode: "out", curve: [0.2, 0.8, 0.2, 1] }],
 ["ae_text_animate", { layers: ["Title"], preset: "fade", by: "lines", order: "random", curve: "easeOutExpo" }],
 ["ae_add_path", { points: [[100, 100], [400, 300], [700, 120]], smooth: true, drawOn: { duration: 1.2, curve: "easeInOutCubic" } }],
 ["ae_add_path", { points: [[0, 0], [100, 0], [100, 100]], closed: true, fill: "#f00", stroke: "none" }],
 ["ae_shape_modifiers", { layer: 1, trimPaths: { drawOn: { duration: 1 } }, repeater: { copies: 5, position: [60, 0], endOpacity: 20 }, roundCorners: { radius: 12 } }],
 ["ae_gradient", { layer: 1, startColor: "#ff0000", endColor: "#0000ff", type: "radial" }],
 ["ae_reframe_comp", { formats: ["9:16", "1:1", "4:5"] }],
 ["ae_data_versions", { rows: [{ ten: "An", mau: "#ff0000" }, { ten: "Bình", mau: "#00ff00" }], nameField: "ten", mapping: { ten: "Name", mau: { layer: "BG", type: "color", propertyPath: ["Effects", "Fill", "Color"] } }, addToRenderQueue: true }],
 ["ae_render", { outputPath: "~/Movies/x.mp4", format: "mov_alpha" }],
 ["ae_render", { outputPath: "~/Movies/x.mp4", format: "png_sequence", background: true }],
 ["ae_render_status", {}],
 ["ae_set_keyframes", { layer: 1, propertyPath: ["Opacity"], keyframes: [{ time: 0, value: 0 }, { time: 1, value: 100 }], curve: "easeOutExpo" }],
 ["ae_edit_keyframes", { layer: 1, propertyPath: ["Opacity"], action: "ease", curve: [0.16, 1, 0.3, 1] }],
 ["ae_animate", { layers: [1], preset: "slide", curve: "easeOutQuint" }],
 ["ae_camera_move", { move: "dolly_in", curve: "easeInOutSine" }],
 ["ae_figma_import", { url: "https://www.figma.com/design/AbC123/My-File?node-id=12-34" }],
 ["ae_knowledge", { action: "list" }],
 ["ae_knowledge", { action: "read", topic: "saas" }],
 ["ae_knowledge", { action: "add", topic: "brand acme", text: "Màu chính #FF5500, bo góc 12px." }],
 ["ae_knowledge", { action: "read", topic: "brand acme" }],
 ["ae_motion_pattern", { pattern: "counter", to: 12500, prefix: "$", suffix: "+" }],
 ["ae_motion_pattern", { pattern: "bar_chart", values: [3, 5, 8], labels: ["Q1", "Q2", "Q3"] }],
 ["ae_motion_pattern", { pattern: "zoom_to_region", layer: 1, region: [100, 100, 400, 300] }],
 ["ae_motion_pattern", { pattern: "cursor_click", points: [[200, 200], [800, 500]] }],
 ["ae_motion_pattern", { pattern: "callout", region: [100, 100, 300, 80], text: "Mới!", side: "left" }],
 ["ae_motion_pattern", { pattern: "toast", text: "Đã lưu", subtitle: "2 giây trước", corner: "bottom-center" }],
 ["ae_motion_pattern", { pattern: "typing", text: "Tìm kiếm…" }],
 ["ae_motion_pattern", { pattern: "checklist", items: ["Nhanh", "Bảo mật"] }],
 ["ae_motion_pattern", { pattern: "browser_frame", layer: "Screenshot" }],
 ["ae_motion_pattern", { pattern: "shape_wipe", direction: "left" }],
 ["ae_motion_pattern", { pattern: "circle_reveal", layer: 1, point: [500, 300], curve: "easeOutExpo" }],
 ["ae_reference_motion", { path: "~/ref.mp4", start: 1, end: 1.6 }],
 ["ae_keyframe_roles", { action: "auto", markers: true }],
 ["ae_keyframe_roles", { action: "list", layers: [1] }],
 ["ae_keyframe_roles", { action: "tag", layers: ["Title"], role: "in", from: 0, to: 1, propertyPath: ["Position"] }],
 ["ae_keyframe_roles", { action: "select", role: "camera" }],
 ["ae_keyframe_roles", { action: "shift", role: "out", by: -0.2 }],
 ["ae_keyframe_roles", { action: "retime", role: "in", factor: 1.2, anchor: "end" }],
 ["ae_clean_keyframes", { layers: [1], simplify: true }],
 ["ae_clean_keyframes", { dryRun: true }],
 ["ae_apply_reference_motion", { motionFile, element: "e1", layer: "Title", role: "in" }],
 ["ae_apply_reference_motion", { motionFile, element: "camera", layer: "Scene", timeScale: 1.1 }],
 ["ae_compare_motion", { motionFile }],
 ["ae_open_link", { url: "https://www.pinterest.com/pin/1/" }],
 ["ae_review", {}],
 ["ae_notes_compact", {}],
 ["ae_notes_compact", { action: "apply", sections: [{ title: "Quy tắc của tôi", text: "- Tiêu đề vào 0.5s easeOutExpo" }], knowledge: [{ topic: "brand acme", text: "Màu #FF5500." }] }],
 ["ae_tool_help", { group: "output" }],
 ["ae_call", { tool: "ae_render_status", args: {} }],
 ["ae_run_jsx", { code: "return app.version;" }],
];

let failed = 0;
for (const [n, a] of calls) {
  const r = await c.callTool({ name: n, arguments: a });
  if (r.isError) failed++;
  console.log(n, r.isError ? "ERR " + r.content[0].text : "ok");
}

// Bộ kiểm tra phải bắt được code không phải ES3
const bad = await c.callTool({ name: "ae_run_jsx", arguments: { code: "const x = [1].map((v) => v); return x;" } });
if (!bad.isError) { failed++; console.log("ES3 check: ERR — không bắt được code ES6"); } else console.log("ES3 check ok");

// Mọi tool phải có trong manifest.json và có lệnh gọi mẫu ở trên
const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const mNames = manifest.tools.map((x) => x.name);
const called = new Set(calls.map(([n]) => n));
for (const n of names) {
  if (!mNames.includes(n)) { failed++; console.log(`manifest.json thiếu tool ${n}`); }
  if (!called.has(n)) { failed++; console.log(`test chưa gọi tool ${n}`); }
}
for (const n of mNames) if (!names.includes(n)) { failed++; console.log(`manifest.json có tool không tồn tại: ${n}`); }
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (pkg.version !== manifest.version) { failed++; console.log(`version lệch: package ${pkg.version} ≠ manifest ${manifest.version}`); }

console.log(failed ? `\n${failed} lỗi` : "\nTất cả ok");
process.exit(failed ? 1 : 0);
