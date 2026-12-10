import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

function setup() {
  let now = 1_000;
  let records = [{ id: "ABC", imagem_url: "https://example.com/first.jpg" }];
  let fail = false;
  const calls = [];
  const exports = {};
  const { outputText } = ts.transpileModule(readFileSync(new URL("../src/lib/material-pattern-images.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(outputText, {
    exports, Date: { now: () => now }, AbortController, setTimeout, clearTimeout,
    require() { return { supabase: { from(table) {
      assert.equal(table, "padroes");
      let range;
      return {
        select(columns) { assert.equal(columns, "id, imagem_url"); return this; },
        not(column, op, value) { assert.equal(column, "imagem_url"); assert.equal(op, "is"); assert.equal(value, null); return this; },
        order(column) { assert.equal(column, "id"); return this; },
        range(start, end) { range = [start, end]; return this; },
        async abortSignal() {
          calls.push(range);
          await Promise.resolve();
          return fail ? { data: null, error: { message: "offline" } } : { data: records.slice(range[0], range[1] + 1), error: null };
        },
      };
    } } }; },
  });
  return { load: exports.loadMaterialPatternImages, calls, advance: (ms) => now += ms, setRecords: (r) => records = r, setFailure: (f) => fail = f };
}

test("simultaneous cards and listing requests share a catalog request and cache", async () => {
  const s = setup();
  const results = await Promise.all(Array.from({ length: 30 }, () => s.load()));
  assert.equal(s.calls.length, 1);
  assert.equal(results[0].get("abc"), "https://example.com/first.jpg");
  await s.load();
  assert.equal(s.calls.length, 1);
});

test("refresh replaces changed and removed images after cache expiry", async () => {
  const s = setup();
  await s.load();
  s.advance(300_001);
  s.setRecords([{ id: "DEF", imagem_url: "https://example.com/replacement.jpg" }]);
  const images = await s.load();
  assert.equal(images.has("abc"), false);
  assert.equal(images.get("def"), "https://example.com/replacement.jpg");
});

test("temporary failures retain previous images and throttle retry, then recover", async () => {
  const s = setup();
  await s.load();
  s.advance(300_001);
  s.setFailure(true);
  assert.equal((await s.load()).get("abc"), "https://example.com/first.jpg");
  await s.load();
  assert.equal(s.calls.length, 2);
  s.advance(30_001);
  s.setFailure(false);
  s.setRecords([]);
  assert.equal((await s.load()).size, 0);
  assert.equal(s.calls.length, 3);
});

test("catalog pagination includes patterns beyond the first database page", async () => {
  const s = setup();
  s.setRecords(Array.from({ length: 1001 }, (_, i) => ({ id: String(i), imagem_url: "https://example.com/" + i + ".jpg" })));
  const images = await s.load();
  assert.equal(images.size, 1001);
  assert.deepEqual(s.calls, [[0, 999], [1000, 1999]]);
});

test("initial failure and non-HTTPS URLs leave the generic fallback available", async () => {
  const s = setup();
  s.setFailure(true);
  assert.equal((await s.load()).size, 0);
  s.advance(30_001);
  s.setFailure(false);
  s.setRecords([{ id: "ABC", imagem_url: "javascript:alert(1)" }]);
  assert.equal((await s.load()).size, 0);
});
