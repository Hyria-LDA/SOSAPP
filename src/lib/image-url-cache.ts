// Memory only: never store signed URLs, sessions or ad data on disk.
export function createImageUrlCache(now = Date.now, capacity = 512) {
  const saved = new Map<string, { url: string; until: number }>();
  const pending = new Map<string, Promise<Record<string, string>>>();
  let generation = 0;
  return {
    clear() { generation++; saved.clear(); pending.clear(); },
    async resolve(
      namespace: string, paths: string[], ttlSeconds: number,
      load: (missing: string[]) => Promise<Record<string, string>>,
      force = false,
    ): Promise<Record<string, string>> {
      const epoch = generation;
      const unique = [...new Set(paths.filter(Boolean))];
      const result: Record<string, string> = {};
      const missing: string[] = [];
      const waits = new Map<string, Promise<Record<string, string>>>();
      const key = (path: string) => JSON.stringify([namespace, path]);
      for (const path of unique) {
        const k = key(path);
        if (force) { saved.delete(k); pending.delete(k); }
        const hit = saved.get(k);
        if (hit && hit.until > now()) {
          saved.delete(k); saved.set(k, hit); // bounded LRU
          result[path] = hit.url;
        } else {
          saved.delete(k);
          const inflight = pending.get(k);
          if (inflight) waits.set(path, inflight);
          else missing.push(path);
        }
      }
      if (missing.length) {
        // Expire before the server signature, including time spent in the request.
        const until = now() + Math.max(0, ttlSeconds * 1000 - 60_000);
        const request = Promise.resolve().then(() => load(missing)).then(values => {
          if (generation !== epoch) return {};
          for (const path of missing) {
            if (values[path] && until > now() && pending.get(key(path)) === request) {
              saved.set(key(path), { url: values[path], until });
              while (saved.size > capacity) saved.delete(saved.keys().next().value!);
            }
          }
          return values;
        }).catch(() => ({} as Record<string, string>)).finally(() => {
          for (const path of missing) if (pending.get(key(path)) === request) pending.delete(key(path));
        });
        for (const path of missing) { pending.set(key(path), request); waits.set(path, request); }
      }
      await Promise.all([...waits].map(async ([path, request]) => {
        const values = await request;
        if (values[path]) result[path] = values[path];
      }));
      return generation === epoch ? result : {};
    },
  };
}
