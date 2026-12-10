import materialPlaceholder from "@/assets/material-sem-foto.jpg";
import { MATERIAL_PATTERN_IMAGE_ASSETS } from "./material-pattern-image-assets";

// Display-only artwork: never upload this as a user photo or submit it for moderation.
export const DEFAULT_MATERIAL_PHOTO = materialPlaceholder;
export const DEFAULT_MATERIAL_PHOTO_ALT =
  "Anúncio sem foto — imagem ilustrativa, não representa a peça anunciada";

type MaterialPlaceholder = {
  url: string;
  alt: string;
  source: "pattern" | "generic";
  caption: string;
};

const generic: MaterialPlaceholder = {
  url: DEFAULT_MATERIAL_PHOTO,
  alt: DEFAULT_MATERIAL_PHOTO_ALT,
  source: "generic",
  caption: "Anúncio sem foto · Imagem ilustrativa",
};

const patternImages = new Map<string, string>();
const ambiguousIds = new Set<string>();
for (const [path, url] of Object.entries(MATERIAL_PATTERN_IMAGE_ASSETS)) {
  const match = path.match(
    /\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:avif|jpe?g|png|webp)$/i,
  );
  if (!match || !url) continue;
  const id = match[1].toLowerCase();
  if (patternImages.has(id) || ambiguousIds.has(id)) {
    // Never guess which picture to show when two assets claim the same pattern.
    patternImages.delete(id);
    ambiguousIds.add(id);
  } else {
    patternImages.set(id, url);
  }
}

/** Resolve at display time so existing photo-free ads also get future catalog images. */
export function getMaterialPlaceholder(
  padraoId?: string | null,
  catalogImages?: ReadonlyMap<string, string>,
): MaterialPlaceholder {
  const id = padraoId?.toLowerCase();
  const url = id ? catalogImages?.get(id) || patternImages.get(id) : undefined;
  return url
    ? {
        url,
        alt: "Imagem ilustrativa do padrão — não representa a peça anunciada",
        source: "pattern",
        caption: "Imagem ilustrativa do padrão",
      }
    : generic;
}
