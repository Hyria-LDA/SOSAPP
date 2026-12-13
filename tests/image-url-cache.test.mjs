import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
function module(name, dependencies = {}, globals = {}) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(`src/lib/${name}.ts`, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports, require: key => {
    assert.ok(key in dependencies, key); return dependencies[key];
  }, ...globals });
  return exports;
}
const { createImageUrlCache } = module("image-url-cache");
const plain = value => JSON.parse(JSON.stringify(value));
test("same pictures across lists reuse URLs while changed paths fetch new images", async () => {
  const cache = createImageUrlCache(); let calls = 0;
  const load = async paths => { calls++; return Object.fromEntries(paths.map(p => [p, `signed/${p}/${calls}`])); };
  const first = await cache.resolve("photos", ["a", "b", "a"], 300, load);
  assert.deepEqual(plain(await cache.resolve("photos", ["b", "a"], 300, load)), plain(first));
  assert.equal(calls, 1);
  await cache.resolve("photos", ["a-new"], 300, load); assert.equal(calls, 2);
});
test("overlapping concurrent lists sign each path once", async () => {
  const cache = createImageUrlCache(); const calls = [];
  const load = async paths => { calls.push([...paths]); return Object.fromEntries(paths.map(p => [p, `url/${p}`])); };
  const [a,b] = await Promise.all([cache.resolve("x", ["a","b"], 300, load), cache.resolve("x", ["b","c"], 300, load)]);
  assert.deepEqual(calls, [["a","b"],["c"]]); assert.equal(a.b, b.b);
});
test("signatures expire early and failed entries can be retried", async () => {
  let now = 0, calls = 0; const cache = createImageUrlCache(() => now);
  const load = async () => ({ a: `url/${++calls}` });
  assert.equal((await cache.resolve("x", ["a"], 300, load)).a, "url/1");
  now = 239999; await cache.resolve("x", ["a"], 300, load); assert.equal(calls, 1);
  now = 240000; await cache.resolve("x", ["a"], 300, load); assert.equal(calls, 2);
  assert.deepEqual(plain(await cache.resolve("x", ["b"], 300, async () => { throw Error("offline"); })), {});
  assert.equal((await cache.resolve("x", ["b"], 300, async () => ({b:"retry"}))).b, "retry");
});
test("logout discards pending and saved URLs before another account reads", async () => {
  const cache = createImageUrlCache(); let finish;
  await cache.resolve("x", ["saved"], 300, async () => ({saved:"old"}));
  const pending = cache.resolve("x", ["a"], 300, () => new Promise(resolve => {finish=resolve;}));
  await Promise.resolve(); cache.clear(); finish({a:"old-user"});
  assert.deepEqual(plain(await pending), {});
  const result = await cache.resolve("x", ["saved","a"], 300, async () => ({saved:"new",a:"new"}));
  assert.deepEqual(plain(result), {saved:"new",a:"new"});
});
test("bucket and transform namespaces never collide; force bypasses saved URL", async () => {
  const cache = createImageUrlCache(); let n=0; const load = async () => ({a:String(++n)});
  await cache.resolve("original", ["a"], 300, load);
  assert.equal((await cache.resolve("preview", ["a"], 300, load)).a, "2");
  assert.equal((await cache.resolve("original", ["a"], 300, load, true)).a, "3");
});
test("bounded memory evicts least recently used URLs", async () => {
  const cache = createImageUrlCache(Date.now, 2); let n=0;
  const load = async paths => { n++; return Object.fromEntries(paths.map(p => [p,p])); };
  await cache.resolve("x", ["a","b"], 300, load);
  await cache.resolve("x", ["a"], 300, load);
  await cache.resolve("x", ["c"], 300, load);
  await cache.resolve("x", ["a"], 300, load); assert.equal(n, 2);
  await cache.resolve("x", ["b"], 300, load); assert.equal(n, 3);
});
test("signer waits for session initialization and clears cache on account changes", async () => {
  let auth, calls=0;
  const supabase = {auth:{onAuthStateChange(fn){auth=fn;}}, storage:{from:() => ({
    createSignedUrls: async paths => ({data:paths.map(path=>({path,signedUrl:`url/${++calls}`}))}),
  })}};
  const {signedImageUrls} = module("signed-image-urls", {
    "./image-url-cache": {createImageUrlCache}, "@/integrations/supabase/client": {supabase},
  }, {window:{}});
  const first = signedImageUrls("materiais", ["a"], 300);
  assert.equal(calls,0); auth("INITIAL_SESSION",{user:{id:"one"}});
  assert.equal((await first).a,"url/1");
  auth("TOKEN_REFRESHED",{user:{id:"one"}});
  assert.equal((await signedImageUrls("materiais",["a"],300)).a,"url/1");
  auth("SIGNED_OUT",null); auth("SIGNED_IN",{user:{id:"two"}});
  assert.equal((await signedImageUrls("materiais",["a"],300)).a,"url/2");
});
