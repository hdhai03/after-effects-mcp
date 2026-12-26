// JSX ghép contact sheet: lưới các bản của `item` (footage hoặc comp), mỗi ô dời thời gian để hiện đúng frame cần xem, có nhãn.
// Cần sẵn trong script: item, fps, times (mảng giây). Tạo ra: sh (comp tạm, người gọi phải xoá), sf (file PNG).
export const sheetJsx = ({ file, maxSize = 1568 }) => `
  var W = ${maxSize}, n2 = times.length, portrait = item.height > item.width;
  var cols = Math.min(n2, portrait ? 6 : 4), rows = Math.ceil(n2 / cols), gap = 4;
  var cw = Math.floor((W - gap * (cols + 1)) / cols), ch = Math.round(cw * item.height / item.width), lab = Math.max(14, Math.round(cw / 14));
  var H = rows * (ch + lab + gap) + gap;
  var sh = app.project.items.addComp("__claude_sheet__", W, H % 2 ? H + 1 : H, 1, 1, fps);
  sh.bgColor = [0.08, 0.08, 0.08];
  for (var m = 0; m < n2; m++) {
    var col = m % cols, row = Math.floor(m / cols), L1 = sh.layers.add(item);
    L1.startTime = -times[m];
    var sc = cw / item.width * 100;
    L1.property("ADBE Transform Group").property("ADBE Scale").setValue([sc, sc]);
    L1.property("ADBE Transform Group").property("ADBE Position").setValue([gap + col * (cw + gap) + cw / 2, gap + row * (ch + lab + gap) + lab + ch / 2]);
    var tl = sh.layers.addText(Math.round(times[m] * 100) / 100 + "s · f" + Math.round(times[m] * fps));
    var td = tl.property("ADBE Text Properties").property("ADBE Text Document"), dv = td.value;
    dv.fontSize = lab * 0.8; dv.fillColor = [0.85, 0.85, 0.85]; dv.applyFill = true; dv.justification = ParagraphJustification.LEFT_JUSTIFY; td.setValue(dv);
    tl.property("ADBE Transform Group").property("ADBE Position").setValue([gap + col * (cw + gap) + 2, gap + row * (ch + lab + gap) + lab * 0.8]);
  }
  var sf = new File(${JSON.stringify(file)});
  sh.saveFrameToPng(0, sf);`;
