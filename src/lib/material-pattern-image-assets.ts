// Bundled URLs only: discovering the catalog does not download the images.
// Each filename is the padroes.id UUID from the destination database.
export const MATERIAL_PATTERN_IMAGE_ASSETS = import.meta.glob<string>(
  "../assets/padroes/*.{avif,jpg,jpeg,png,webp}",
  { eager: true, query: "?url", import: "default" },
);
