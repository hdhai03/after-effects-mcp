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
 * @returns {Promise<{ status: number, body: Buffer, headers: any }>}
 */
export function httpGet(url, { headers = {}, secretHeaders = {}, timeoutMs = 60000, hops = 0, host = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(String(url));
    const firstHost = host || u.host;
    const all = { "User-Agent": "ae-claude", ...headers, ...(u.host === firstHost ? secretHeaders : {}) };
    const opts = requestOptions(url, all);
    const lib = opts.protocol === "http:" ? http : https;
    const req = lib.get(opts, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (hops > 5) return reject(new Error("Quá nhiều lần chuyển hướng."));
        const next = new URL(res.headers.location, String(url)).toString();
        return resolve(httpGet(next, { headers, secretHeaders, timeoutMs, hops: hops + 1, host: firstHost }));
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks), headers: res.headers }));
    });
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("Hết thời gian chờ mạng.")));
  });
}
