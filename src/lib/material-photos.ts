import { loadMaterialPatternImages } from "./material-pattern-images";
import { getMaterialPlaceholder } from "./material-placeholder";
import { signedImageUrls } from "./signed-image-urls";

// fotos_materiais.url historically stored 10-year signed URLs (security risk).
// New rows store only the storage path. These helpers transparently sign paths
// on demand with a short TTL while still rendering legacy full URLs as-is.

const SIGNED_TTL_SECONDS = 60 * 60 * 24; // 24 horas: melhora o reaproveitamento pelo cache

export type FotoRow =
  | { url: string; thumbnail_url?: string | null; ordem: number }
  | null
  | undefined;

function isFullUrl(v: string): boolean {
  return /^https?:\/\//i.test(v);
}

/** Extrai o storage path interno de uma signed URL do bucket `materiais`. */
export function extractMateriaisPath(url: string): string | null {
  try {
    const u = new URL(url);
    const m = u.pathname.match(
      /\/storage\/v1\/(?:object|render\/image)\/(?:sign|public)\/materiais\/(.+)$/,
    );
    return m?.[1] ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
}

/** Gera uma nova signed URL para um path. Usado em retry quando a anterior expirou. */
export async function resignMateriaisPath(path: string): Promise<string | null> {
  const map = await signedImageUrls("materiais", [path], SIGNED_TTL_SECONDS, { force: true });
  return map[path] ?? null;
}

export async function signMateriaisPaths(values: string[]): Promise<Record<string, string>> {
  const unique = Array.from(new Set(values.filter(Boolean)));
  const result: Record<string, string> = {};
  const toSign: string[] = [];
  for (const v of unique) {
    if (isFullUrl(v)) result[v] = v;
    else toSign.push(v);
  }
  if (toSign.length > 0) {
    Object.assign(result, await signedImageUrls("materiais", toSign, SIGNED_TTL_SECONDS));
  }
  return result;
}

function firstFotoSource(rows: any): { value: string; isThumbnail: boolean } | null {
  const arr = (rows ?? []) as { url: string; thumbnail_url?: string | null; ordem: number }[];
  if (!arr.length) return null;
  const first = [...arr].sort((a, b) => a.ordem - b.ordem)[0];
  if (first?.thumbnail_url) return { value: first.thumbnail_url, isThumbnail: true };
  return first?.url ? { value: first.url, isThumbnail: false } : null;
}

async function signListingFallback(value: string): Promise<string | null> {
  const path = isFullUrl(value) ? extractMateriaisPath(value) : value;
  if (!path) return value;

  const map = await signedImageUrls("materiais", [path], SIGNED_TTL_SECONDS, {
    transform: { width: 480, height: 480, resize: "cover", quality: 70 },
  });
  if (map[path]) return map[path];
  const original = await signMateriaisPaths([path]);
  return original[path] ?? null;
}

/** Prefer real photos; catalog artwork is display-only, never a fotos_materiais row. */
export async function attachFirstFoto<T extends {
  fotos_materiais?: any;
  padrao_id?: string | null;
  padrao?: string | null;
}>(
  rows: T[] | null | undefined,
): Promise<(T & {
  foto: string | null;
  fotoAlt: string;
  fotoIlustrativa: boolean;
  fotoOrigem: "anunciante" | "pattern" | "generic";
})[]> {
  const list = rows ?? [];
  const sources = list.map((r) => firstFotoSource(r.fotos_materiais));
  const thumbnails = sources.filter((source) => source?.isThumbnail).map((source) => source!.value);
  const needsCatalog = list.some((row, index) => !sources[index] && row.padrao_id);
  const fallbackValues = Array.from(new Set(
    sources.filter((source) => source && !source.isThumbnail).map((source) => source!.value),
  ));
  // Start legacy previews alongside thumbnails/catalog, instead of another waterfall.
  const [map, catalogImages, fallbackImages] = await Promise.all([
    signMateriaisPaths(thumbnails),
    needsCatalog ? loadMaterialPatternImages() : Promise.resolve(undefined),
    Promise.all(fallbackValues.map(async value => [value, await signListingFallback(value)] as const)),
  ]);
  for (const [value, signed] of fallbackImages) if (signed) map[value] = signed;

  return list.map((r) => {
    const source = firstFotoSource(r.fotos_materiais);
    if (source) {
      return {
        ...r,
        foto: map[source.value] ?? null,
        fotoAlt: r.padrao || "Foto da sobra",
        fotoIlustrativa: false,
        fotoOrigem: "anunciante" as const,
      };
    }
    const placeholder = getMaterialPlaceholder(r.padrao_id, catalogImages);
    return {
      ...r,
      foto: placeholder.url,
      fotoAlt: placeholder.alt,
      fotoIlustrativa: true,
      fotoOrigem: placeholder.source,
    };
  });
}

/** Sign every photo in a single material (preserves order). */
export async function signAllFotos(
  rows: { url: string; ordem: number }[] | null | undefined,
): Promise<{ url: string; ordem: number }[]> {
  const arr = (rows ?? []).slice().sort((a, b) => a.ordem - b.ordem);
  if (!arr.length) return [];
  const map = await signMateriaisPaths(arr.map((r) => r.url));
  return arr
    .map((r) => ({ ordem: r.ordem, url: map[r.url] ?? "" }))
    .filter((r) => r.url.length > 0);
}
