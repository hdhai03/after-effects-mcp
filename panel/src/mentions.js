// Mention (@layer, @layer/effect) trong ô chat → khối ngữ cảnh gửi kèm cho Claude.
// Không phụ thuộc DOM để test được bằng Node.

/** @typedef {{ kind: "layer", comp: string, index: number, name: string, type?: string }} LayerRef */
/** @typedef {{ kind: "effect"|"property"|"group"|"mask", comp: string, layerIndex: number, layerName: string, name: string, matchName?: string, path: string[] }} PropRef */

export function baseLabel(ref) {
  return ref.kind === "layer" ? ref.name : `${ref.layerName}/${ref.name}`;
}

export function sameRef(a, b) {
  if (a.kind !== b.kind || a.comp !== b.comp) return false;
  if (a.kind === "layer") return a.index === b.index;
  return a.layerIndex === b.layerIndex && a.path.join("\u0000") === b.path.join("\u0000");
}

/** Quản lý các mention đã chèn: nhãn → đối tượng AE. Nhãn trùng nhưng khác đối tượng thì thêm #index. */
export class MentionRegistry {
  constructor() { this.map = new Map(); }

  add(ref) {
    let label = baseLabel(ref);
    const existing = this.map.get(label);
    if (existing && !sameRef(existing, ref)) {
      label = `${label}#${ref.kind === "layer" ? ref.index : ref.layerIndex}`;
    }
    this.map.set(label, ref);
    return label;
  }

  /** Các mention thực sự còn xuất hiện trong text (người dùng có thể đã xoá). Nhãn dài khớp trước. */
  used(text) {
    const labels = [...this.map.keys()].sort((a, b) => b.length - a.length);
    const out = [];
    let rest = text;
    for (const label of labels) {
      const token = "@" + label;
      if (rest.includes(token)) {
        out.push([label, this.map.get(label)]);
        rest = rest.split(token).join(" ");
      }
    }
    return out;
  }

  clear() { this.map.clear(); }
}

const q = (s) => JSON.stringify(s);

export function describeRef(label, ref) {
  if (ref.kind === "layer") {
    return `@${label} = layer ${ref.index} ${q(ref.name)}${ref.type ? ` (${ref.type})` : ""} trong comp ${q(ref.comp)} → comp: ${q(ref.comp)}, layer: ${ref.index}`;
  }
  const what = { effect: "effect", property: "property", group: "group", mask: "mask" }[ref.kind] || "property";
  return (
    `@${label} = ${what} ${q(ref.name)}${ref.matchName ? ` (${ref.matchName})` : ""} của layer ${ref.layerIndex} ${q(ref.layerName)} ` +
    `trong comp ${q(ref.comp)} → comp: ${q(ref.comp)}, layer: ${ref.layerIndex}, propertyPath: ${JSON.stringify(ref.path)}`
  );
}

/**
 * Ghép tin nhắn người dùng với ngữ cảnh AE hiện tại.
 * @param {string} text
 * @param {{ comp: string|null, time?: number, layers: {index:number,name:string}[], props: any[] }|null} selection
 * @param {MentionRegistry} registry
 */
export function buildUserMessage(text, selection, registry) {
  const parts = [];
  const ctx = [];
  if (selection && selection.comp) {
    ctx.push(`Comp đang mở: ${q(selection.comp)}${typeof selection.time === "number" ? ` (playhead ${selection.time.toFixed(2)}s)` : ""}`);
    if (selection.layers.length) {
      ctx.push("Layer đang chọn: " + selection.layers.map((l) => `${l.index} ${q(l.name)}`).join(", "));
    }
    const deepest = leafProps(selection.props);
    if (deepest.length) {
      ctx.push("Property/effect đang chọn: " + deepest.map((p) => `${q(p.layerName)} › ${p.path.join(" › ")}`).join("; "));
    }
  } else if (selection) {
    ctx.push("Không có comp nào đang mở.");
  }
  if (ctx.length) parts.push(`<ae_context>\n${ctx.join("\n")}\n</ae_context>`);

  const used = registry.used(text);
  if (used.length) parts.push(`<ae_mentions>\n${used.map(([l, r]) => describeRef(l, r)).join("\n")}\n</ae_mentions>`);

  parts.push(text);
  return parts.join("\n\n");
}

/** AE trả về cả group cha khi chọn property con; chỉ giữ mục sâu nhất. */
export function leafProps(props) {
  return props.filter(
    (p) =>
      !props.some(
        (o) => o !== p && o.layerIndex === p.layerIndex && o.path.length > p.path.length && p.path.every((s, i) => o.path[i] === s)
      )
  );
}

/** Biến selection thành danh sách ref cho thanh "Đang chọn". */
export function selectionRefs(selection) {
  if (!selection || !selection.comp) return [];
  const refs = [];
  const props = leafProps(selection.props);
  for (const p of props) refs.push({ ...p, comp: selection.comp });
  for (const l of selection.layers) {
    if (!props.some((p) => p.layerIndex === l.index)) refs.push({ kind: "layer", comp: selection.comp, index: l.index, name: l.name, type: l.type });
  }
  return refs;
}

/** Danh sách gợi ý khi gõ @: layer và effect của comp đang mở, lọc theo chuỗi đã gõ. */
export function suggestionRefs(layerList, query, selected = []) {
  const all = [...selected];
  if (layerList && layerList.comp) {
    for (const l of layerList.layers) {
      all.push({ kind: "layer", comp: layerList.comp, index: l.index, name: l.name, type: l.type });
      for (const fx of l.effects || []) {
        all.push({ kind: "effect", comp: layerList.comp, layerIndex: l.index, layerName: l.name, name: fx.name, matchName: fx.matchName, path: ["ADBE Effect Parade", fx.name] });
      }
    }
  }
  const uniq = all.filter((r, i) => all.findIndex((o) => sameRef(o, r)) === i);
  const qy = query.toLowerCase();
  const hits = uniq.filter((r) => baseLabel(r).toLowerCase().includes(qy));
  // tên bắt đầu bằng chuỗi đã gõ lên trước, giữ nguyên thứ tự còn lại (mục đang chọn trước)
  const prefix = hits.filter((r) => baseLabel(r).toLowerCase().startsWith(qy));
  return [...prefix, ...hits.filter((r) => !prefix.includes(r))].slice(0, 30);
}
