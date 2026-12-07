// Ghép một đoạn thân ExtendScript thành script hoàn chỉnh: runtime + undo group + bắt lỗi.
// Kết quả {ok, result | error, line} được ghi ra file JSON (outPath, dùng cho osascript)
// hoặc trả về dưới dạng chuỗi JSON (khi outPath rỗng, dùng cho CEP evalScript).
const L = (v) => JSON.stringify(v);

// undoName = null: không mở undo group (dùng cho lệnh chỉ đọc, chạy thường xuyên).
export function buildScript(runtime, body, { undoName = "Claude MCP", outPath = null } = {}) {
  const sink = outPath
    ? `var __f = new File(${L(outPath)});
  __f.encoding = "UTF-8";
  __f.open("w"); __f.write(__aeJson(__res)); __f.close();`
    : `return __aeJson(__res);`;
  return `${runtime}
(function () {
  var __res;
  try {
    ${undoName === null ? "" : `app.beginUndoGroup(${L(undoName)});`}
    __res = { ok: true, result: (function () {
${body}
    })() };
  } catch (e) {
    __res = { ok: false, error: e.toString(), line: e.line };
  } finally {
    ${undoName === null ? "" : "try { app.endUndoGroup(); } catch (e2) {}"}
  }
  ${sink}
})();
`;
}

export const ES3_HINT =
  "\nGợi ý: ExtendScript là ES3 — không dùng let/const, arrow function, template literal, JSON, " +
  "Array.prototype.map/forEach/indexOf, destructuring, class.";

/** Đọc kết quả {ok, result | error, line} và ném lỗi dễ hiểu nếu script lỗi. */
export function unwrapResult(res) {
  if (!res.ok) {
    const syntax = /SyntaxError|Syntax error|Expected:/i.test(res.error);
    throw new Error(`Lỗi ExtendScript${res.line ? ` (dòng ${res.line})` : ""}: ${res.error}${syntax ? ES3_HINT : ""}`);
  }
  return res.result;
}

let es3Parse; // chỉ dùng khi dry run: kiểm tra JSX sinh ra là ES3 hợp lệ
export async function checkSyntax(script) {
  if (es3Parse === undefined) {
    try { es3Parse = (await import("acorn")).parse; } catch { es3Parse = null; }
  }
  if (es3Parse) es3Parse(script, { ecmaVersion: 3, allowReserved: true });
  else new Function(script);
}
