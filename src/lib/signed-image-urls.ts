import { supabase } from "@/integrations/supabase/client";
import { createImageUrlCache } from "./image-url-cache";

const cache = createImageUrlCache();
let sessionReady: Promise<void> | undefined;
function watchSession() {
  if (typeof window === "undefined") return;
  return sessionReady ??= new Promise<void>(resolve => {
    let previousUser: string | null | undefined;
    supabase.auth.onAuthStateChange((event, session) => {
      const user = session?.user.id ?? null;
      if (event === "SIGNED_OUT" || event === "USER_UPDATED" || previousUser !== user) cache.clear();
      previousUser = user;
      resolve(); // Wait for INITIAL_SESSION before starting image requests.
    });
  });
}

type Transform = { width: number; height: number; resize: "cover"; quality: number };
export async function signedImageUrls(
  bucket: string, paths: string[], ttl: number,
  options: { transform?: Transform; force?: boolean } = {},
): Promise<Record<string, string>> {
  await watchSession();
  const load = async (missing: string[]) => {
    const storage = supabase.storage.from(bucket);
    if (options.transform) {
      const entries = await Promise.all(missing.map(async path => {
        const { data } = await storage.createSignedUrl(path, ttl, { transform: options.transform });
        return [path, data?.signedUrl ?? ""] as const;
      }));
      return Object.fromEntries(entries);
    }
    const { data } = await storage.createSignedUrls(missing, ttl);
    return Object.fromEntries((data ?? []).filter(row => row.path && row.signedUrl).map(row => [row.path!, row.signedUrl!]));
  };
  // Never share server-side signed URLs between requests/users.
  if (typeof window === "undefined") return load([...new Set(paths)]);
  return cache.resolve(JSON.stringify([bucket, ttl, options.transform ?? null]), paths, ttl, load, options.force);
}
