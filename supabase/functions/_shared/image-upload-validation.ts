export const IMAGE_BUCKET_LIMITS: Record<string, number> = {
  materiais: 10 * 1024 * 1024,
  logos: 2 * 1024 * 1024,
  banners: 10 * 1024 * 1024,
  "store-media": 10 * 1024 * 1024,
  padroes: 10 * 1024 * 1024,
};

export function validImagePath(path: string) {
  return (
    path.length <= 512 &&
    /^[a-z0-9][a-z0-9._/-]*\.(jpg|jpeg|png|webp)$/i.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

// Validate the raster container and dimensions, not a user-supplied filename/MIME.
// This is not a malware scanner or a full image decoder. The app additionally
// decodes and re-encodes photos, stripping their original metadata.
export function inspectUploadImage(bytes: Uint8Array): {
  mime: string;
  width: number;
  height: number;
} {
  const bad = () => {
    throw new Error("invalid_image");
  };
  if (bytes.length < 20) return bad();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = (offset: number, length: number) =>
    String.fromCharCode(...bytes.slice(offset, offset + length));
  let mime = "",
    width = 0,
    height = 0;
  if (bytes[0] === 137 && text(1, 7) === "PNG\r\n\x1a\n") {
    mime = "image/png";
    let offset = 8,
      header = false,
      data = false,
      ended = false;
    while (offset + 12 <= bytes.length) {
      const length = view.getUint32(offset),
        kind = text(offset + 4, 4);
      if (length > bytes.length - offset - 12) return bad();
      if (!header && (kind !== "IHDR" || length !== 13)) return bad();
      if (kind === "IHDR") {
        if (header || length !== 13) return bad();
        width = view.getUint32(offset + 8);
        height = view.getUint32(offset + 12);
        header = true;
      }
      if (kind === "IDAT") data = true;
      offset += length + 12;
      if (kind === "IEND") {
        ended = length === 0 && offset === bytes.length;
        break;
      }
    }
    if (!header || !data || !ended) return bad();
  } else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    mime = "image/jpeg";
    if (bytes.at(-2) !== 255 || bytes.at(-1) !== 217) return bad();
    let offset = 2,
      scan = false;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset++] !== 255) return bad();
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === 218) {
        scan = true;
        break;
      }
      if (marker === 217 || marker === undefined) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (offset + 2 > bytes.length) return bad();
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) return bad();
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
        if (length < 8) return bad();
        height = view.getUint16(offset + 3);
        width = view.getUint16(offset + 5);
      }
      offset += length;
    }
    if (!scan) return bad();
  } else if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") {
    mime = "image/webp";
    if (view.getUint32(4, true) !== bytes.length - 8) return bad();
    let offset = 12,
      pixels = false,
      canvas = false;
    while (offset + 8 <= bytes.length) {
      const kind = text(offset, 4),
        length = view.getUint32(offset + 4, true),
        start = offset + 8;
      if (length > bytes.length - start) return bad();
      let w = 0,
        h = 0;
      if (kind === "VP8X") {
        if (length !== 10 || canvas || bytes[start] & 2) return bad(); // no animated uploads
        const u24 = (n: number) => bytes[n] + (bytes[n + 1] << 8) + (bytes[n + 2] << 16);
        width = u24(start + 4) + 1;
        height = u24(start + 7) + 1;
        canvas = true;
      } else if (kind === "VP8 ") {
        if (length < 10 || bytes[start] & 1 || text(start + 3, 3) !== "\x9d\x01\x2a") return bad();
        w = view.getUint16(start + 6, true) & 16383;
        h = view.getUint16(start + 8, true) & 16383;
      } else if (kind === "VP8L") {
        if (length < 5 || bytes[start] !== 47) return bad();
        const bits = view.getUint32(start + 1, true);
        if (bits >>> 29) return bad();
        w = (bits & 16383) + 1;
        h = ((bits >>> 14) & 16383) + 1;
      }
      if (w && h) {
        if (pixels || (canvas && (w !== width || h !== height))) return bad();
        width = w;
        height = h;
        pixels = true;
      }
      offset = start + length + (length % 2);
    }
    if (!pixels || offset !== bytes.length) return bad();
  } else return bad();
  if (!width || !height || width > 16384 || height > 16384 || width * height > 40_000_000)
    return bad();
  return { mime, width, height };
}

export async function readLimitedImage(request: Request, limit: number) {
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit))
    throw new Error("image_too_large");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("invalid_image");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error("image_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
