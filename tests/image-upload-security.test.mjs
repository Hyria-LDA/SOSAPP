import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const read = (p) => readFileSync(p, "utf8");
const compile = (p) =>
  ts.transpileModule(read(p), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
const validation = { exports: {}, Uint8Array, DataView, Request, Error };
vm.runInNewContext(compile("supabase/functions/_shared/image-upload-validation.ts"), validation);
const { inspectUploadImage, readLimitedImage, validImagePath } = validation.exports;
const png = new Uint8Array(readFileSync("src/assets/logo-sos-marceneiros-v3.png"));
const jpeg = new Uint8Array(readFileSync("src/assets/material-sem-foto.jpg"));
const webp = new Uint8Array(
  Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"),
);

test("raster inspection accepts the real PNG/JPEG assets and a WebP", () => {
  assert.equal(inspectUploadImage(png).mime, "image/png");
  assert.equal(inspectUploadImage(jpeg).mime, "image/jpeg");
  assert.equal(inspectUploadImage(webp).mime, "image/webp");
});
test("rejects scripts, SVG, truncated headers and appended executable content", () => {
  for (const bytes of [
    new TextEncoder().encode(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    ),
    new TextEncoder().encode("<html><script>DROP TABLE empresas;</script></html>"),
    png.slice(0, 32),
    jpeg.slice(0, 32),
    new Uint8Array([...png, ...new TextEncoder().encode("<script>bad</script>")]),
    new Uint8Array([...webp, 1, 2, 3]),
    new Uint8Array([...jpeg, 1, 2, 3]),
  ]) {
    assert.throws(() => inspectUploadImage(bytes));
  }
  const huge = png.slice();
  new DataView(huge.buffer).setUint32(16, 20000);
  assert.throws(() => inspectUploadImage(huge));
});
test("rejects ambiguous paths and active-file extensions", () => {
  for (const path of [
    "a/../x.png",
    "a//x.png",
    "a/%2e%2e/x.png",
    "a/x.svg",
    "a/x.php",
    "a/x.png?x",
    "a/x\\y.png",
    "a/';DROP TABLE x;--.png",
  ])
    assert.equal(validImagePath(path), false, path);
  assert.equal(validImagePath("company/material/0-thumb.webp"), true);
});
test("stream limit applies without a Content-Length header", async () => {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(8));
      c.enqueue(new Uint8Array(8));
      c.close();
    },
  });
  await assert.rejects(
    readLimitedImage(
      new Request("https://test.invalid", { method: "POST", body: stream, duplex: "half" }),
      10,
    ),
    /image_too_large/,
  );
});

function endpoint({
  loggedIn = true,
  allowed = true,
  revoked = false,
  rpcError = false,
  storageError = false,
} = {}) {
  const calls = { uploads: [], rpc: [], auth: [] };
  let handler;
  const admin = {
    auth: {
      getUser: async (token) => {
        calls.auth.push(token);
        return {
          data: { user: loggedIn ? { id: "verified-user" } : null },
          error: loggedIn ? null : new Error(),
        };
      },
    },
    storage: {
      from: (bucket) => ({
        upload: async (path, bytes, options) => {
          calls.uploads.push({ bucket, path, bytes, options });
          return { error: storageError ? new Error() : null };
        },
      }),
    },
  };
  const caller = {
    rpc: async (name, args) => {
      calls.rpc.push({ name, args });
      return {
        data: allowed && !(revoked && calls.rpc.length > 1),
        error: rpcError ? new Error() : null,
      };
    },
  };
  vm.runInNewContext(compile("supabase/functions/upload-image/index.ts"), {
    exports: {},
    Response,
    Request,
    Error,
    console: { error() {} },
    Deno: { serve: (f) => (handler = f), env: { get: (k) => k } },
    require: (name) =>
      name.includes("supabase-js")
        ? {
            createClient: (_url, key, options) => {
              if (key === "SUPABASE_SERVICE_ROLE_KEY") return admin;
              assert.equal(options.global.headers.Authorization, "Bearer session");
              return caller;
            },
          }
        : validation.exports,
  });
  const request = (body = png, headers = {}) =>
    new Request("https://test.invalid", {
      method: "POST",
      headers: {
        authorization: "Bearer session",
        "x-image-bucket": "banners",
        "x-image-path": "test.png",
        "content-type": "image/png",
        ...headers,
      },
      body,
    });
  return { calls, run: (body, headers) => handler(request(body, headers)) };
}
test("endpoint verifies identity and permission before storing bytes without overwrite", async () => {
  const s = endpoint();
  const response = await s.run();
  assert.equal(response.status, 200);
  assert.equal(s.calls.uploads.length, 1);
  assert.equal(s.calls.uploads[0].options.upsert, false);
  assert.equal(s.calls.uploads[0].options.contentType, "image/png");
  assert.equal(s.calls.rpc.length, 2);
  assert.deepEqual(s.calls.auth, ["session"]);
  assert.equal(s.calls.rpc[0].args._bucket, "banners");
});
for (const [name, options, status] of [
  ["invalid session", { loggedIn: false }, 401],
  ["other company", { allowed: false }, 403],
  ["permission check failure", { rpcError: true }, 403],
  ["access revoked during upload", { revoked: true }, 403],
]) {
  test(`endpoint blocks ${name}`, async () => {
    const s = endpoint(options);
    assert.equal((await s.run()).status, status);
    assert.equal(s.calls.uploads.length, 0);
  });
}
test("endpoint rejects misleading MIME, extension, size and image contents", async () => {
  for (const [body, headers] of [
    [png, { "content-type": "image/jpeg" }],
    [png, { "x-image-path": "test.jpg" }],
    [png, { "content-length": "999999999" }],
    [new TextEncoder().encode("<script>evil();</script>"), {}],
    [png, { "x-image-bucket": "unknown" }],
    [png, { "x-image-path": "a/../test.png" }],
  ]) {
    const s = endpoint();
    assert.ok((await s.run(body, headers)).status >= 400);
    assert.equal(s.calls.uploads.length, 0);
  }
});

test("real SQL enforces upload scopes, form limits and final direct-upload lock", async () => {
  const db = new PGlite();
  const owner = "00000000-0000-4000-8000-000000000001",
    other = "00000000-0000-4000-8000-000000000002",
    admin = "00000000-0000-4000-8000-000000000003";
  const company = "10000000-0000-4000-8000-000000000001",
    material = "20000000-0000-4000-8000-000000000001";
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE SCHEMA auth; CREATE SCHEMA storage;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 CREATE FUNCTION public.has_role(uuid,text) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT $1='${admin}'::uuid AND $2='admin'$$;
 CREATE FUNCTION public.store_file_access(text,boolean) RETURNS boolean LANGUAGE sql STABLE AS $$SELECT $2 AND $1='${owner}/logo/test.png' AND auth.uid()='${owner}'::uuid$$;
 CREATE TABLE empresas(id uuid PRIMARY KEY,owner_id uuid,status text,nome_empresa text,observacoes text);
 CREATE TABLE materiais(id uuid PRIMARY KEY,empresa_id uuid,padrao text,fabricante text,observacoes text);
 CREATE TABLE pedidos_material(id uuid PRIMARY KEY,padrao text,fabricante text,observacoes text);
 CREATE TABLE storage.buckets(id text PRIMARY KEY,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text);
 ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
 CREATE POLICY legacy_wide ON storage.objects TO anon,authenticated USING(true) WITH CHECK(true);
 GRANT USAGE ON SCHEMA public,storage,auth TO anon,authenticated,service_role;
 GRANT CREATE ON SCHEMA public TO PUBLIC;
 GRANT ALL ON ALL TABLES IN SCHEMA public,storage TO authenticated,service_role;
 INSERT INTO empresas VALUES('${company}','${owner}','ativa',repeat('x',501),null);
 INSERT INTO materiais VALUES('${material}','${company}','Original',null,null);
 INSERT INTO storage.buckets VALUES('materiais',false,null,null),('logos',true,2097152,ARRAY['image/jpeg']),('banners',false,null,null),('store-media',false,10485760,null),('padroes',true,null,null),('unrelated',true,999,null);`);
    const sql = read("supabase/migrations/20261213120000_image_upload_security.sql");
    await db.exec(sql);
    await db.exec(sql);
    const who = async (uid, role = "authenticated") => {
      await db.exec("RESET ROLE");
      await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid || ""]);
      await db.exec(`SET ROLE ${role}`);
    };
    const allowed = async (bucket, path) =>
      (await db.query("SELECT public.can_upload_app_image($1,$2) ok", [bucket, path])).rows[0].ok;
    const upload = (bucket, path) =>
      db.query("INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)", [bucket, path]);
    await who(owner);
    const own = `${company}/${material}/0.webp`;
    assert.equal(await allowed("materiais", own), true);
    await upload("materiais", own);
    assert.equal(await allowed("materiais", `${company}/${other}/0.webp`), false);
    assert.equal(await allowed("logos", `${owner}/logo.png`), true);
    assert.equal(await allowed("logos", `${other}/logo.png`), false);
    assert.equal(await allowed("store-media", `${owner}/logo/test.png`), true);
    assert.equal(await allowed("banners", "test.png"), false);
    await assert.rejects(upload("banners", "test.png"));
    for (const path of [
      `${company}/../0.webp`,
      `${company}/${material}/0.svg`,
      `${company}/${material}/0.png;DROP TABLE empresas;--`,
    ])
      assert.equal(await allowed("materiais", path), false);
    await assert.rejects(db.exec("CREATE TABLE public.user_supplied_object(id int)"));
    await assert.rejects(
      db.query("UPDATE empresas SET nome_empresa=$1 WHERE id=$2", ["x".repeat(502), company]),
    );
    await db.query("UPDATE empresas SET observacoes=$1 WHERE id=$2", [
      "unrelated edit retains legacy long name",
      company,
    ]);
    const payload = "Madeira d'Água'); DROP TABLE public.empresas; --";
    await db.query("UPDATE materiais SET observacoes=$1 WHERE id=$2", [payload, material]);
    assert.equal(
      (await db.query("SELECT observacoes FROM materiais WHERE id=$1", [material])).rows[0]
        .observacoes,
      payload,
    );
    assert.equal((await db.query("SELECT count(*)::int n FROM empresas")).rows[0].n, 1);
    await assert.rejects(
      db.query("UPDATE materiais SET observacoes=$1 WHERE id=$2", ["x".repeat(8001), material]),
    );
    await who(other);
    assert.equal(await allowed("materiais", own), false);
    await assert.rejects(upload("materiais", own));
    await who(admin);
    assert.equal(await allowed("banners", "test.png"), true);
    await upload("banners", "test.png");
    await who(null, "anon");
    await assert.rejects(allowed("materiais", own));
    await db.exec("RESET ROLE");
    const lock = read("supabase/manual/20261213_require_verified_image_uploads.sql");
    await db.exec(lock);
    await db.exec(lock);
    for (const uid of [owner, admin]) {
      await who(uid);
      await assert.rejects(upload("materiais", own));
      await assert.rejects(upload("banners", "test.png"));
    }
    await who(null, "service_role");
    await upload("materiais", own);
    await db.exec("RESET ROLE");
    const buckets = (await db.query("SELECT * FROM storage.buckets ORDER BY id")).rows;
    assert.equal(buckets.find((b) => b.id === "materiais").public, false);
    assert.equal(buckets.find((b) => b.id === "logos").public, true);
    assert.equal(buckets.find((b) => b.id === "unrelated").allowed_mime_types, null);
    assert.deepEqual(buckets.find((b) => b.id === "banners").allowed_mime_types, [
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
    await db.exec(read("supabase/manual/20261213_restore_direct_image_uploads.sql"));
    await who(owner);
    await upload("materiais", own);
    await assert.rejects(upload("logos", `${other}/logo.png`));
  } finally {
    await db.close();
  }
});

test("client fails closed when verification endpoint is missing or rejects a file", async () => {
  let direct = 0,
    invoked = 0;
  const fakeClient = {
    functions: {
      invoke: async () => {
        invoked++;
        return {
          data: null,
          error: { context: new Response('{"error":"upload_not_allowed"}', { status: 403 }) },
        };
      },
    },
    storage: {
      from: () => {
        direct++;
        throw new Error("must never upload directly");
      },
    },
  };
  const sandbox = {
    exports: {},
    Uint8Array,
    Blob,
    Response,
    Error,
    require: (name) =>
      name.includes("supabase/client") ? { supabase: fakeClient } : validation.exports,
  };
  vm.runInNewContext(compile("src/lib/secure-image-upload.ts"), sandbox);
  const result = await sandbox.exports.secureImageUpload(
    "banners",
    "test.png",
    new Blob([png], { type: "image/png" }),
  );
  assert.ok(result.error);
  assert.match(result.error.message, /permissão/);
  assert.equal(invoked, 1);
  assert.equal(direct, 0);
  const malicious = await sandbox.exports.secureImageUpload(
    "banners",
    "test.png",
    new Blob(["<script>evil()</script>"], { type: "image/png" }),
  );
  assert.ok(malicious.error);
  assert.equal(invoked, 1);
  assert.equal(direct, 0);
});

test("compression rejects SVG before decoding, checks dimensions and uses the actual canvas format", async () => {
  let decodes = 0,
    closed = 0,
    width = 100;
  const sandbox = {
    exports: {},
    Uint8Array,
    Blob,
    File,
    Error,
    createImageBitmap: async () => {
      decodes++;
      return {
        width,
        height: 100,
        close() {
          closed++;
        },
      };
    },
    document: {
      createElement: () => ({
        getContext: () => ({ drawImage() {} }),
        toBlob: (callback, type) =>
          callback(
            new Blob(["raster"], { type: type === "image/webp" ? "image/png" : "image/jpeg" }),
          ),
      }),
    },
  };
  vm.runInNewContext(compile("src/lib/image-compress.ts"), sandbox);
  await assert.rejects(
    sandbox.exports.compressImage(
      new File(["<svg><script>bad()</script></svg>"], "fake.png", { type: "image/png" }),
    ),
  );
  assert.equal(decodes, 0);
  const source = new File([png], "real.png", { type: "image/png" });
  const output = await sandbox.exports.compressImage(source);
  assert.equal(output.mime, "image/jpeg");
  assert.equal(output.ext, "jpg");
  assert.equal(output.blob.type, "image/jpeg");
  assert.equal(closed, 1);
  width = 20000;
  await assert.rejects(sandbox.exports.compressImage(source), /resolução/);
  assert.equal(closed, 2);
});
