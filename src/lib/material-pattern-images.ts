import { readPublicCatalogEntries, savePublicCatalog } from "./public-catalog-cache";
import { supabase } from "@/integrations/supabase/client";

// Public catalog only. Share one request across cards, detail pages and listings.
// A short failure cache prevents hundreds of cards from retrying a failed request.
const CACHE_MS = 5 * 60 * 1000;
const FAILURE_CACHE_MS = 30_000;
const PAGE_SIZE = 1000;
let cached: ReadonlyMap<string, string> = new Map();
let expiresAt = 0;
let pending: Promise<ReadonlyMap<string, string>> | undefined;
let restored = false;

function restoreCatalog() {
  if (restored || typeof window === "undefined") return;
  restored = true;
  const saved = readPublicCatalogEntries().find(entry => entry.key[0] === "pattern-images");
  if (!saved) return;
  cached = new Map(saved.data.map(row => [String(row.id).toLowerCase(), String(row.imagem_url)]));
  expiresAt = saved.updatedAt + CACHE_MS;
}

export function loadMaterialPatternImages(): Promise<ReadonlyMap<string, string>> {
  restoreCatalog();
  if (Date.now() < expiresAt) return Promise.resolve(cached);
  if (pending) return pending;
  pending = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const images = new Map<string, string>();
      for (let offset = 0; ; offset += PAGE_SIZE) {
        const { data, error } = await supabase.from("padroes")
          .select("id, imagem_url")
          .not("imagem_url", "is", null)
          .order("id")
          .range(offset, offset + PAGE_SIZE - 1)
          .abortSignal(controller.signal);
        if (error) throw error;
        for (const row of data ?? []) {
          if (row.imagem_url && /^https:\/\//i.test(row.imagem_url)) {
            images.set(row.id.toLowerCase(), row.imagem_url);
          }
        }
        if ((data?.length ?? 0) < PAGE_SIZE) break;
      }
      cached = images;
      expiresAt = Date.now() + CACHE_MS;
      savePublicCatalog(["pattern-images"], [...images].map(([id, imagem_url]) => ({ id, imagem_url })));
    } catch {
      // Keep the previous catalog, or local/generic artwork on the first failure.
      expiresAt = Date.now() + FAILURE_CACHE_MS;
    } finally {
      clearTimeout(timeout);
      pending = undefined;
    }
    return cached;
  })();
  return pending;
}
