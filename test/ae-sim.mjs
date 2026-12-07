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

const clone = (v) => (Array.isArray(v) ? v.slice() : v);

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
  "ADBE Text Selector": () => new Group("Range Selector 1", "ADBE Text Selector", [new Prop("Start", "ADBE Text Percent Start", 0), new Prop("End", "ADBE Text Percent End", 100)]),
};

export class Layer extends Group {
  constructor(comp, name, { text = null, inPoint = 0, outPoint = 10 } = {}) {
    super(name, text !== null ? "ADBE Text Layer" : "ADBE AV Layer");
    this.comp = comp;
    Object.assign(this, { _in: inPoint, _out: outPoint, startTime: 0, enabled: true, threeDLayer: false, locked: false, selected: false, hasAudio: false, width: 400, height: 200 });
    this._add(new Prop("Marker", "ADBE Marker", null, PropertyValueType.MARKER));
    if (text !== null) this._add(new Group("Text", "ADBE Text Properties", [new Prop("Source Text", "ADBE Text Document", { text }, PropertyValueType.TEXT_DOCUMENT), new Group("Animators", "ADBE Text Animators", [], true)]));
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
  }
  get index() { return this.comp.layers.indexOf(this) + 1; }
  // in/out point đi theo startTime như trong AE
  get inPoint() { return this._in + this.startTime; }
  set inPoint(v) { this._in = v - this.startTime; }
  get outPoint() { return this._out + this.startTime; }
  set outPoint(v) { this._out = v - this.startTime; }
  get parent() { return null; }
  sourceRectAtTime() { return { left: -200, top: -100, width: 400, height: 200 }; }
  moveBefore(other) { const L = this.comp.layers; L.splice(L.indexOf(this), 1); L.splice(L.indexOf(other), 0, this); }
  remove() { this.comp.layers.splice(this.comp.layers.indexOf(this), 1); }
  setTrackMatte(l, t) { this.trackMatteLayer = l; this.trackMatteType = t; }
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

export function createAe() {
  const comp = {
    name: "Main", width: 1920, height: 1080, frameRate: 30, frameDuration: 1 / 30, duration: 10, time: 0,
    workAreaStart: 0, workAreaDuration: 10, layers: [],
    markerProperty: new Prop("Marker", "ADBE Marker", null, PropertyValueType.MARKER),
    get numLayers() { return this.layers.length; },
    layer(ref) { return typeof ref === "number" ? this.layers[ref - 1] : this.layers.find((l) => l.name === ref) || null; },
    get selectedLayers() { return this.layers.filter((l) => l.selected); },
    selectedProperties: [],
    openInViewer() {},
    saveFrameToPng(t, file) { this.savedFrames.push(t); setTimeout(() => fs.writeFileSync(file.fsName, PNG), 5); },
    savedFrames: [],
  };
  comp.layers.addCamera = (name, center) => { const cam = new Camera(comp, name, center); comp.layers.unshift(cam); return cam; };
  const addLayer = (name, opts) => { const l = new Layer(comp, name, opts); comp.layers.push(l); return l; };
  const commands = [];
  const ctx = {
    app: { project: { activeItem: comp, numItems: 1, item: () => comp }, version: "26.0", executeCommand: (id) => commands.push(id), findMenuCommandId: () => 0 },
    CompItem: function CompItem() {},
    FootageItem: function FootageItem() {},
    PropertyType, PropertyValueType, KeyframeInterpolationType, KeyframeEase, MarkerValue, Shape,
    MaskMode: { ADD: "ADD", SUBTRACT: "SUBTRACT", INTERSECT: "INTERSECT", LIGHTEN: "LIGHTEN", DARKEN: "DARKEN", DIFFERENCE: "DIFFERENCE", NONE: "NONE" },
    BlendingMode: { NORMAL: 1, ADD: 2 },
    TrackMatteType: { NO_TRACK_MATTE: 0, ALPHA: 1, ALPHA_INVERTED: 2, LUMA: 3, LUMA_INVERTED: 4 },
    $: { global: {} },
    File: class File { constructor(p) { this.fsName = p; } },
  };
  Object.setPrototypeOf(comp, ctx.CompItem.prototype);
  vm.createContext(ctx);
  /** Chạy một đoạn thân JSX như runJsx thật (runtime + bọc lỗi) và trả về kết quả. */
  const runJsx = async (body) => unwrapResult(JSON.parse(vm.runInContext(buildScript(RUNTIME, body, { undoName: null }), ctx)));
  return { comp, addLayer, runJsx, commands, ctx };
}
