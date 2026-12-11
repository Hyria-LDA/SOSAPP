import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { QueryClient } from "@tanstack/react-query";
const id = "50f77283-1b4e-4e8d-a318-25456a792f89";
const brand = "327568ef-5696-4692-a947-49f43d5d42af";
const storageKey = "sos:public-catalog:v1";
function setup({ store = new Map(), blocked = false } = {}) {
  let now = Date.now();
  const exports = {};
  const storage = {
    getItem: key => { if (blocked) throw Error("blocked"); return store.get(key) ?? null; },
    setItem: (key, value) => { if (blocked) throw Error("full"); store.set(key, value); },
  };
  const { outputText } = ts.transpileModule(readFileSync(new URL("../src/lib/public-catalog-cache.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(outputText, { exports, window: { localStorage: storage }, Date: { now: () => now } });
  return { ...exports, store, advance: ms => now += ms, now: () => now };
}

test("only explicit public catalog data persists; prices, ads, plans and tokens never do", () => {
  const s = setup();
  for (const key of [["materiais"], ["sobras-perto-regiao", "region"], ["plan-status"], ["perfil"], ["fabricantes", "private"], ["auth"]]) {
    s.savePublicCatalog(key, [{ id, nome: "sensitive", preco: 100, token: "secret" }]);
  }
  assert.equal(s.store.size, 0);
  s.savePublicCatalog(["fabricantes"], [{ id, nome: "Duratex", preco: 100, token: "secret" }]);
  const saved = s.store.get(storageKey);
  assert.ok(saved.includes("Duratex"));
  assert.ok(!saved.includes("preco") && !saved.includes("token") && !saved.includes("secret"));
});

test("reopening restores data with its original timestamp; expired data is discarded", () => {
  const s = setup();
  s.savePublicCatalog(["fabricantes"], [{ id, nome: "Arauco" }]);
  const savedTime = s.readPublicCatalogEntries()[0].updatedAt;
  const reopened = setup({ store: s.store });
  assert.equal(reopened.readPublicCatalogEntries()[0].updatedAt, savedTime);
  reopened.advance(24 * 60 * 60 * 1000 + 1);
  assert.equal(reopened.readPublicCatalogEntries().length, 0);
});

test("patterns are isolated by manufacturer and incomplete catalog rows are rejected", () => {
  const s = setup();
  s.savePublicCatalog(["padroes-fab", brand], [{ id, nome: "Carvalho", fabricante_id: id, categoria: "Madeira" }]);
  assert.equal(s.store.size, 0);
  s.savePublicCatalog(["padroes-fab", brand], [{ id, nome: "Carvalho" }]);
  assert.equal(s.store.size, 0);
  s.savePublicCatalog(["padroes-fab", brand], [{ id, nome: "Carvalho", fabricante_id: brand, categoria: "Madeira" }]);
  assert.equal(s.readPublicCatalogEntries().length, 1);
});

test("disabled storage, corruption, incompatible version and oversized payloads do not break reads", () => {
  const s = setup({ blocked: true });
  assert.doesNotThrow(() => s.savePublicCatalog(["fabricantes"], [{ id, nome: "Arauco" }]));
  assert.equal(s.readPublicCatalogEntries().length, 0);
  for (const payload of ["{broken", JSON.stringify({ version: 2, entries: [] }), "x".repeat(1_000_001)]) {
    const corrupt = setup({ store: new Map([[storageKey, payload]]) });
    assert.equal(corrupt.readPublicCatalogEntries().length, 0);
  }
});

test("hydrating catalogs never restores deleted listings or overwrites fresher live data", () => {
  const s = setup();
  s.savePublicCatalog(["fabricantes"], [{ id, nome: "Old" }], s.now() - 300_000);
  const client = new QueryClient();
  client.setQueryData(["fabricantes"], [{ id, nome: "New" }]);
  const stop = s.installPublicCatalogCache(client);
  assert.equal(client.getQueryData(["fabricantes"])[0].nome, "New");
  client.setQueryData(["material", id], { id, preco: 50, status: "ativo" });
  assert.equal(s.readPublicCatalogEntries().length, 1);
  stop();client.clear();
  const reopened = new QueryClient();
  const stop2 = s.installPublicCatalogCache(reopened);
  assert.equal(reopened.getQueryData(["material", id]), undefined);
  assert.equal(reopened.getQueryState(["fabricantes"]).dataUpdatedAt, s.now() - 300_000);
  stop2();reopened.clear();
});

test("server catalog edits and removals replace the saved list", () => {
  const s = setup();const client = new QueryClient();
  const stop = s.installPublicCatalogCache(client);
  client.setQueryData(["fabricantes"], [{ id, nome: "Before" }], { updatedAt: s.now() });
  client.setQueryData(["fabricantes"], [], { updatedAt: s.now() });
  assert.equal(s.readPublicCatalogEntries()[0].data.length, 0);
  stop();client.clear();
});

test("stored image mappings accept new URLs and remain independent of user photos", () => {
  const s = setup();
  const data = [{ id, imagem_url: "https://example.com/v1.webp" }];
  s.savePublicCatalog(["pattern-images"], data);
  s.savePublicCatalog(["pattern-images"], [{ id, imagem_url: "https://example.com/v2.webp" }]);
  assert.equal(s.readPublicCatalogEntries().length, 1);
  assert.equal(s.readPublicCatalogEntries()[0].data[0].imagem_url, "https://example.com/v2.webp");
});


test("cache stays bounded as more manufacturers are opened", () => {
  const s = setup();
  for (let i = 0; i < 80; i++) {
    const manufacturer = "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
    s.savePublicCatalog(["padroes-fab", manufacturer], [{ id, nome: "Pattern", fabricante_id: manufacturer, categoria: "Geral" }]);
    s.advance(1);
  }
  assert.equal(s.readPublicCatalogEntries().length, 64);
  assert.ok(s.store.get(storageKey).length <= 1_000_000);
});
