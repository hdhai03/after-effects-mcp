// Mô hình đối tượng After Effects tối giản để chạy JSX do tool sinh ra trong Node (vm), kiểm tra logic
// (keyframe, easing, retime, mask, marker…) mà không cần AE. Chỉ mô phỏng phần API các tool dùng.
import vm from "node:vm";
import fs from "node:fs";
import { buildScript, unwrapResult } from "../server/jsx.js";

const RUNTIME = fs.readFileSync(new URL("../server/runtime.jsx", import.meta.url), "utf8");

export const PropertyType = { PROPERTY: 6212, INDEXED_GROUP: 6214, NAMED_GROUP: 6213 };
export const PropertyValueType = { NO_VALUE: 6412, ThreeD_SPATIAL: 6413, ThreeD: 6414, TwoD_SPATIAL: 6415, TwoD: 6416, OneD: 6417, COLOR: 6418, CUSTOM_VALUE: 6419, MARKER: 6420, LAYER_INDEX: 6421, MASK_INDEX: 6422, SHAPE: 6423, TEXT_DOCUMENT: 6424 };
export const KeyframeInterpolationType = { LINEAR: 6612, BEZIER: 6613, HOLD: 6614 };

class KeyframeEase { constructor(speed, influence) { this.speed = speed; this.influence = influence; } }
class MarkerValue { constructor(comment) { this.comment = comment; this.duration = 0; this.label = 0; } }
class Shape { constructor() { this.vertices = []; this.inTangents = []; this.outTangents = []; this.closed = false; } }

// Mảng giá trị phải thuộc cùng "realm" với script chạy trong vm (để `instanceof Array` đúng như trong AE)
let RealmArray = Array;
const clone = (v) => (Array.isArray(v) ? RealmArray.from(v, clone) : v);

export class Prop {
  constructor(name, matchName, value, valueType = PropertyValueType.OneD, opts = {}) {
    Object.assign(this, { name, matchName, value: clone(value), propertyValueType: valueType, propertyType: PropertyType.PROPERTY });
    this.keys = [];
    this.expression = "";
    this.expressionEnabled = false;
    this.expressionError = "";
    this.canSetExpression = true;
    this.canVaryOverTime = true;
    this.isSpatial = !!opts.spatial;
    this.dimensionsSeparated = false;
    this.elided = false;
    this.parentProperty = null;
  }
  get numKeys() { return this.keys.length; }
  get propertyIndex() { return this.parentProperty.children.indexOf(this) + 1; }
  dims() { return { [PropertyValueType.TwoD]: 2, [PropertyValueType.ThreeD]: 3 }[this.propertyValueType] || 1; }
  _k(i) { if (i < 1 || i > this.keys.length) throw new Error(`key ${i} ngoài phạm vi (${this.keys.length})`); return this.keys[i - 1]; }
  addKey(t) {
    const near = this.keys.findIndex((k) => Math.abs(k.time - t) < 1e-9);
    if (near >= 0) return near + 1;
    const ease = () => Array.from({ length: this.dims() }, () => new KeyframeEase(0, 16.67));
    const key = { time: t, value: clone(this.valueAtTime(t)), inType: KeyframeInterpolationType.LINEAR, outType: KeyframeInterpolationType.LINEAR, inEase: ease(), outEase: ease() };
    this.keys.push(key);
    this.keys.sort((a, b) => a.time - b.time);
    return this.keys.indexOf(key) + 1;
  }
  removeKey(i) { this._k(i); this.keys.splice(i - 1, 1); }
  keyTime(i) { return this._k(i).time; }
  keyValue(i) { return clone(this._k(i).value); }
  setValueAtKey(i, v) { this._k(i).value = clone(v); }
  setValueAtTime(t, v) { this.setValueAtKey(this.addKey(t), v); }
  setValue(v) { if (this.keys.length) throw new Error("property có keyframe, không setValue được"); this.value = clone(v); }
  valueAtTime(t) {
    if (!this.keys.length) return clone(this.value);
    let best = this.keys[0];
    for (const k of this.keys) if (k.time <= t + 1e-9) best = k;
    return clone(best.value);
  }
  nearestKeyIndex(t) {
    let bi = 1, bd = Infinity;
    this.keys.forEach((k, i) => { const d = Math.abs(k.time - t); if (d < bd) { bd = d; bi = i + 1; } });
    return bi;
  }
  setInterpolationTypeAtKey(i, inT, outT = inT) { const k = this._k(i); k.inType = inT; k.outType = outT; }
  keyInInterpolationType(i) { return this._k(i).inType; }
  keyOutInterpolationType(i) { return this._k(i).outType; }
  setTemporalEaseAtKey(i, inE, outE = inE) {
    if (inE.length !== this.dims() || outE.length !== this.dims()) throw new Error(`ease cần ${this.dims()} phần tử cho ${this.name}`);
    const k = this._k(i); k.inEase = inE; k.outEase = outE;
  }
  keyInTemporalEase(i) { return this._k(i).inEase; }
  keyOutTemporalEase(i) { return this._k(i).outEase; }
  keyLabel(i) { return this._k(i).label || 0; }
  setLabelAtKey(i, lb) { if (!(lb >= 0 && lb <= 16)) throw new Error("nhãn 0–16"); this._k(i).label = lb; }
  keySelected(i) { return !!this._k(i).selected; }
  setSelectedAtKey(i, v) { this._k(i).selected = !!v; }
  setSpatialTangentsAtKey(i, inT, outT = inT) { const k = this._k(i); k.inTan = clone(inT); k.outTan = clone(outT); }
  keyInSpatialTangent(i) { return clone(this._k(i).inTan || [0, 0, 0]); }
  keyOutSpatialTangent(i) { return clone(this._k(i).outTan || [0, 0, 0]); }
}

export class Group {
  constructor(name, matchName, children = [], indexed = false) {
    Object.assign(this, { name, matchName, propertyType: indexed ? PropertyType.INDEXED_GROUP : PropertyType.NAMED_GROUP, children: [], enabled: true, elided: false, parentProperty: null });
    children.forEach((c) => this._add(c));
  }
  get numProperties() { return this.children.length; }
  get propertyIndex() { return this.parentProperty.children.indexOf(this) + 1; }
  _add(c) { c.parentProperty = this; this.children.push(c); return c; }
  property(ref) {
    if (typeof ref === "number") return this.children[ref - 1] || null;
    return this.children.find((c) => c.name === ref || c.matchName === ref) || null;
  }
  canAddProperty(m) { return !!FACTORY[m]; }
  addProperty(m) {
    if (!FACTORY[m]) throw new Error("không thêm được " + m);
    const c = this._add(FACTORY[m]());
    if (this.propertyType === PropertyType.INDEXED_GROUP) {
      const same = this.children.filter((x) => x.matchName === c.matchName).length;
      if (same > 1) c.name = `${c.name} ${same}`;
    }
    return c;
  }
}

const FACTORY = {
  "ADBE Slider Control": () => new Group("Slider Control", "ADBE Slider Control", [new Prop("Slider", "ADBE Slider Control-0001", 0)]),
  "ADBE Gaussian Blur 2": () => new Group("Gaussian Blur", "ADBE Gaussian Blur 2", [new Prop("Blurriness", "ADBE Gaussian Blur 2-0001", 0), new Prop("Blur Dimensions", "ADBE Gaussian Blur 2-0002", 1)]),
  "ADBE Linear Wipe": () => new Group("Linear Wipe", "ADBE Linear Wipe", [new Prop("Transition Completion", "ADBE Linear Wipe-0001", 0), new Prop("Wipe Angle", "ADBE Linear Wipe-0002", 90), new Prop("Feather", "ADBE Linear Wipe-0003", 0)]),
  "ADBE Glo2": () => new Group("Glow", "ADBE Glo2", [new Prop("Glow Threshold", "ADBE Glo2-0002", 60), new Prop("Glow Intensity", "ADBE Glo2-0004", 1)]),
  "ADBE Mask Atom": () => {
    const g = new Group("Mask 1", "ADBE Mask Atom", [
      new Prop("Mask Path", "ADBE Mask Shape", null, PropertyValueType.SHAPE),
      new Prop("Mask Feather", "ADBE Mask Feather", [0, 0], PropertyValueType.TwoD),
      new Prop("Mask Opacity", "ADBE Mask Opacity", 100),
      new Prop("Mask Expansion", "ADBE Mask Offset", 0),
    ]);
    g.maskMode = "ADD"; g.inverted = false;
    return g;
  },
  "ADBE Text Animator": () => new Group("Animator 1", "ADBE Text Animator", [new Group("Properties", "ADBE Text Animator Properties"), new Group("Selectors", "ADBE Text Selectors", [], true)]),
  "ADBE Text Opacity": () => new Prop("Opacity", "ADBE Text Opacity", 100),
  "ADBE Text Selector": () => new Group("Range Selector 1", "ADBE Text Selector", [new Prop("Start", "ADBE Text Percent Start", 0), new Prop("End", "ADBE Text Percent End", 100), new Prop("Offset", "ADBE Text Percent Offset", 0),
    new Group("Advanced", "ADBE Text Range Advanced", [new Prop("Units", "ADBE Text Range Units", 1), new Prop("Based On", "ADBE Text Range Type2", 1), new Prop("Mode", "ADBE Text Selector Mode", 1), new Prop("Amount", "ADBE Text Selector Max Amount", 100), new Prop("Shape", "ADBE Text Range Shape", 1), new Prop("Smoothness", "ADBE Text Selector Smoothness", 100), new Prop("Ease High", "ADBE Text Levels Max Ease", 0), new Prop("Ease Low", "ADBE Text Levels Min Ease", 0), new Prop("Randomize Order", "ADBE Text Randomize Order", 0)])]),
  "ADBE Text Position 3D": () => new Prop("Position", "ADBE Text Position 3D", [0, 0, 0], PropertyValueType.ThreeD_SPATIAL, { spatial: true }),
  "ADBE Text Scale 3D": () => new Prop("Scale", "ADBE Text Scale 3D", [100, 100, 100], PropertyValueType.ThreeD),
  "ADBE Text Blur": () => new Prop("Blur", "ADBE Text Blur", [0, 0], PropertyValueType.TwoD),
  "ADBE Text Rotation": () => new Prop("Rotation", "ADBE Text Rotation", 0),
  "ADBE Text Expressible Selector": () => new Group("Expression Selector 1", "ADBE Text Expressible Selector", [new Prop("Based On", "ADBE Text Range Type2", 1), new Prop("Amount", "ADBE Text Expressible Amount", [100, 100, 100], PropertyValueType.ThreeD)]),
  "ADBE Ramp": () => new Group("Gradient Ramp", "ADBE Ramp", [new Prop("Start of Ramp", "ADBE Ramp-0001", [0, 0], PropertyValueType.TwoD_SPATIAL), new Prop("Start Color", "ADBE Ramp-0002", [0, 0, 0], PropertyValueType.COLOR), new Prop("End of Ramp", "ADBE Ramp-0003", [0, 100], PropertyValueType.TwoD_SPATIAL), new Prop("End Color", "ADBE Ramp-0004", [1, 1, 1], PropertyValueType.COLOR), new Prop("Ramp Shape", "ADBE Ramp-0005", 1)]),
  "ADBE Vector Group": () => new Group("Group 1", "ADBE Vector Group", [new Group("Contents", "ADBE Vectors Group", [], true)]),
  "ADBE Vector Shape - Group": () => new Group("Path 1", "ADBE Vector Shape - Group", [new Prop("Path", "ADBE Vector Shape", null, PropertyValueType.SHAPE)]),
  "ADBE Vector Shape - Rect": () => new Group("Rectangle Path 1", "ADBE Vector Shape - Rect", [new Prop("Size", "ADBE Vector Rect Size", [100, 100], PropertyValueType.TwoD), new Prop("Position", "ADBE Vector Rect Position", [0, 0], PropertyValueType.TwoD_SPATIAL), new Prop("Roundness", "ADBE Vector Rect Roundness", 0)]),
  "ADBE Vector Graphic - Fill": () => new Group("Fill 1", "ADBE Vector Graphic - Fill", [new Prop("Color", "ADBE Vector Fill Color", [1, 1, 1], PropertyValueType.COLOR), new Prop("Opacity", "ADBE Vector Fill Opacity", 100)]),
  "ADBE Vector Shape - Ellipse": () => new Group("Ellipse Path 1", "ADBE Vector Shape - Ellipse", [new Prop("Size", "ADBE Vector Ellipse Size", [100, 100], PropertyValueType.TwoD), new Prop("Position", "ADBE Vector Ellipse Position", [0, 0], PropertyValueType.TwoD_SPATIAL)]),
  "ADBE Vector Graphic - Stroke": () => new Group("Stroke 1", "ADBE Vector Graphic - Stroke", [new Prop("Color", "ADBE Vector Stroke Color", [1, 1, 1], PropertyValueType.COLOR), new Prop("Stroke Width", "ADBE Vector Stroke Width", 2), new Prop("Line Cap", "ADBE Vector Stroke Line Cap", 1), new Prop("Line Join", "ADBE Vector Stroke Line Join", 1)]),
  "ADBE Vector Filter - Trim": () => new Group("Trim Paths 1", "ADBE Vector Filter - Trim", [new Prop("Start", "ADBE Vector Trim Start", 0), new Prop("End", "ADBE Vector Trim End", 100), new Prop("Offset", "ADBE Vector Trim Offset", 0)]),
  "ADBE Vector Filter - Repeater": () => new Group("Repeater 1", "ADBE Vector Filter - Repeater", [new Prop("Copies", "ADBE Vector Repeater Copies", 3), new Prop("Offset", "ADBE Vector Repeater Offset", 0), new Group("Transform", "ADBE Vector Repeater Transform", [new Prop("Position", "ADBE Vector Repeater Position", [100, 0], PropertyValueType.TwoD_SPATIAL), new Prop("Scale", "ADBE Vector Repeater Scale", [100, 100], PropertyValueType.TwoD), new Prop("Rotation", "ADBE Vector Repeater Rotation", 0), new Prop("Start Opacity", "ADBE Vector Repeater Opacity 1", 100), new Prop("End Opacity", "ADBE Vector Repeater Opacity 2", 100)])]),
  "ADBE Vector Filter - RC": () => new Group("Round Corners 1", "ADBE Vector Filter - RC", [new Prop("Radius", "ADBE Vector RoundCorner Radius", 10)]),
};

let layerIds = 1000;
export class Layer extends Group {
  constructor(comp, name, { text = null, inPoint = 0, outPoint = 10 } = {}) {
    super(name, text !== null ? "ADBE Text Layer" : "ADBE AV Layer");
    this.comp = comp;
    Object.assign(this, { _in: inPoint, _out: outPoint, startTime: 0, enabled: true, threeDLayer: false, locked: false, selected: false, hasAudio: false, width: 400, height: 200 });
    this._add(new Prop("Marker", "ADBE Marker", null, PropertyValueType.MARKER));
    if (text !== null) this._add(new Group("Text", "ADBE Text Properties", [new Prop("Source Text", "ADBE Text Document", { text, resetCharStyle() {} }, PropertyValueType.TEXT_DOCUMENT), new Group("Animators", "ADBE Text Animators", [], true)]));
    this._add(new Group("Masks", "ADBE Mask Parade", [], true));
    this._add(new Group("Effects", "ADBE Effect Parade", [], true));
    this._add(new Group("Transform", "ADBE Transform Group", [
      new Prop("Anchor Point", "ADBE Anchor Point", [0, 0, 0], PropertyValueType.ThreeD_SPATIAL, { spatial: true }),
      new Prop("Position", "ADBE Position", [960, 540, 0], PropertyValueType.ThreeD_SPATIAL, { spatial: true }),
      new Prop("Scale", "ADBE Scale", [100, 100, 100], PropertyValueType.ThreeD),
      new Prop("Rotation", "ADBE Rotate Z", 0),
      new Prop("Opacity", "ADBE Opacity", 100),
    ]));
    this.parentProperty = null;
    this.id = ++layerIds;
  }
  get index() { return this.comp.layers.indexOf(this) + 1; }
  // in/out point đi theo startTime như trong AE
  get inPoint() { return this._in + this.startTime; }
  set inPoint(v) { this._in = v - this.startTime; }
  get outPoint() { return this._out + this.startTime; }
  set outPoint(v) { this._out = v - this.startTime; }
  get parent() { return this._parent || null; }
  set parent(l) { this._parent = l; }
  moveAfter(other) { const L = this.comp.layers; L.splice(L.indexOf(this), 1); L.splice(L.indexOf(other) + 1, 0, this); }
  moveToBeginning() { const L = this.comp.layers; L.splice(L.indexOf(this), 1); L.unshift(this); }
  sourceRectAtTime() { return this._rect || { left: -200, top: -100, width: 400, height: 200 }; }
  moveBefore(other) { const L = this.comp.layers; L.splice(L.indexOf(this), 1); L.splice(L.indexOf(other), 0, this); }
  remove() { this.comp.layers.splice(this.comp.layers.indexOf(this), 1); }
  setTrackMatte(l, t) { this.trackMatteLayer = l; this.trackMatteType = t; }
  replaceSource(item) { this.source = item; }
}

class ShapeLayer extends Layer {
  constructor(comp, name) {
    super(comp, name);
    this.matchName = "ADBE Vector Layer";
    const root = new Group("Contents", "ADBE Root Vectors Group", [], true);
    root.parentProperty = this;
    this.children.splice(1, 0, root);
  }
}

// PNG 1x1 hợp lệ, để ae_preview_frame có file đọc được
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64");

class Camera extends Layer {
  constructor(comp, name, center) {
    super(comp, name);
    this.matchName = "ADBE Camera Layer";
    const tr = this.property("ADBE Transform Group");
    tr.property("ADBE Anchor Point").name = "Point of Interest";
    tr.property("ADBE Anchor Point").value = [center[0], center[1], 0];
    tr.property("ADBE Position").value = [center[0], center[1], -2666.7];
  }
}

function* allProps(g) { for (const c of g.children || []) { if (c instanceof Prop) yield c; else yield* allProps(c); } }

let PNGjs = null;
function encodeGray({ w, h, data }) {
  const png = new PNGjs({ width: w, height: h });
  for (let i = 0; i < w * h; i++) { const v = Math.max(0, Math.min(255, Math.round(data[i]))); png.data[4 * i] = png.data[4 * i + 1] = png.data[4 * i + 2] = v; png.data[4 * i + 3] = 255; }
  return PNGjs.sync.write(png);
}

export async function loadPng() { if (!PNGjs) PNGjs = (await import("pngjs")).PNG; }

export function createAe() {
  let frameSource = null;
  const commands = [];
  const items = [];
  const ctx = {
    app: {
      project: {
        get activeItem() { return items[0]; }, get numItems() { return items.length; }, item: (i) => items[i - 1],
        items: { addComp: (name, w, h, par, dur, fps) => makeComp(name, { width: w, height: h, duration: dur, frameRate: fps }) },
      },
      version: "26.0", executeCommand: (id) => commands.push(id), findMenuCommandId: () => 0,
    },
    CompItem: function CompItem() {},
    FootageItem: function FootageItem() {},
    PropertyType, PropertyValueType, KeyframeInterpolationType, KeyframeEase, MarkerValue, Shape,
    MaskMode: { ADD: "ADD", SUBTRACT: "SUBTRACT", INTERSECT: "INTERSECT", LIGHTEN: "LIGHTEN", DARKEN: "DARKEN", DIFFERENCE: "DIFFERENCE", NONE: "NONE" },
    BlendingMode: { NORMAL: 1, ADD: 2 },
    TrackMatteType: { NO_TRACK_MATTE: 0, ALPHA: 1, ALPHA_INVERTED: 2, LUMA: 3, LUMA_INVERTED: 4 },
    $: { global: {} },
    File: class File { constructor(p) { this.fsName = p; } },
    ImportOptions: class ImportOptions { constructor(f) { this.file = f; } },
    ParagraphJustification: { LEFT_JUSTIFY: "L", CENTER_JUSTIFY: "C", RIGHT_JUSTIFY: "R" },
  };
  let nextId = 1;
  ctx.app.project.importFile = (io) => {
    const it = { id: nextId++, name: io.file.fsName.split("/").pop(), width: 200, height: 100, file: io.file, hasVideo: true, remove() { items.splice(items.indexOf(it), 1); } };
    Object.setPrototypeOf(it, ctx.FootageItem.prototype);
    items.push(it);
    return it;
  };

  function makeComp(name, opts = {}) {
    const c = {
      name, width: 1920, height: 1080, frameRate: 30, frameDuration: 1 / 30, duration: 10, time: 0,
      workAreaStart: 0, workAreaDuration: 10, layers: [], ...opts,
      markerProperty: new Prop("Marker", "ADBE Marker", null, PropertyValueType.MARKER),
      get numLayers() { return this.layers.length; },
      layer(ref) { return typeof ref === "number" ? this.layers[ref - 1] : this.layers.find((l) => l.name === ref) || null; },
      get selectedLayers() { return this.layers.filter((l) => l.selected); },
      selectedProperties: [],
      openInViewer() {},
      saveFrameToPng(t, file) {
        this.savedFrames.push(t);
        // test có thể cấp ảnh thật cho từng frame: ae.setFrameSource((comp, t) => ({ w, h, data /* xám 0–255 */ }))
        const img = frameSource && frameSource(this, t);
        const buf = img ? encodeGray(img) : PNG;
        setTimeout(() => fs.writeFileSync(file.fsName, buf), 5);
      },
      savedFrames: [],
      remove() { items.splice(items.indexOf(this), 1); },
      // Nhân bản: dựng lại bằng hàm _build mà test đăng ký (mô phỏng comp.duplicate())
      id: 0,
      duplicate() { const d = makeComp(this.name + " 2", { width: this.width, height: this.height }); d._build = this._build; if (this._build) this._build(d); return d; },
    };
    c.layers.addCamera = (n, center) => { const cam = new Camera(c, n, center); c.layers.unshift(cam); return cam; };
    c.layers.addShape = () => { const l = new ShapeLayer(c, "Shape Layer " + (c.layers.length + 1)); c.layers.unshift(l); return l; };
    c.layers.addSolid = (color, n, w, h) => { const l = new Layer(c, n); l._rect = { left: 0, top: 0, width: w, height: h }; c.layers.unshift(l); return l; };
    c.layers.addText = (t) => { const l = new Layer(c, String(t), { text: t }); c.layers.unshift(l); return l; };
    c.layers.addBoxText = (size, t) => { const l = new Layer(c, String(t), { text: t }); l._rect = { left: 0, top: -size[1] * 0.1, width: size[0], height: size[1] }; l.boxSize = size; c.layers.unshift(l); return l; };
    c.layers.add = (item) => { const l = new Layer(c, item.name); l.source = item; c.layers.unshift(l); return l; };
    Object.setPrototypeOf(c, ctx.CompItem.prototype);
    c.id = nextId++;
    items.push(c);
    return c;
  }

  const comp = makeComp("Main");
  const addLayer = (name, opts, target = comp) => { const l = new Layer(target, name, opts); if (opts && opts.rect) l._rect = opts.rect; target.layers.push(l); return l; };
  vm.createContext(ctx);
  RealmArray = vm.runInContext("Array", ctx);
  for (const c of items) for (const l of c.layers) for (const p of allProps(l)) if (Array.isArray(p.value)) p.value = clone(p.value);
  /** Chạy một đoạn thân JSX như runJsx thật (runtime + bọc lỗi) và trả về kết quả. */
  const runJsx = async (body) => unwrapResult(JSON.parse(vm.runInContext(buildScript(RUNTIME, body, { undoName: null }), ctx)));
  return { comp, items, makeComp, addLayer, runJsx, commands, ctx, setFrameSource: (fn) => { frameSource = fn; } };
}
