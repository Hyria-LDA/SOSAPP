import type { QueryClient } from "@tanstack/react-query";

// Deliberate allowlist: never persist ads, prices, sessions, profiles or plans.
const STORAGE_KEY = "sos:public-catalog:v1";
const MAX_AGE = 24 * 60 * 60 * 1000;
const MAX_CHARS = 1_000_000;
const MAX_ENTRIES = 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Entry = { key: string[]; data: Record<string, unknown>[]; updatedAt: number };
const isText = (value: unknown): value is string => typeof value === "string" && value.length <= 256;

function cleanEntry(value: unknown): Entry | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Entry;
  if (!Array.isArray(entry.key) || !Array.isArray(entry.data) || entry.data.length > 5000 ||
      !Number.isFinite(entry.updatedAt) || entry.updatedAt > Date.now() ||
      Date.now() - entry.updatedAt > MAX_AGE) return null;
  const [kind, manufacturer] = entry.key;
  const simple = ["fabricantes", "espessuras", "pattern-images"].includes(kind) && entry.key.length === 1;
  const patterns = ["padroes-fab", "padroes-auto"].includes(kind) && entry.key.length === 2 &&
    typeof manufacturer === "string" && (UUID.test(manufacturer) || (kind === "padroes-auto" && manufacturer === ""));
  if (!simple && !patterns) return null;
  const data: Record<string, unknown>[] = [];
  for (const row of entry.data) {
    if (!row || typeof row !== "object" || typeof row.id !== "string" || !UUID.test(row.id)) return null;
    if (kind === "pattern-images") {
      if (typeof row.imagem_url !== "string" || row.imagem_url.length > 2048 || !/^https:\/\//i.test(row.imagem_url)) return null;
      data.push({ id: row.id, imagem_url: row.imagem_url });
    } else if (kind === "espessuras") {
      if (typeof row.valor_mm !== "number" || !Number.isFinite(row.valor_mm)) return null;
      data.push({ id: row.id, valor_mm: row.valor_mm });
    } else {
      if (!isText(row.nome)) return null;
      if (kind === "fabricantes") data.push({ id: row.id, nome: row.nome });
      else {
        if (typeof row.fabricante_id !== "string" || !UUID.test(row.fabricante_id) ||
            (manufacturer && row.fabricante_id !== manufacturer)) return null;
        if (kind === "padroes-fab") {
          if (!isText(row.categoria)) return null;
          data.push({ id: row.id, nome: row.nome, fabricante_id: row.fabricante_id, categoria: row.categoria });
        } else {
          if (!isText(row.fabricante)) return null;
          data.push({ id: row.id, nome: row.nome, fabricante_id: row.fabricante_id, fabricante: row.fabricante });
        }
      }
    }
  }
  return { key: entry.key, data, updatedAt: entry.updatedAt };
}

function storage(): Storage | undefined {
  try { return typeof window === "undefined" ? undefined : window.localStorage; } catch { return undefined; }
}

export function readPublicCatalogEntries(): Entry[] {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    if (!raw || raw.length > MAX_CHARS) return [];
    const parsed = JSON.parse(raw);
    if (parsed.version !== 1 || !Array.isArray(parsed.entries) || parsed.entries.length > MAX_ENTRIES) return [];
    return parsed.entries.map(cleanEntry).filter((entry: Entry | null): entry is Entry => entry !== null);
  } catch { return []; }
}

export function savePublicCatalog(key: readonly unknown[], data: unknown, updatedAt = Date.now()): void {
  const next = cleanEntry({ key, data, updatedAt });
  if (!next) return;
  try {
    const store = storage();
    if (!store) return;
    const id = JSON.stringify(next.key);
    const entries = readPublicCatalogEntries().filter(entry => JSON.stringify(entry.key) !== id);
    entries.push(next);
    entries.sort((a, b) => a.updatedAt - b.updatedAt);
    while (entries.length > MAX_ENTRIES) entries.shift();
    let serialized = JSON.stringify({ version: 1, entries });
    while (serialized.length > MAX_CHARS && entries.length) {
      entries.shift();
      serialized = JSON.stringify({ version: 1, entries });
    }
    store.setItem(STORAGE_KEY, serialized);
  } catch { /* Full/disabled storage must not interrupt the app. */ }
}

/** Call after browser hydration. Keep original timestamps so stale data refetches. */
export function installPublicCatalogCache(client: QueryClient): () => void {
  for (const entry of readPublicCatalogEntries()) {
    if (entry.key[0] === "pattern-images") continue;
    const current = client.getQueryState(entry.key);
    if (!current?.dataUpdatedAt || current.dataUpdatedAt < entry.updatedAt) {
      client.setQueryData(entry.key, entry.data, { updatedAt: entry.updatedAt });
    }
  }
  return client.getQueryCache().subscribe(event => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    savePublicCatalog(event.query.queryKey, event.query.state.data, event.query.state.dataUpdatedAt);
  });
}
