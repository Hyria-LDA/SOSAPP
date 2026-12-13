// Only raster sources are decoded; SVG/HTML/documents never enter the pipeline.
async function validateImageSource(file: File) {
  if (!file.size || file.size > 20 * 1024 * 1024)
    throw new Error("Escolha uma imagem de até 20 MB.");
  const b = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const text = (offset: number, length: number) =>
    String.fromCharCode(...b.slice(offset, offset + length));
  const raster =
    (b[0] === 255 && b[1] === 216 && b[2] === 255) ||
    (b[0] === 137 && text(1, 7) === "PNG\r\n\x1a\n") ||
    (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") ||
    ["GIF87a", "GIF89a"].includes(text(0, 6)) ||
    text(0, 2) === "BM" ||
    (text(4, 4) === "ftyp" && /^(avif|avis|heic|heix|hevc|hevx|mif1|msf1)$/.test(text(8, 4)));
  if (!raster) throw new Error("Arquivo inválido. Escolha uma foto, não um documento ou SVG.");
}

// Redimensiona e comprime para WEBP (fallback JPEG) no client.
export async function compressImage(
  file: File,
  opts: { maxDim?: number; quality?: number } = {},
): Promise<{ blob: Blob; ext: string; mime: string }> {
  const maxDim = opts.maxDim ?? 1600;
  const quality = opts.quality ?? 0.82;

  await validateImageSource(file);
  const bitmap = await loadBitmap(file);
  try {
    const { width, height } = bitmap;
    if (!width || !height || width > 16384 || height > 16384 || width * height > 40_000_000) {
      throw new Error("A resolução da imagem é muito grande. Escolha uma foto menor.");
    }
    const scale = Math.min(1, maxDim / Math.max(width, height));
    const w = Math.round(width * scale);
    const h = Math.round(height * scale);

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas indisponível");
    ctx.drawImage(bitmap, 0, 0, w, h);

    const webp = await toBlob(canvas, "image/webp", quality);
    if (webp && webp.size > 0 && webp.type === "image/webp")
      return { blob: webp, ext: "webp", mime: "image/webp" };

    const jpeg = await toBlob(canvas, "image/jpeg", quality);
    if (!jpeg || !jpeg.size || jpeg.type !== "image/jpeg")
      throw new Error("Falha ao comprimir imagem");
    return { blob: jpeg, ext: "jpg", mime: "image/jpeg" };
  } finally {
    if ("close" in bitmap) bitmap.close();
  }
}

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch {
      /* fallback */
    }
  }
  return await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Imagem inválida"));
    };
    img.src = url;
  });
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}
