// HTTP GET dùng chung (MCP server + panel CEP). Không đưa object URL vào http.get: trong CEP (--mixed-context)
// `URL` toàn cục là của trình duyệt, Node cũ của CEP không nhận (xem v1.6.2) → luôn truyền options thuần.
import http from "http";
import https from "https";

export function requestOptions(url, headers = {}) {
  const u = new URL(String(url));
  return {
    protocol: u.protocol,
    hostname: u.hostname.replace(/^\[|\]$/g, ""),
    port: u.port ? Number(u.port) : undefined,
    path: (u.pathname || "/") + (u.search || ""),
    headers,
  };
}

/**
 * GET theo redirect. Header nhạy cảm (`secretHeaders`) chỉ gửi cho đúng host ban đầu — không theo redirect sang host khác
 * (vd ảnh Figma chuyển sang S3).
 * `check(url)` ném lỗi để chặn một địa chỉ (gọi cho cả từng lần chuyển hướng); `lookup` thay hàm phân giải DNS; `maxBytes` giới hạn cỡ tải.
 * @returns {Promise<{ status: number, body: Buffer, headers: any, url: string }>}
 */
export function httpGet(url, { headers = {}, secretHeaders = {}, timeoutMs = 60000, hops = 0, host = null, check = null, lookup = null, maxBytes = Infinity } = {}) {
  return new Promise((resolve, reject) => {
    if (check) check(url);
    const u = new URL(String(url));
    const firstHost = host || u.host;
    const all = { "User-Agent": "ae-claude", ...headers, ...(u.host === firstHost ? secretHeaders : {}) };
    const opts = requestOptions(url, all);
    if (lookup) opts.lookup = lookup;
    const lib = opts.protocol === "http:" ? http : https;
    const req = lib.get(opts, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hops > 5) return reject(new Error("Quá nhiều lần chuyển hướng."));
        const next = new URL(res.headers.location, String(url)).toString();
        return resolve(httpGet(next, { headers, secretHeaders, timeoutMs, hops: hops + 1, host: firstHost, check, lookup, maxBytes }));
      }
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); return reject(new Error(`File quá lớn (hơn ${Math.round(maxBytes / 1048576)} MB).`)); }
        chunks.push(c);
      });
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), headers: res.headers, url: String(url) }));
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Hết thời gian chờ mạng.")));
  });
}
