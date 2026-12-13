import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const genericUrl = "/assets/material-sem-foto-bundled.jpg";
const firstPatternId = "50f77283-1b4e-4e8d-a318-25456a792f89";
const secondPatternId = "327568ef-5696-4692-a947-49f43d5d42af";
const unknownPatternId = "c90d963f-14a9-4c54-8667-2c7ae550483d";
const firstPatternUrl = "/assets/padrao-primeiro-bundled.jpg";
const secondPatternUrl = "/assets/padrao-segundo-bundled.jpg";
const defaultAssets = {
  [`../assets/padroes/${firstPatternId}.jpg`]: firstPatternUrl,
  [`../assets/padroes/${secondPatternId}.jpg`]: secondPatternUrl,
};

function loadModule(filename, dependencies) {
  const exports = {};
  const { outputText } = ts.transpileModule(
    readFileSync(new URL(`../src/lib/${filename}`, import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  );
  vm.runInNewContext(outputText, {
    exports,
    URL,
    console: { warn() {} },
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency in ${filename}: ${name}`);
      return dependencies[name];
    },
  }, { filename });
  return exports;
}

function setup({ assets = defaultAssets, failSigning = false, catalogImages = new Map() } = {}) {
  let catalogRequests = 0;
  const storageCalls = [];
  const placeholder = loadModule("material-placeholder.ts", {
    "@/assets/material-sem-foto.jpg": { default: genericUrl },
    "./material-pattern-image-assets": { MATERIAL_PATTERN_IMAGE_ASSETS: assets },
  });
  const signingResult = (path) => failSigning
    ? { data: null, error: { message: "unavailable" } }
    : { data: { signedUrl: `https://signed/${path}` }, error: null };
  const signingApi = {
    async createSignedUrls(paths) {
      storageCalls.push({ method: "createSignedUrls", paths: [...paths] });
      return failSigning
        ? { data: null, error: { message: "unavailable" } }
        : { data: paths.map((path) => ({ path, signedUrl: `https://signed/${path}` })), error: null };
    },
    async createSignedUrl(path) {
      storageCalls.push({ method: "createSignedUrl", path });
      return signingResult(path);
    },
  };
  const supabase = { storage: { from(bucket) {
    storageCalls.push({ method: "from", bucket });
    assert.equal(bucket, "materiais");
    return signingApi;
  } } };
  const signer = loadModule("signed-image-urls.ts", {
    "./image-url-cache": loadModule("image-url-cache.ts", {}),
    "@/integrations/supabase/client": { supabase },
  });
  const photos = loadModule("material-photos.ts", {
    "./material-placeholder": placeholder,
    "./material-pattern-images": { async loadMaterialPatternImages() { catalogRequests++; return catalogImages; } },
    "./signed-image-urls": signer,
  });
  return { placeholder, photos, storageCalls, getCatalogRequests: () => catalogRequests };
}

function assertIllustration(actual, source, url) {
  assert.equal(actual.source, source);
  assert.equal(actual.url, url);
  assert.equal(typeof actual.alt, "string");
  assert.ok(actual.alt.trim().length > 0);
  assert.equal(typeof actual.caption, "string");
  assert.ok(actual.caption.trim().length > 0);
}

test("known pattern IDs resolve to their bundled artwork, regardless of UUID case", () => {
  const { placeholder, storageCalls } = setup({ assets: {
    [`../assets/padroes/${firstPatternId.toUpperCase()}.jpg`]: firstPatternUrl,
  } });
  for (const id of [firstPatternId, firstPatternId.toUpperCase()]) {
    assertIllustration(placeholder.getMaterialPlaceholder(id), "pattern", firstPatternUrl);
  }
  assert.deepEqual(storageCalls, []);
});

test("missing and unknown pattern IDs retain the generic illustration and its alternate text", () => {
  const { placeholder } = setup();
  assert.equal(placeholder.DEFAULT_MATERIAL_PHOTO, genericUrl);
  for (const id of [undefined, null, "", unknownPatternId, "Cinza Cristal"]) {
    const result = placeholder.getMaterialPlaceholder(id);
    assertIllustration(result, "generic", genericUrl);
    assert.equal(result.alt, placeholder.DEFAULT_MATERIAL_PHOTO_ALT);
  }
});

test("invalid filenames cannot supply pattern artwork", () => {
  const { placeholder } = setup({ assets: {
    "../assets/padroes/Cinza Cristal.jpg": "/assets/name-only.jpg",
    "../assets/padroes/not-a-uuid.jpg": "/assets/invalid-uuid.jpg",
    [`../assets/padroes/${firstPatternId}-backup.jpg`]: "/assets/backup.jpg",
    [`../assets/padroes/${firstPatternId}.backup.jpg`]: "/assets/another-backup.jpg",
    [`../assets/padroes/${secondPatternId}.jpg`]: secondPatternUrl,
  } });
  for (const id of [firstPatternId, "not-a-uuid", "Cinza Cristal"]) {
    assertIllustration(placeholder.getMaterialPlaceholder(id), "generic", genericUrl);
  }
  assertIllustration(placeholder.getMaterialPlaceholder(secondPatternId), "pattern", secondPatternUrl);
});

test("ambiguous duplicate UUIDs use the generic image while other patterns remain available", () => {
  const { placeholder } = setup({ assets: {
    ...defaultAssets,
    [`../assets/padroes/${firstPatternId.toUpperCase()}.jpg`]: "/assets/duplicate.jpg",
  } });
  for (const id of [firstPatternId, firstPatternId.toUpperCase()]) {
    assertIllustration(placeholder.getMaterialPlaceholder(id), "generic", genericUrl);
  }
  assertIllustration(placeholder.getMaterialPlaceholder(secondPatternId), "pattern", secondPatternUrl);
});

test("no-photo listings choose artwork by pattern ID independently of pattern or manufacturer names", async () => {
  const { photos, placeholder, storageCalls } = setup();
  const input = [
    { id: "one", padrao_id: firstPatternId, padrao: "Mesmo nome", fabricante: "Fabricante A", fotos_materiais: [] },
    { id: "two", padrao_id: secondPatternId, padrao: "Mesmo nome", fabricante: "Fabricante B", fotos_materiais: null },
    { id: "three", padrao_id: firstPatternId, padrao: "Nome alterado", fabricante: "Outro fabricante" },
    { id: "four", padrao_id: unknownPatternId, padrao: "Mesmo nome", fotos_materiais: [] },
    { id: "five", padrao_id: null, padrao: firstPatternId, fotos_materiais: [] },
  ];
  const result = await photos.attachFirstFoto(input);
  const expectedUrls = [firstPatternUrl, secondPatternUrl, firstPatternUrl, genericUrl, genericUrl];
  for (let index = 0; index < result.length; index += 1) {
    const expected = placeholder.getMaterialPlaceholder(input[index].padrao_id);
    assert.equal(result[index].foto, expectedUrls[index]);
    assert.equal(result[index].fotoAlt, expected.alt);
    assert.equal(result[index].fotoIlustrativa, true);
    assert.equal(result[index].fotoOrigem, index < 3 ? "pattern" : "generic");
    assert.equal(result[index].fotos_materiais, input[index].fotos_materiais);
    assert.equal(input[index].foto, undefined);
  }
  assert.deepEqual(storageCalls, []);
});

test("empty listings and photo collections do not access Storage", async () => {
  const { photos, storageCalls } = setup();
  for (const input of [[], null, undefined]) {
    assert.equal((await photos.attachFirstFoto(input)).length, 0);
    assert.equal((await photos.signAllFotos(input)).length, 0);
  }
  assert.deepEqual(storageCalls, []);
});

test("advertiser photos and thumbnails take precedence over available pattern artwork", async () => {
  const { photos, storageCalls } = setup();
  const result = await photos.attachFirstFoto([
    { padrao_id: firstPatternId, fotos_materiais: [{ url: "original.jpg", thumbnail_url: "thumb.jpg", ordem: 0 }] },
    { padrao_id: firstPatternId, fotos_materiais: [{ url: "full-photo.jpg", ordem: 0 }] },
  ]);
  assert.equal(result[0].foto, "https://signed/thumb.jpg");
  assert.equal(result[1].foto, "https://signed/full-photo.jpg");
  for (const item of result) {
    assert.equal(item.fotoIlustrativa, false);
    assert.equal(item.fotoOrigem, "anunciante");
    assert.equal(typeof item.fotoAlt, "string");
    assert.ok(item.fotoAlt.trim().length > 0);
  }
  assert.ok(storageCalls.some((call) => call.paths?.includes("thumb.jpg")));
  assert.ok(storageCalls.some((call) => call.path === "full-photo.jpg"));
});

test("failed signing preserves the advertiser-photo classification instead of showing catalog artwork", async () => {
  const { photos, storageCalls } = setup({ failSigning: true });
  const result = await photos.attachFirstFoto([
    { padrao_id: firstPatternId, fotos_materiais: [{ url: "original.jpg", thumbnail_url: "thumb.jpg", ordem: 0 }] },
    { padrao_id: firstPatternId, fotos_materiais: [{ url: "full-photo.jpg", ordem: 0 }] },
  ]);
  for (const item of result) {
    assert.equal(item.foto, null);
    assert.equal(item.fotoIlustrativa, false);
    assert.equal(item.fotoOrigem, "anunciante");
  }
  assert.ok(storageCalls.length > 0);
});


test("existing photo-free ads use the current database image without rewriting photo records", async () => {
  const remote = "https://example.com/storage/v1/object/public/padroes/pattern.webp";
  const { photos, getCatalogRequests, storageCalls } = setup({ catalogImages: new Map([[firstPatternId, remote]]) });
  const old = { id: "old-ad", created_at: "2026-01-01", padrao_id: firstPatternId, fotos_materiais: [] };
  const result = await photos.attachFirstFoto([old, { ...old, id: "new-ad" }]);
  assert.equal(getCatalogRequests(), 1);
  for (const row of result) {
    assert.equal(row.foto, remote);
    assert.equal(row.fotoOrigem, "pattern");
    assert.equal(row.fotoIlustrativa, true);
    assert.deepEqual(row.fotos_materiais, []);
  }
  assert.equal(old.foto, undefined);
  assert.deepEqual(storageCalls, []);
});

test("real photos never request or yield to catalog images", async () => {
  const { photos, getCatalogRequests } = setup({ catalogImages: new Map([[firstPatternId, "https://example.com/pattern.jpg"]]) });
  const rows = await photos.attachFirstFoto([{ padrao_id: firstPatternId, fotos_materiais: [{ url: "real.jpg", ordem: 0 }] }]);
  assert.equal(getCatalogRequests(), 0);
  assert.equal(rows[0].fotoOrigem, "anunciante");
  assert.equal(rows[0].foto, "https://signed/real.jpg");
});
