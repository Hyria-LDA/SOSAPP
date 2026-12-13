import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

// Execute the actual submit handler with isolated service/state dependencies.
// AST selection avoids copying its behavior or depending on formatting.
const filename = new URL("../src/routes/_authenticated/app.anunciar.tsx", import.meta.url);
const source = ts.createSourceFile(
  filename.pathname,
  readFileSync(filename, "utf8"),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const findFunction = (name) => source.statements.find(
  (statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === name,
);
const declarations = (statements) => statements.flatMap(
  (statement) => ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : [],
);
const findVariable = (statements, name) => declarations(statements).find(
  (declaration) => ts.isIdentifier(declaration.name) && declaration.name.text === name,
);
const component = findFunction("Anunciar");
assert.ok(component?.body, "Anunciar component must exist");
const submit = findVariable(component.body.statements, "submit");
assert.ok(submit?.initializer && ts.isArrowFunction(submit.initializer), "submit handler must exist");
const constantNames = ["MAX_COMPRIMENTO_CM", "MAX_LARGURA_CM", "DRAFT_STORAGE_KEY"];
const handlerSource = [
  ...constantNames.map((name) => {
    const declaration = findVariable(source.statements, name);
    assert.ok(declaration, `${name} must exist`);
    return `const ${declaration.getText(source)};`;
  }),
  findFunction("parsePriceInput").getText(source),
  `(${submit.initializer.getText(source)})`,
].join("\n");
const handlerCode = ts.transpileModule(handlerSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;

function setup({ photoCount = 0, failAt, quantity = "1" } = {}) {
  const calls = {
    materials: [], photos: [], compressed: [], uploads: [], removals: [], deleted: [],
    errors: [], successes: [], navigation: [], removedDrafts: [], behavior: [], saving: [],
  };
  const failure = new Error(`Simulated ${failAt} failure`);
  const state = { current: false };
  const photos = Array.from({ length: photoCount }, (_, index) => ({
    file: { name: `selected-${index}.jpg` },
    preview: `blob:selected-${index}`,
  }));
  const supabase = {
    auth: { getUser: async () => ({ data: { user: { id: "owner" } } }) },
    from(table) {
      if (table === "empresas") {
        return {
          select: () => ({ eq: () => ({ single: async () => ({ data: {
            id: "company", cidade: "Curitiba", estado: "PR", latitude: null, longitude: null,
          } }) }) }),
        };
      }
      if (table === "materiais") {
        return {
          insert(material) {
            calls.materials.push(structuredClone(material));
            return { select: () => ({ single: async () => ({ data: { id: "material" }, error: null }) }) };
          },
          delete: () => ({ eq: async (column, id) => {
            calls.deleted.push({ column, id });
            return { error: null };
          } }),
        };
      }
      if (table === "fotos_materiais") {
        return { insert: async (rows) => {
          calls.photos.push(structuredClone(rows));
          return { error: failAt === "photo-row" ? failure : null };
        } };
      }
      assert.fail(`Unexpected table: ${table}`);
    },
    storage: { from(bucket) {
      assert.equal(bucket, "materiais");
      return {
        upload: async (path) => {
          calls.uploads.push(path);
          const fails = (failAt === "upload" && calls.uploads.length === 1)
            || (failAt === "thumbnail" && calls.uploads.length === 2)
            || (failAt === "second-photo" && calls.uploads.length === 3);
          return { error: fails ? failure : null };
        },
        remove: async (paths) => {
          calls.removals.push([...paths]);
          return { error: null };
        },
      };
    } },
  };
  const handler = vm.runInNewContext(handlerCode, {
    fabricanteId: "manufacturer", padraoId: "pattern", espessuraMm: "18",
    fabSelected: { nome: "Fabricante" }, padraoSelected: { nome: "Padrão" },
    f: { comprimento_cm: "100", largura_cm: "50", quantidade: quantity, preco: "25,00", observacoes: "" },
    photos, submittingRef: state, supabase,
    secureImageUpload: (bucket, path, blob) => supabase.storage.from(bucket).upload(path, blob),
    checkPlanLimit: async () => ({ allowed: true }),
    setSaving: (value) => calls.saving.push(value),
    compressImage: async (file, options) => {
      calls.compressed.push({ file, options: structuredClone(options) });
      if (failAt === "compression") throw failure;
      return { blob: new Blob(["photo"]), ext: "jpg", mime: "image/jpeg" };
    },
    window: { localStorage: { removeItem: (key) => calls.removedDrafts.push(key) } },
    trackBehavior: (event) => calls.behavior.push(event),
    toast: {
      error: (message) => calls.errors.push(message),
      success: (message) => calls.successes.push(message),
    },
    navigate: (options) => calls.navigation.push(structuredClone(options)),
  });
  return { calls, photos, state, run: () => handler({ preventDefault() {} }) };
}

function assertPublished({ calls, state }) {
  assert.equal(calls.materials.length, 1);
  assert.equal(calls.materials[0].preco, 25);
  assert.equal(calls.materials[0].empresa_id, "company");
  assert.deepEqual(calls.errors, []);
  assert.deepEqual(calls.deleted, []);
  assert.deepEqual(calls.removals, []);
  assert.deepEqual(calls.successes, ["Anúncio publicado!"]);
  assert.deepEqual(calls.navigation, [{ to: "/app/estoque" }]);
  assert.deepEqual(calls.behavior, ["publish_success"]);
  assert.deepEqual(calls.removedDrafts, ["sos:anunciar-draft:v1"]);
  assert.deepEqual(calls.saving, [true, false]);
  assert.equal(state.current, false);
}

test("an announcement without photos publishes without compression, storage, or photo records", async () => {
  const scenario = setup();
  await scenario.run();
  assertPublished(scenario);
  assert.deepEqual(scenario.calls.compressed, []);
  assert.deepEqual(scenario.calls.uploads, []);
  assert.deepEqual(scenario.calls.photos, []);
});

test("an old draft quantity cannot silently change the new single-piece announcement", async () => {
  const scenario = setup({ quantity: "7" });
  await scenario.run();
  assertPublished(scenario);
  assert.equal(scenario.calls.materials[0].quantidade, 1);
});

test("a selected photo still uploads and creates a moderation-pending photo record", async () => {
  const scenario = setup({ photoCount: 1 });
  await scenario.run();
  assertPublished(scenario);
  const { calls, photos } = scenario;
  assert.equal(calls.uploads.length, 2);
  assert.equal(calls.compressed.length, 2);
  assert.ok(calls.compressed.every(({ file }) => file === photos[0].file));
  assert.deepEqual(calls.photos, [[{
    material_id: "material", empresa_id: "company", url: calls.uploads[0],
    thumbnail_url: calls.uploads[1], ordem: 0, needs_ai_analysis: true, ai_status: "pending",
  }]]);
});

for (const [failAt, photoCount, attemptedUploads, successfulUploads, attemptedPhotoInserts] of [
  ["compression", 1, 0, 0, 0],
  ["upload", 1, 1, 0, 0],
  ["thumbnail", 1, 2, 1, 0],
  ["second-photo", 2, 3, 2, 0],
  ["photo-row", 1, 2, 2, 1],
]) {
  test(`${failAt} failure rolls back the material and every successfully uploaded file`, async () => {
    const { calls, state, run } = setup({ photoCount, failAt });
    await run();
    assert.equal(calls.materials.length, 1);
    assert.equal(calls.uploads.length, attemptedUploads);
    assert.equal(calls.photos.length, attemptedPhotoInserts);
    assert.deepEqual(calls.removals, successfulUploads ? [calls.uploads.slice(0, successfulUploads)] : []);
    assert.deepEqual(calls.deleted, [{ column: "id", id: "material" }]);
    assert.deepEqual(calls.errors, [`Simulated ${failAt} failure`]);
    assert.deepEqual(calls.successes, []);
    assert.deepEqual(calls.navigation, []);
    assert.deepEqual(calls.behavior, []);
    assert.deepEqual(calls.removedDrafts, []);
    assert.deepEqual(calls.saving, [true, false]);
    assert.equal(state.current, false);
  });
}
