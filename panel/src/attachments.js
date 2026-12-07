// Ảnh / file đính kèm trong ô chat: dán (Cmd+V) hoặc kéo thả. Ảnh được thu nhỏ (cạnh dài ≤ 1568px) trước khi gửi.
export const MAX_SIDE = 1568;
export const MAX_IMAGES = 8;

/** Đọc File/Blob ảnh → { mediaType, data (base64), width, height }, thu nhỏ bằng canvas nếu cần. */
export function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Không đọc được ảnh."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Ảnh không hợp lệ."));
      img.onload = () => {
        const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
        const okType = /^image\/(png|jpeg|gif|webp)$/.test(file.type);
        if (scale === 1 && okType) {
          const [, data] = String(reader.result).split(",");
          return resolve({ mediaType: file.type, data, width: img.width, height: img.height, name: file.name || "ảnh" });
        }
        const c = document.createElement("canvas");
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        const url = c.toDataURL("image/jpeg", 0.9);
        resolve({ mediaType: "image/jpeg", data: url.split(",")[1], width: c.width, height: c.height, name: file.name || "ảnh" });
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/** Nội dung tin nhắn gửi cho Claude: chữ (kèm ngữ cảnh AE) + ảnh. */
export function messageContent(text, images) {
  if (!images.length) return text;
  return [
    { type: "text", text },
    ...images.map((im) => ({ type: "image", source: { type: "base64", media_type: im.mediaType, data: im.data } })),
  ];
}

/** Đường dẫn của file kéo thả (CEP có `path` như Electron); không có thì trả về null. */
export function filePath(file) {
  return file && typeof file.path === "string" && file.path ? file.path : null;
}
